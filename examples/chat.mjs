// Run from the project root after starting the server. Requires only Node.js.
import { connection, printable } from "./bridge.mjs";

const { baseURL, apiKey, model } = connection();
const res = await fetch(baseURL + "/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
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
  console.error(res.status, printable(data.error.code), printable(data.error.message));
  process.exitCode = 1;
} else {
  console.log(printable(data.choices[0].message.content));
}
