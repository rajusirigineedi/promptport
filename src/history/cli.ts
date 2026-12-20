import { parseArgs } from "node:util";
import { settings } from "../core/config.ts";
import { isolated } from "../core/isolated.ts";
import { privateDirectory } from "../core/private-files.ts";
import type { Settings } from "../core/types.ts";
import { providers } from "../providers/index.ts";
import { browse } from "./browser.ts";
import { History, statuses, type Filters, type Status } from "./store.ts";
import { clean, View } from "./view.ts";
import { live } from "./replay.ts";
import { samples } from "./demo.ts";

const help = `PromptPort  /  History

npm run history                    Interactive browser (or list when piped)
npm run history -- demo            Explore sample requests in isolation
npm run history -- on              Save plaintext messages, answers and metrics
npm run history -- metrics         Record usage and timing without text
npm run history -- off             Stop recording; keep existing history
npm run history -- default         Use the mode configured in bridge.json
npm run history -- status          Show mode, limits and database location
npm run history -- list            List recent requests
npm run history -- stats           Summarize by provider and model
npm run history -- show ID         Inspect a request and message transcript
npm run history -- replay ID       Print the saved answer offline
npm run history -- replay ID --live [--model ALIAS]
                                   Send the saved input again (uses allowance)
npm run history -- delete ID --yes Delete one request and transcript
npm run history -- clear --yes     Delete all saved requests and transcripts

Filters   --model ALIAS   --search TEXT   --days N   --project NAME
          --conversation LABEL   --status ok|error|incomplete|cancelled
Paging    --limit N   --offset N
Output    npm run -s history -- list --json   (also stats, status and show)
`;

function integer(raw: string | undefined, what: string, min = 1, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(raw);
  if (!/^\d+$/.test(raw ?? "") || !Number.isSafeInteger(n) || n < min || n > max)
    throw new Error("Invalid " + what + ".");
  return n;
}

function parseCommand() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      model: { type: "string" },
      project: { type: "string" },
      conversation: { type: "string" },
      status: { type: "string" },
      search: { type: "string" },
      days: { type: "string" },
      limit: { type: "string" },
      offset: { type: "string" },
      live: { type: "boolean" },
      json: { type: "boolean" },
      yes: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [cmd, arg, ...extra] = positionals;
  if (v.help || cmd === "help") return;
  if (extra.length || (arg !== undefined && !["show", "replay", "delete"].includes(cmd ?? "")))
    throw new Error("Unexpected argument. Use npm run history -- help.");
  if (v.live && cmd !== "replay") throw new Error("--live applies only to replay.");
  if (v.status !== undefined && !statuses.includes(v.status as Status))
    throw new Error("Unknown status.");
  if (v.json && cmd && !["list", "stats", "show", "status"].includes(cmd))
    throw new Error("--json applies to list, stats, show or status.");
  const filter: Filters = {
    model: v.model,
    search: v.search,
    project: v.project,
    conversation: v.conversation,
    status: v.status as Status | undefined,
    days: v.days === undefined ? undefined : integer(v.days, "days", 1, 3650),
  };
  const limit = v.limit === undefined ? 20 : integer(v.limit, "limit", 1, 1000);
  const offset = v.offset === undefined ? 0 : integer(v.offset, "offset", 0);
  const hasFilters = Object.entries(filter).some(
    ([key, val]) => val !== undefined && !(cmd === "replay" && key === "model"),
  );
  const hasPage = v.offset !== undefined || v.limit !== undefined;
  if (cmd && !["list", "stats", "demo"].includes(cmd) && (hasFilters || hasPage))
    throw new Error("This command cannot be combined with filters or paging.");
  if (cmd === "stats" && hasPage) throw new Error("Paging is only available for lists.");
  if (v.yes && cmd !== "clear" && cmd !== "delete")
    throw new Error("--yes applies only to deletion.");
  if (cmd === "replay" && v.model !== undefined && !v.live)
    throw new Error("Choose --live explicitly to send a saved prompt to a model.");
  const interactive =
    (!cmd || cmd === "demo") && !v.json && !hasPage && process.stdin.isTTY && process.stdout.isTTY;
  return { cmd, arg, filter, limit, offset, interactive, flags: v };
}

