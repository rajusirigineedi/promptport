import { stripVTControlCharacters } from "node:util";
import type { Breakdown, Detail, Entry, Status, Totals } from "./store.ts";
import type { HistoryMode } from "../core/types.ts";

// Transcripts are untrusted, including escape sequences that can edit a
// terminal's clipboard, title or contents. Only this renderer may emit ANSI.
export function clean(value: string) {
  return stripVTControlCharacters(value)
    .replace(/\r\n?/g, "\n")
    .replaceAll("\t", "  ")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "");
}
function single(s: string) {
  return clean(s).replace(/\s+/gu, " ").trim();
}
const wide =
  /[\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60]/u;
function cells(ch: string) {
  return /[\p{Mark}\u200d]/u.test(ch) ? 0 : wide.test(ch) ? 2 : 1;
}
function width(s: string) {
  return Array.from(stripVTControlCharacters(s)).reduce((n, ch) => n + cells(ch), 0);
}
function cut(s: string, n: number) {
  if (n <= 0) return "";
  if (width(s) <= n) return s;
  let out = "",
    size = 0;
  for (const ch of s) {
    size += cells(ch);
    if (size >= n) break;
    out += ch;
  }
  return out + "…";
}
function fit(s: string, n: number, right = false) {
  const clipped = cut(single(s), n);
  const pad = " ".repeat(Math.max(0, n - width(clipped)));
  return right ? pad + clipped : clipped + pad;
}
function wrap(s: string, n: number) {
  const lines: string[] = [];
  for (const row of clean(s).split("\n")) {
    let line = "",
      size = 0;
    for (const word of row.split(/( +)/)) {
      const length = width(word);
      if (size && size + length > n) {
        lines.push(line.trimEnd());
        line = "";
        size = 0;
        if (!word.trim()) continue;
      }
      if (length <= n) {
        line += word;
        size += length;
        continue;
      }
      for (const ch of word) {
        if (size + cells(ch) > n) {
          lines.push(line);
          size = 0;
          line = "";
        }
        line += ch;
        size += cells(ch);
      }
    }
    lines.push(line);
  }
  return lines;
}
export function num(n: number | null) {
  return n === null ? "—" : n.toLocaleString("en-US");
}
export function duration(ms: number | null) {
  if (ms === null) return "—";
  if (ms < 1000) return ms + "ms";
  return (ms / 1000).toFixed(ms < 10000 ? 2 : 1) + "s";
}
const value = (e: Entry) => (e.input === null || e.output === null ? null : e.input + e.output);
const stamp = (ms: number) => {
  const d = new Date(ms);
  const time = d.toTimeString().slice(0, 5);
  return (
    (d.toDateString() === new Date().toDateString()
      ? "Today"
      : d.toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit" })) +
    " " +
    time
  );
};
const colors = {
  aqua: 80,
  lavender: 141,
  muted: 245,
  green: 114,
  amber: 215,
  red: 210,
  white: 255,
};
type Tone = keyof typeof colors;
const states: Record<Status, [string, Tone]> = {
  ok: ["✓", "green"],
  incomplete: ["◐", "amber"],
  error: ["×", "red"],
  cancelled: ["–", "muted"],
};
export class View {
  readonly w: number;
  readonly color: boolean;
  constructor(columns: number, color: boolean) {
    this.w = Math.min(Math.max(columns - 2, 30), 150);
    this.color = color;
  }

  ink(text: string, tone: Tone, bold = false) {
    return this.color
      ? "\x1b[" + (bold ? "1;" : "") + "38;5;" + colors[tone] + "m" + text + "\x1b[0m"
      : text;
  }
  dim(text: string) {
    return this.ink(text, "muted");
  }
  rule() {
    return this.dim("─".repeat(this.w));
  }
  between(left: string, right: string) {
    const space = this.w - width(left) - width(right);
    if (space < 1)
      return width(left) <= this.w ? left : cut(stripVTControlCharacters(left), this.w);
    return left + " ".repeat(space) + right;
  }
  heading(mode: HistoryMode, page: string, demo = false) {
    const label = demo
      ? "◇  DEMO"
      : mode === "full"
        ? "●  Full history"
        : mode === "metrics"
          ? "◐  Metrics only"
          : "○  History off";
    const title =
      this.ink("◆ PromptPort", "aqua", true) + this.dim("  /  ") + this.ink(page, "white", true);
    return this.between(title, this.ink(label, demo ? "amber" : mode === "off" ? "muted" : "aqua"));
  }
  strip(t: Totals) {
    const blocks = [
      this.ink(num(t.requests), "white", true) + (t.requests === 1 ? " request" : " requests"),
      this.ink(t.reported ? num(t.input + t.output) : "—", "aqua", true) + " tokens",
      this.ink(duration(t.avgFirst), "lavender", true) + " avg first",
      this.ink(duration(t.avgTotal), "white", true) + " avg total",
      this.ink(num(t.errors), t.errors ? "red" : "muted", true) +
        (t.errors === 1 ? " error" : " errors"),
    ];
    while (width(blocks.join("    ")) > this.w && blocks.length > 1) blocks.pop();
    return blocks.join("    ");
  }
  table(rows: Entry[], selected = -1) {
    const time = this.w >= 76 ? 12 : 0,
      alias = this.w >= 65 ? 13 : 9;
    const tokens = this.w >= 58 ? 10 : 0,
      first = this.w >= 95 ? 9 : 0,
      total = this.w >= 48 ? 9 : 0;
    const count = Math.max(4, ...rows.map((e) => String(e.id).length + 1));
    const title = this.w - 2 - count - 1 - time - 2 - alias - tokens - first - total;
    const row = (e?: Entry, i = -1) => {
      const focused = e && i === selected;
      const id = fit(e ? "#" + e.id : "ID", count, true) + " ";
      const when = fit(e ? stamp(e.started) : "LOCAL TIME", time);
      const [icon, tone] = e ? states[e.status] : ([" ", "muted"] as const);
      const model = fit(e ? e.model : "MODEL", alias - 1) + " ";
      const caption = e
        ? e.preview ||
          e.code ||
          [e.project, e.conversation].filter(Boolean).join(" / ") ||
          "Metrics only"
        : "CONVERSATION";
      const text = fit(caption, title);
      const numbers =
        fit(e ? num(value(e)) : "TOKENS", tokens, true) +
        fit(e ? duration(e.firstMs) : "FIRST", first, true) +
        fit(e ? duration(e.durationMs) : "TOTAL", total, true);
      if (!e) return this.dim("  " + id + when + "  " + model + text + numbers);
      const lead = focused ? "› " : "  ";
      if (focused && this.color)
        return (
          "\x1b[48;5;24;38;5;231;1m" +
          lead +
          id +
          when +
          icon +
          " " +
          model +
          text +
          numbers +
          "\x1b[0m"
        );
      return (
        lead +
        this.dim(id + when) +
        this.ink(icon, tone) +
        " " +
        this.ink(model, "lavender") +
        text +
        numbers
      );
    };
    return [row(), ...rows.map(row)];
  }
  summary(t: Totals, models: Breakdown[]) {
    const lines: string[] = [];
    const add = (s: string) => lines.push(...wrap(s, this.w));
    const percent = t.requests ? Math.round((t.ok * 1000) / t.requests) / 10 + "%" : "—";
    lines.push(this.ink("Outcomes", "white", true));
    add(
      percent +
        " successful   " +
        t.ok +
        " complete   " +
        t.incomplete +
        " limited   " +
        t.errors +
        " failed   " +
        t.cancelled +
        " cancelled",
    );
    lines.push("", this.ink("Token usage", "white", true));
    add(
      num(t.reported ? t.input : null) +
        " input   " +
        num(t.reported ? t.output : null) +
        " output   " +
        num(t.cached) +
        " cached   " +
        num(t.reasoning) +
        " reasoning",
    );
    add(
      "Usage reported on " +
        num(t.reported) +
        " of " +
        num(t.requests) +
        (t.requests === 1 ? " request." : " requests.") +
        " Cached and reasoning tokens are included in the totals.",
    );
    lines.push("", this.ink("By model", "white", true), this.rule());
    const largest = Math.max(1, ...models.map((m) => m.input + m.output));
    for (const m of models) {
      const name =
        m.model +
        (m.provider === m.model ? "" : " · " + m.provider) +
        (m.upstream ? "  /  " + m.upstream : "");
      const count = num(m.requests) + (m.requests === 1 ? " call" : " calls");
      lines.push(
        this.between(
          this.ink(cut(single(name), this.w - width(count) - 2), "lavender", true),
          count,
        ),
      );
      const n = m.input + m.output;
      const bar = Math.min(30, this.w - 20);
      const used = Math.round((bar * n) / largest);
      lines.push(
        this.between(
          this.ink("━".repeat(used), "aqua") + this.dim("─".repeat(bar - used)),
          (m.reported ? num(n) : "—") + " tokens",
        ),
      );
      add(
        num(m.reported ? m.input : null) +
          " in · " +
          num(m.reported ? m.output : null) +
          " out · " +
          duration(m.avgQueue) +
          " queue · " +
          duration(m.avgFirst) +
          " first · " +
          duration(m.avgTotal) +
          " total · " +
          m.errors +
          (m.errors === 1 ? " error" : " errors"),
      );
      lines.push("");
    }
    if (!models.length) lines.push(this.dim("No matching requests."));
    return lines;
  }
  detail(e: Detail, offline = false) {
    const out: string[] = [];
    const add = (s: string) => out.push(...wrap(s, this.w));
    const section = (title: string, text: string, tone: Tone) => {
      out.push("", this.ink(cut("╭─ " + title, this.w), tone, true));
      for (const line of wrap(text, this.w - 3)) out.push(this.ink("│  ", tone) + line);
      out.push(this.ink("╰─", tone));
    };
    const [icon, tone] = states[e.status];
    out.push(
      this.between(
        this.ink(cut("#" + e.id + "  " + single(e.model), this.w - 14), "white", true),
        this.ink(icon + " " + e.status, tone),
      ),
    );
    add(
      new Date(e.started).toLocaleString() +
        "   " +
        (e.route === "chat" ? "Chat Completions" : "Responses") +
        " · " +
        (e.stream ? "stream" : "single") +
        (e.json ? " · JSON" : ""),
    );
    if (offline) {
      out.push(this.ink("Saved reply · offline", "aqua"));
      if (e.reply) section("Assistant", e.reply, "aqua");
      else add("No reply stored for this request.");
      return out;
    }
    add(
      e.provider +
        " / " +
        (e.upstream ?? "CLI default") +
        "   " +
        e.http +
        (e.code ? " · " + e.code : ""),
    );
    if (e.project || e.conversation || e.replayOf)
      add(
        [
          e.project && "Project " + e.project,
          e.conversation && "Conversation " + e.conversation,
          e.replayOf && "Replay of #" + e.replayOf,
        ]
          .filter(Boolean)
          .join(" · "),
      );
    const metric = (name: string, text: string) => {
      const lines = wrap(text, this.w - 9);
      for (const [i, line] of lines.entries())
        out.push((i ? " ".repeat(9) : this.ink(name.padEnd(9), "white", true)) + line);
    };
    out.push("");
    metric(
      "Timing",
      duration(e.queueMs) +
        " queue · " +
        duration(e.firstMs) +
        " first text · " +
        duration(e.durationMs) +
        " total" +
        (e.stream ? " · " + e.chunks + " chunks" : ""),
    );
    if (e.input === null) metric("Tokens", "Usage unavailable");
    else
      metric(
        "Tokens",
        num(value(e)) +
          " total · " +
          num(e.input) +
          " in · " +
          num(e.output) +
          " out · " +
          num(e.cached) +
          " cached · " +
          num(e.reasoning) +
          " reasoning",
      );
    if (e.messages) {
      for (const m of e.messages)
        section(
          m.role[0]!.toUpperCase() + m.role.slice(1),
          m.content,
          m.role === "user" ? "lavender" : m.role === "assistant" ? "aqua" : "amber",
        );
      if (e.reply) section("Assistant · " + single(e.model), e.reply, "aqua");
    } else out.push("", this.dim("No conversation text saved."));
    out.push("", ...wrap(e.requestId, this.w).map((s) => this.dim(s)));
    return out;
  }

  empty(mode: HistoryMode, filtered: boolean) {
    if (filtered) return ["No matches. Clear the filters to see all requests."];
    if (mode === "off")
      return [
        "Recording is off. Choose a mode to start.",
        "Metrics keeps durations, outcomes and tokens.",
        "Full also saves messages and replies in plaintext.",
        "You can opt out of logging on individual requests.",
      ];
    return ["Waiting for your first request…", "Send a chat or Responses request to PromptPort."];
  }
  line(text: string) {
    if (width(text) > this.w) return cut(single(text), this.w);
    return text;
  }
}
