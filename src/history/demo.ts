import { History, type Saved } from "./store.ts";

// A clearly labelled sandbox for learning the keyboard controls with capture off.
export function samples(h: History) {
  const prompts = [
    [
      "How should I evaluate a RAG bot?",
      "Test retrieval and answer quality separately. Start with real questions that have a known source passage.",
    ],
    [
      "Which library branches are open on Fridays?",
      "The North branch closes at 6 pm. The East branch stays open until 8 pm.",
    ],
    [
      "Summarize this customer feedback",
      "Readers want weekend hours, more workspaces and easier renewals.",
    ],
    [
      "When should the bot ask a follow-up?",
      "When the request has two plausible interpretations that lead to different answers.",
    ],
    [
      "What if no source matches?",
      "Say that the available documents do not answer the question. Offer to narrow the search.",
    ],
    [
      "Pull out the dates in this passage",
      "The library will close on 24 December and reopen on 27 December.",
    ],
  ] as const;
  const models = ["claude", "codex", "gemini", "cursor", "copilot"];
  for (let i = 17; i >= 0; i--) {
    const [content, response] = prompts[i % prompts.length]!;
    const model = models[i % models.length]!;
    const ok = i !== 4 && i !== 11;
    const ms = 1420 + ((i * 907) % 5580);
    const entry: Saved = {
      requestId: "req_demo_" + i,
      started: Date.now() - i * i * 220000,
      route: i % 2 ? "responses" : "chat",
      provider: model,
      model,
      upstream: null,
      project: i % 2 ? "library" : "rag-lab",
      conversation: i % 2 ? "hours" : "evaluation",
      replayOf: null,
      status: ok ? "ok" : "error",
      http: ok ? 200 : 429,
      code: ok ? null : "provider_rate_limit",
      stream: Number(i % 4 !== 3),
      json: 0,
      includeUsage: 0,
      chunks: ok && i % 4 !== 3 ? 32 + i : 0,
      firstMs: ok && i % 4 !== 3 ? Math.round(ms * 0.57) : null,
      queueMs: 4 * i,
      durationMs: ms,
      input: ok ? 540 + i * 76 : null,
      output: ok ? 97 + i * 12 : null,
      cached: null,
      reasoning: null,
      messages: [
        { role: "system", content: "Answer concisely using the supplied reference." },
        { role: "user", content },
      ],
      reply: ok ? response : null,
    };
    h.append(entry);
  }
}
