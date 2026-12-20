// Run after npm ci. In your own project, install the openai package.
import OpenAI from "openai";
import { connection, printable } from "./bridge.mjs";

const { baseURL, apiKey, model } = connection();
const client = new OpenAI({
  baseURL,
  apiKey,
  fetchOptions: { redirect: "error" },
  maxRetries: 0,
  timeout: 130000,
});
const started = performance.now();
const elapsed = () => ((performance.now() - started) / 1000).toFixed(2);
let first;
let deltas = 0;
let complete = false;
let tokens;
const stream = await client.chat.completions.create({
  model,
  stream: true,
  stream_options: { include_usage: true },
  messages: [
    {
      role: "user",
      content: "Give six numbered tips for debugging a retrieval pipeline, one sentence each.",
    },
  ],
});
for await (const chunk of stream) {
  const text = chunk.choices[0]?.delta.content;
  if (text) {
    first ??= elapsed();
    deltas++;
    process.stdout.write(printable(text));
  }
  if (chunk.choices[0]?.finish_reason === "stop") complete = true;
  if (chunk.usage) tokens = chunk.usage.total_tokens;
}
process.stdout.write("\n");
if (!complete || first === undefined)
  throw new Error("Incomplete text stream. Discard partial output.");
console.error(deltas + " deltas, first text at " + first + "s, complete at " + elapsed() + "s");
if (tokens !== undefined) console.error("Tokens reported:", tokens);
