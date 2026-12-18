"""Live Responses API demo. Run with python3 examples/stream.py [codex|claude|gemini]."""
import os
import sys
from pathlib import Path
from time import monotonic

from openai import OpenAI

port = int(os.environ.get("BRIDGE_PORT", "8787"))
key_file = Path(__file__).resolve().parents[1] / ".local" / "bridge.key"
client = OpenAI(
    base_url=f"http://127.0.0.1:{port}/v1",
    api_key=os.environ.get("BRIDGE_TOKEN") or key_file.read_text().strip(),
    max_retries=0,
    timeout=130.0,
)

start = monotonic()
first = None
parts = []
with client.responses.stream(
    model=sys.argv[1] if len(sys.argv) > 1 else "codex",
    input="Explain RAG in six numbered steps, one sentence per step.",
    store=False,
) as stream:
    for event in stream:
        if event.type == "response.output_text.delta":
            if first is None:
                first = monotonic() - start
            parts.append(event.delta)
            print(event.delta, end="", flush=True)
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
