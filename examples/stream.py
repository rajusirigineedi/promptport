"""Live Responses API demo. Run with python3 examples/stream.py [codex|claude|gemini|cursor|copilot]."""
import sys
from time import monotonic

from bridge import client, printable

start = monotonic()
first = None
parts = []
with client() as api, api.responses.stream(
    model=sys.argv[1] if len(sys.argv) > 1 else "codex",
    input="Explain RAG in six numbered steps, one sentence per step.",
    store=False,
) as stream:
    for event in stream:
        if event.type == "response.output_text.delta":
            if first is None:
                first = monotonic() - start
            parts.append(event.delta)
            print(printable(event.delta), end="", flush=True)
        elif event.type in ("error", "response.failed", "response.incomplete"):
            raise SystemExit("Stream failed or ended early. Discard the partial answer.")
    result = stream.get_final_response()
if result.status != "completed" or first is None or result.output_text != "".join(parts):
    raise SystemExit("Stream ended without a matching final answer.")
print()
print(
    f"{len(parts)} deltas, first text at {first:.2f}s, complete at {monotonic() - start:.2f}s",
    file=sys.stderr,
)
