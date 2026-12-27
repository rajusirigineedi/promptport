import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkDirectory,
  ensurePrivateFile,
  privateFileExists,
  readPrivateText,
} from "../core/private-files.ts";
import type { HistoryMode, HistoryOptions, Message, Route } from "../core/types.ts";

export const statuses = ["ok", "incomplete", "error", "cancelled"] as const;
export type Status = (typeof statuses)[number];

export interface Entry {
  id: number;
  requestId: string;
  started: number;
  route: Route;
  provider: string;
  model: string;
  upstream: string | null;
  project: string | null;
  conversation: string | null;
  replayOf: number | null;
  status: Status;
  code: string | null;
  http: number;
  stream: number;
  json: number;
  includeUsage: number;
  chunks: number;
  queueMs: number | null;
  firstMs: number | null;
  durationMs: number;
  input: number | null;
  output: number | null;
  cached: number | null;
  reasoning: number | null;
  preview: string | null;
}
export interface Detail extends Entry {
  messages: Message[] | null;
  reply: string | null;
}
export type Saved = Omit<Detail, "id" | "preview">;

export interface Filters {
  model?: string;
  status?: Status;
  search?: string;
  project?: string | null;
  conversation?: string;
  days?: number;
}
export interface Totals {
  requests: number;
  ok: number;
  errors: number;
  cancelled: number;
  incomplete: number;
  reported: number;
  input: number;
  output: number;
  cached: number | null;
  reasoning: number | null;
  avgQueue: number | null;
  avgFirst: number | null;
  avgTotal: number | null;
}
export interface Breakdown extends Totals {
  model: string;
  provider: string;
  upstream: string | null;
}
const schema = `
  CREATE TABLE IF NOT EXISTS requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT, requestId TEXT NOT NULL UNIQUE,
    started INTEGER NOT NULL, route TEXT NOT NULL, provider TEXT NOT NULL,
    model TEXT NOT NULL, upstream TEXT, project TEXT, conversation TEXT, replayOf INTEGER,
    status TEXT NOT NULL, code TEXT, http INTEGER NOT NULL,
    stream INTEGER NOT NULL, json INTEGER NOT NULL, includeUsage INTEGER NOT NULL,
    chunks INTEGER NOT NULL, queueMs INTEGER, firstMs INTEGER, durationMs INTEGER NOT NULL,
    input INTEGER, output INTEGER, cached INTEGER, reasoning INTEGER, preview TEXT
  ) STRICT;
  CREATE TABLE IF NOT EXISTS transcripts (
    id INTEGER PRIMARY KEY REFERENCES requests(id) ON DELETE CASCADE,
    messages TEXT NOT NULL, reply TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS recent ON requests(started DESC,id DESC);
  CREATE INDEX IF NOT EXISTS conversations ON requests(project,conversation);
  PRAGMA user_version=1;
`;

const aggregate = `
  count(*) requests, count(*) FILTER(WHERE status='ok') ok,
  count(*) FILTER(WHERE status='error') errors, count(*) FILTER(WHERE status='cancelled') cancelled,
  count(*) FILTER(WHERE status='incomplete') incomplete,
  count(input) reported, coalesce(sum(input),0) input, coalesce(sum(output),0) output,
  sum(cached) cached, sum(reasoning) reasoning, round(avg(queueMs)) avgQueue,
  round(avg(firstMs)) avgFirst, round(avg(durationMs)) avgTotal`;

function where(filter: Filters, matches?: string) {
  const terms: string[] = [];
  const values: (string | number)[] = [];
  for (const key of ["model", "project", "conversation", "status"] as const) {
    if (filter[key]) {
      terms.push(key + " = ?");
      values.push(filter[key]);
    }
  }
  if (filter.project === null) terms.push("project IS NULL");
  if (filter.days) {
    terms.push("started >= ?");
    values.push(Date.now() - filter.days * 86400000);
  }
  if (matches !== undefined) {
    terms.push("id IN (SELECT value FROM json_each(?))");
    values.push(matches);
  }
  return { sql: terms.length ? " WHERE " + terms.join(" AND ") : "", values };
}

// A project-local mode override is read on each request. Turning capture off
// never requires a restart, and does not silently erase previously saved rows.
export class History {
  readonly options: HistoryOptions;
  readonly file: string;
  private readonly directory: string;
  private readonly preference: string;
  private connection?: DatabaseSync;
  private persistent = false;
  private search?: { term: string; version: string; ids: string };

  constructor(directory: string, options: HistoryOptions) {
    this.directory = directory;
    this.options = options;
    this.file = join(directory, "history.sqlite");
    this.preference = join(directory, "history.mode");
  }

  mode(): HistoryMode {
    checkDirectory(this.directory);
    const value = readPrivateText(this.preference, 32);
    if (value === undefined) return this.options.mode;
    if (value !== "off" && value !== "metrics" && value !== "full")
      throw new Error("Invalid local history mode.");
    return value;
  }
  setMode(mode: HistoryMode | "default") {
    checkDirectory(this.directory);
    const exists = privateFileExists(this.preference);
    if (mode === "default") {
      if (exists) unlinkSync(this.preference);
      return;
    }
    const tmp = this.preference + "." + randomUUID();
    writeFileSync(tmp, mode + "\n", { flag: "wx", mode: 0o600 });
    renameSync(tmp, this.preference);
  }