type Command = NonNullable<ReturnType<typeof parseCommand>>;
const json = (value: unknown) => console.log(JSON.stringify(value, null, 2));
const notices = {
  full: "New prompts and replies are saved locally in plaintext.",
  metrics: "New requests save usage and timing only.",
  off: "Existing entries are retained.",
};

function printStatus(history: History, asJson: boolean) {
  const { retentionDays, maxEntries } = history.options;
  const mode = history.mode();
  const requests = history.stats().totals.requests;
  if (asJson) return json({ mode, file: history.file, retentionDays, maxEntries, requests });
  console.log(`PromptPort · ${mode} · ${requests} saved requests`);
  console.log(clean(history.file));
  console.log(`Retention · ${retentionDays} days, up to ${maxEntries} requests.`);
}

function printList(history: History, view: View, command: Command) {
  const { cmd, filter, limit, offset, flags } = command;
  const stats = cmd === "stats";
  const rows = stats ? [] : history.list(filter, limit, offset);
  if (flags.json) return json(stats ? history.stats(filter) : rows);

  const mode = history.mode();
  const { totals, models } = history.stats(filter);
  const lines = [
    view.heading(mode, stats ? "Usage" : "Requests", cmd === "demo"),
    view.rule(),
    view.strip(totals),
    "",
  ];
  if (stats) {
    lines.push(...view.summary(totals, models));
  } else if (rows.length) {
    const range = `${offset + 1}–${offset + rows.length} of ${totals.requests}`;
    lines.push(
      ...view.table(rows),
      view.rule(),
      view.dim(`Showing ${range}   ·   npm run history -- show ID`),
    );
  } else {
    lines.push(...view.empty(mode, !!totals.requests || Object.values(filter).some(Boolean)));
    if (!totals.requests && mode === "off")
      lines.push("", "npm run history -- on    ·    npm run history -- metrics");
  }
  console.log(lines.map((line) => " " + view.line(line)).join("\n"));
}

async function execute(history: History, config: Settings, command: Command) {
  const { cmd, arg, flags } = command;
  const color =
    !!process.stdout.isTTY && process.env.NO_COLOR === undefined && process.env.TERM !== "dumb";
  const view = new View(process.stdout.columns || 112, color);
  switch (cmd) {
    case "status":
      return printStatus(history, !!flags.json);
    case "off":
    case "on":
    case "full":
    case "metrics":
    case "default": {
      history.setMode(cmd === "on" ? "full" : cmd);
      const mode = history.mode();
      return console.log(`PromptPort history · ${mode}. ${notices[mode]}`);
    }
    case "clear":
    case "delete": {
      if (!flags.yes) throw new Error("Deletion requires --yes.");
      const n = cmd === "clear" ? history.clear() : history.remove(integer(arg, "request ID"));
      return console.log(`Deleted ${n} request(s).`);
    }
    case "show":
    case "replay": {
      const row = history.get(integer(arg, "request ID"));
      if (!row) throw new Error("Request not found or expired.");
      if (cmd === "show") {
        if (flags.json) return json(row);
        const heading = view.heading(history.mode(), "Conversation");
        return console.log([heading, view.rule(), ...view.detail(row)].join("\n"));
      }
      if (flags.live) return live(row, config, flags.model);
      if (!row.reply) throw new Error("No saved reply for this request.");
      return console.log(clean(row.reply));
    }
    case undefined:
    case "list":
    case "stats":
    case "demo":
      if (command.interactive) return browse(history, command.filter, cmd === "demo", color);
      return printList(history, view, command);
    default:
      throw new Error("Unknown command. Use npm run history -- help.");
  }
}

async function main() {
  const command = parseCommand();
  if (!command) return console.log(help);
  const config = settings(providers);
  const demo = command.cmd === "demo";
  const run = async (dir: string) => {
    const history = new History(
      dir,
      demo ? { mode: "full", retentionDays: 30, maxEntries: 100 } : config.history,
    );
    try {
      if (demo) samples(history);
      await execute(history, config, command);
    } finally {
      history.close();
    }
  };
  return demo ? isolated(run) : run(privateDirectory());
}

// A pager may close its input before a long conversation is finished.
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

main().catch((e) => {
  console.error("PromptPort · " + clean(e instanceof Error ? e.message : "History unavailable."));
  process.exitCode = 1;
});
