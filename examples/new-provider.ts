// Illustrative provider for a hypothetical CLI with a text-only, nonagent mode.
// Replace its binary and flags with those documented by your client.
import { malformed } from "../src/core/errors.ts";
import type { Provider } from "../src/core/types.ts";

export const example: Provider = {
  id: "example",
  binary: "example-cli",
  wire: "text",
  launch(input, model) {
    return {
      args: ["generate", "--no-tools", "--stdin", ...(model ? ["--model", model] : [])],
      input,
    };
  },
  decoder() {
    let complete = false;
    return {
      push(value) {
        if (typeof value !== "string" || !value.trim()) malformed();
        complete = true;
        return value;
      },
      finish() {
        if (!complete) malformed();
        return { finish: "stop" };
      },
    };
  },
};
