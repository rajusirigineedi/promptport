// Run from the project root after starting the server. Requires only Node.js.
import { readFile } from "node:fs/promises";

const port = Number(process.env.BRIDGE_PORT ?? 8787);
const token =
  process.env.BRIDGE_TOKEN ??
  (await readFile(new URL("../.local/bridge.key", import.meta.url), "utf8")).trim();
const model = process.argv[2] ?? "codex";
const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
  redirect: "error",
  body: JSON.stringify({
    model,
    messages: [
      {
        role: "system",
        content: "Answer only from the reference. Say unknown if the answer is missing.",
      },
      {
        role: "user",
        content: "Reference: The library closes at 6 pm on Fridays. When does it close on Friday?",
      },
    ],
  }),
  signal: AbortSignal.timeout(130000),
});
const data = await res.json();
if (!res.ok) {
  console.error(res.status, data.error.code, data.error.message);
  process.exitCode = 1;
} else {
  console.log(data.choices[0].message.content);
}