  // An empty, disabled installation never creates a database. An in-memory
  // read view keeps the CLI usable until the first real request arrives.
  private db(write = false) {
    checkDirectory(this.directory);
    const disk = privateFileExists(this.file);
    if (disk || write) {
      for (const suffix of ["-wal", "-shm", "-journal"]) privateFileExists(this.file + suffix);
    }
    if (this.connection && this.persistent === disk && (disk || !write)) return this.connection;
    this.close();
    if (!disk && write) ensurePrivateFile(this.file, "");
    const persistent = disk || write;
    // Load SQLite only on the first read or write. Recording defaults to off.
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const db = new DatabaseSync(persistent ? this.file : ":memory:");
    try {
      db.exec(
        "PRAGMA busy_timeout=200; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON;",
      );
      const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
      if (version > 1) throw new Error("This history database needs a newer PromptPort.");
      if (version === 0) db.exec(schema);
      if (persistent) {
        db.exec("PRAGMA journal_mode=WAL;");
        this.trim(db);
      }
      this.persistent = persistent;
      this.connection = db;
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }
  close() {
    this.connection?.close();
    this.connection = undefined;
    this.search = undefined;
    this.persistent = false;
  }
  private trim(db: DatabaseSync) {
    const cutoff = Date.now() - this.options.retentionDays * 86400000;
    db.prepare("DELETE FROM requests WHERE started < ?").run(cutoff);
    db.prepare(
      "DELETE FROM requests WHERE id IN (SELECT id FROM requests ORDER BY started DESC,id DESC LIMIT -1 OFFSET ?)",
    ).run(this.options.maxEntries);
  }

  append(entry: Saved) {
    const db = this.db(true);
    const { messages, reply, ...fields } = entry;
    const preview = messages
      ? ((messages.findLast((m) => m.role === "user") ?? messages.at(-1))?.content.slice(0, 240) ??
        "")
      : null;
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = db
        .prepare(
          `INSERT INTO requests (
        requestId,started,route,provider,model,upstream,project,conversation,replayOf,
        status,code,http,stream,json,includeUsage,chunks,queueMs,firstMs,durationMs,
        input,output,cached,reasoning,preview
      ) VALUES (
        $requestId,$started,$route,$provider,$model,$upstream,$project,$conversation,$replayOf,
        $status,$code,$http,$stream,$json,$includeUsage,$chunks,$queueMs,$firstMs,$durationMs,
        $input,$output,$cached,$reasoning,$preview
      )`,
        )
        .run({ ...fields, preview });
      if (messages)
        db.prepare("INSERT INTO transcripts(id,messages,reply) VALUES(?,?,?)").run(
          result.lastInsertRowid,
          JSON.stringify(messages),
          reply,
        );
      this.trim(db);
      db.exec("COMMIT");
      return Number(result.lastInsertRowid);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  // The browser uses the same matches for totals, model groups and paging.
  // Cache only IDs and invalidate on writes from this or another connection.
  version() {
    const db = this.db();
    const external = db.prepare("PRAGMA data_version").get()?.data_version;
    const local = db.prepare("SELECT total_changes() n").get()?.n;
    return [this.persistent, external, local].join("/");
  }
  private condition(filter: Filters) {
    const term = filter.search;
    if (!term) return where(filter);
    const version = this.version();
    if (this.search?.term !== term || this.search.version !== version) {
      const rows = this.db()
        .prepare(
          `SELECT id FROM requests WHERE (instr(lower(requestId),lower($term)) OR instr(lower(model),lower($term))
      OR instr(lower(project),lower($term)) OR instr(lower(conversation),lower($term))
      OR instr(lower(provider),lower($term)) OR instr(lower(upstream),lower($term))
      OR id IN (SELECT t.id FROM transcripts t WHERE instr(lower(t.reply),lower($term))
        OR EXISTS (SELECT 1 FROM json_each(t.messages) m
        WHERE instr(lower(json_extract(m.value,'$.content')),lower($term)))))`,
        )
        .all({ $term: term });
      this.search = { term, version, ids: JSON.stringify(rows.map((row) => row.id)) };
    }
    return where(filter, this.search.ids);
  }

  list(filter: Filters = {}, limit = 20, offset = 0) {
    const { sql, values } = this.condition(filter);
    return this.db()
      .prepare("SELECT * FROM requests" + sql + " ORDER BY started DESC,id DESC LIMIT ? OFFSET ?")
      .all(...values, limit, offset) as unknown as Entry[];
  }
  get(id: number): Detail | undefined {
    const row = this.db()
      .prepare(
        "SELECT r.*,t.messages,t.reply FROM requests r LEFT JOIN transcripts t USING(id) WHERE r.id=?",
      )
      .get(id);
    if (!row) return;
    return {
      ...row,
      messages: row.messages ? JSON.parse(String(row.messages)) : null,
    } as unknown as Detail;
  }
  stats(filter: Filters = {}) {
    const { sql, values } = this.condition(filter);
    const db = this.db();
    const totals = db
      .prepare("SELECT " + aggregate + " FROM requests" + sql)
      .get(...values) as unknown as Totals;
    const models = db
      .prepare(
        "SELECT provider,model,upstream," +
          aggregate +
          " FROM requests" +
          sql +
          " GROUP BY provider,model,upstream ORDER BY requests DESC,model",
      )
      .all(...values) as unknown as Breakdown[];
    return { totals, models };
  }
  remove(id: number) {
    return Number(this.db().prepare("DELETE FROM requests WHERE id=?").run(id).changes);
  }
  clear() {
    return Number(this.db().prepare("DELETE FROM requests").run().changes);
  }
}
