// Run after npm ci. In your own project, install the openai package.
import OpenAI from "openai";
import { readFileSync } from "node:fs";

const port = Number(process.env.BRIDGE_PORT ?? 8787);
const client = new OpenAI({
  apiKey:
    process.env.BRIDGE_TOKEN ??
    readFileSync(new URL("../.local/bridge.key", import.meta.url), "utf8").trim(),
  baseURL: `http://127.0.0.1:${port}/v1`,
  maxRetries: 0,
  timeout: 130000,
});
const stream = await client.chat.completions.create({
  model: process.argv[2] ?? "codex",
  stream: true,
  stream_options: { include_usage: true },
  messages: [{ role: "user", content: "Give me one tip for debugging a retrieval pipeline." }],
});
for await (const chunk of stream) {
  const text = chunk.choices[0]?.delta.content;
  if (text) process.stdout.write(text);
  if (chunk.usage) console.error("\nTokens reported:", chunk.usage.total_tokens);
}
process.stdout.write("\n");
