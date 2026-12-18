"""Run with the OpenAI Python SDK installed. Replace the passage with your search result."""
import os
import sys
from pathlib import Path

from openai import APIStatusError, OpenAI

port = int(os.environ.get("BRIDGE_PORT", "8787"))
key_path = Path(__file__).resolve().parents[1] / ".local" / "bridge.key"
client = OpenAI(
    api_key=os.environ.get("BRIDGE_TOKEN") or key_path.read_text().strip(),
    base_url=f"http://127.0.0.1:{port}/v1",
    max_retries=0,
    timeout=130.0,
)
model = sys.argv[1] if len(sys.argv) > 1 else "codex"
passage = "Atlas handbook, section 3. Bicycles may be parked in the east courtyard."
question = "Where can I park my bicycle?"

try:
    result = client.responses.create(
        model=model,
        store=False,
        instructions="Answer in one sentence from the supplied passage. Cite the section.",
        input=f"Passage: {passage}\nQuestion: {question}",
    )
    print(result.output_text)
except APIStatusError as error:
    raise SystemExit(f"{error.status_code} {error.code}: {error.message}") from None
