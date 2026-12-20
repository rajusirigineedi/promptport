import { emitKeypressEvents, type Key } from "node:readline";
import { History, type Filters, type Detail, type Entry } from "./store.ts";
import { View, clean, num } from "./view.ts";

type Page = "Requests" | "Usage" | "Conversation" | "Playback" | "Recording" | "Delete";
const hint = "↑↓ move   Enter open   / search   Tab usage   c capture   q quit";

function move(current: number, max: number, height: number, name?: string) {
  switch (name) {
    case "home":
      return 0;
    case "end":
      return max;
    case "up":
    case "k":
      return current - 1;
    case "down":
    case "j":
      return current + 1;
    case "pageup":
      return current - height;
    case "pagedown":
    case "space":
      return current + height;
    default:
      return current;
  }
}

export async function browse(store: History, initial: Filters, demo: boolean, color: boolean) {
  const { stdin, stdout } = process;
  let page: Page = "Requests";
  let filter = { ...initial };
  let search: string | undefined;
  let selected = 0,
    scroll = 0,
    total = 0,
    height = 10,
    maxScroll = 0;
  let current: Entry | undefined, detail: Detail | undefined;
  let notice = "";
  let cache: { key: string; lines: string[] } | undefined;
  const viewPage = (p: Page) => {
    page = p;
    scroll = 0;
    notice = "";
  };
  const reset = () => {
    selected = 0;
    scroll = 0;
  };
  let renderedVersion = "";
  function render(auto = false) {
    const rows = Math.max(8, stdout.rows || 24);
    const v = new View(stdout.columns || 90, color);
    const mode = store.mode();
    if (page === "Requests" || page === "Usage") {
      const version = [mode, store.version(), Math.floor(Date.now() / 60000)].join(":");
      if (auto && renderedVersion === version) return;
      renderedVersion = version;
    }
    const top = [v.heading(mode, page, demo), v.rule()];
    let body: string[] = [];
    let footer = demo ? hint.replace("c capture   ", "") : hint;
    let info = "";
    if (page === "Recording") {
      body = [
        v.ink("Choose what to keep", "white", true),
        "",
        "  o   Off       Stop recording new requests",
        "  m   Metrics   Timing, status, models and usage",
        "  f   Full      Also save prompts and answers",
        "",
        v.ink("Full mode stores plaintext on this device.", "amber"),
        "RAG passages and other sensitive text can be saved.",
        "Keep secrets out of your prompts. Changes apply immediately.",
        "Retention: " +
          store.options.retentionDays +
          " days, up to " +
          num(store.options.maxEntries) +
          " requests.",
      ];
      footer = "o off   m metrics   f full   Esc cancel";
    } else if (page === "Delete") {
      body = [
        v.ink("Delete request #" + detail!.id + " and its saved text?", "red", true),
        "This cannot be undone.",
      ];
      footer = "y delete   Esc cancel";
    } else if (page === "Conversation" || page === "Playback") {
      const key = [detail!.id, v.w, page].join(":");
      if (cache?.key !== key) cache = { key, lines: v.detail(detail!, page === "Playback") };
      body = cache.lines;
      footer =
        page === "Playback"
          ? "↑↓ scroll   Esc back   q quit"
          : "↑↓ scroll   r saved reply   t thread   " +
            (demo ? "" : "d delete   ") +
            "Esc back   q quit";
    } else {
      const { totals, models } = store.stats(filter);
      total = totals.requests;
      const tags = Object.entries(filter)
        .filter(([, val]) => val)
        .map(([k, val]) => k + " " + val)
        .join("   ");
      top.push(v.strip(totals));
      if (tags) top.push(v.ink(clean(tags).replaceAll("\n", " "), "amber"));
      top.push("");
      if (page === "Usage") {
        body = v.summary(totals, models);
        footer = "↑↓ scroll   Tab requests   / search   Esc back   q quit";
      } else {
        height = Math.max(1, rows - top.length - 5);
        selected = Math.max(0, Math.min(selected, total - 1));
        const offset = Math.floor(selected / height) * height;
        const records = store.list(filter, height, offset);
        current = records[selected - offset];
        info = total ? num(selected + 1) + " of " + num(total) : "";
        if (records.length) body = v.table(records, selected - offset);
        else body = v.empty(mode, !!tags);
        if (!records.length)
          footer = tags
            ? "Esc clear filters   / search   q quit"
            : "c choose recording mode   Tab usage   q quit";
        else if (v.w < 69)
          footer = "↕ move  ↵ open  / find  Tab stats  " + (demo ? "" : "c mode  ") + "q";
      }
    }
    const room = Math.max(1, rows - top.length - 4);
    if (page !== "Requests") height = room;
    maxScroll = Math.max(0, body.length - room);
    scroll = Math.min(Math.max(scroll, 0), maxScroll);
    if (maxScroll) info = scroll + 1 + "–" + (scroll + room) + " of " + body.length;
    const visible = body.slice(scroll, scroll + room);
    while (visible.length < room) visible.push("");
    const bottom =
      search !== undefined
        ? v.ink("/ " + clean(search).replace(/\s+/gu, " ") + "▏", "aqua")
        : v.dim(footer);
    const status =
      notice ||
      (demo
        ? "Sample data · no provider calls"
        : page === "Requests"
          ? "↻ Live   ·   / filter   ·   Esc reset"
          : "");
    const lines = [...top, ...visible, v.rule(), v.between(v.dim(status), v.dim(info)), bottom];
    stdout.write(
      "\x1b[H" +
        lines
          .slice(0, rows - 1)
          .map((s) => " " + v.line(s) + "\x1b[K")
          .join("\r\n") +
        "\x1b[J",
    );
  }

  await new Promise<void>((resolve, reject) => {
    emitKeypressEvents(stdin);
    stdin.setRawMode(true);
    stdin.resume();
    stdout.write("\x1b[?1049h\x1b[?25l");
    const timer = setInterval(() => {
      if ((page === "Requests" || page === "Usage") && search === undefined) refresh(true);
    }, 1800);
    const done = (error?: unknown) => {
      clearInterval(timer);
      stdin.off("keypress", press);
      stdout.off("resize", refresh);
      for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.off(sig, quit);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\x1b[?25h\x1b[?1049l");
      if (error) reject(error);
      else resolve();
    };
    const quit = () => done();
    function refresh(auto = false) {
      try {
        render(auto);
      } catch (error) {
        done(error);
      }
    }
    function press(char: string | undefined, key: Key) {
      try {
        const name = key.name;
        if (key.ctrl && (name === "c" || name === "d")) return quit();
        if (search !== undefined) {
          if (name === "escape") search = undefined;
          else if (name === "return") {
            filter.search = search.trim() || undefined;
            search = undefined;
            reset();
          } else if (name === "backspace") search = Array.from(search).slice(0, -1).join("");
          else if (char && !key.ctrl && !key.meta && !char.includes("\x1b") && search.length < 100)
            search += clean(char).replaceAll("\n", " ");
          return refresh();
        }
        if (char === "q") return quit();
        notice = "";
        if (page === "Recording") {
          if (name === "escape") viewPage("Requests");
          else if (char === "m" || char === "f" || char === "o") {
            const mode = char === "o" ? "off" : char === "m" ? "metrics" : "full";
            store.setMode(mode);
            viewPage("Requests");
            notice = "Recording mode · " + mode;
          }
        } else if (page === "Delete") {
          if (char === "y") {
            store.remove(detail!.id);
            viewPage("Requests");
            notice = "Deleted #" + detail!.id;
            detail = cache = undefined;
          } else viewPage("Conversation");
        } else if (name === "escape" || name === "left") {
          if (page === "Playback") viewPage("Conversation");
          else if (page !== "Requests") viewPage("Requests");
          else {
            filter = {};
            reset();
          }
        } else if (name === "tab" || char === "1" || char === "2") {
          viewPage(char === "2" || (name === "tab" && page === "Requests") ? "Usage" : "Requests");
        } else if (char === "c" && !demo) viewPage("Recording");
        else if (char === "/" && (page === "Requests" || page === "Usage"))
          search = filter.search ?? "";
        else if (page === "Requests" && (name === "return" || name === "right") && current) {
          detail = store.get(current.id);
          if (detail) viewPage("Conversation");
        } else if (page === "Conversation" && char === "r") viewPage("Playback");
        else if (page === "Conversation" && char === "d" && !demo) viewPage("Delete");
        else if (page === "Conversation" && char === "t") {
          if (detail?.conversation) {
            filter = { conversation: detail.conversation, project: detail.project };
            reset();
            viewPage("Requests");
          } else notice = "No conversation label. Use X-PromptPort-Conversation.";
        } else {
          if (page === "Requests") selected = move(selected, total - 1, height, name);
          else scroll = move(scroll, maxScroll, height, name);
        }
        refresh();
      } catch (error) {
        done(error);
      }
    }
    stdin.on("keypress", press);
    stdout.on("resize", refresh);
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(sig, quit);
    refresh();
  });
}
