"""Run with the OpenAI Python SDK installed. Replace the passage with your search result."""
import sys

from openai import APIStatusError

from bridge import client, printable

model = sys.argv[1] if len(sys.argv) > 1 else "codex"
passage = "Atlas handbook, section 3. Bicycles may be parked in the east courtyard."
question = "Where can I park my bicycle?"

try:
    with client() as api:
        result = api.responses.create(
            model=model,
            store=False,
            instructions="Answer in one sentence from the supplied passage. Cite the section.",
            input=f"Passage: {passage}\nQuestion: {question}",
        )
    print(printable(result.output_text))
except APIStatusError as error:
    raise SystemExit(printable(f"{error.status_code} {error.code}: {error.message}")) from None
