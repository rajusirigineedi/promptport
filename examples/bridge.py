"""Shared connection settings for the Python examples."""
import os
import re
from pathlib import Path

from openai import DefaultHttpxClient, OpenAI


def client() -> OpenAI:
    port = int(os.environ.get("BRIDGE_PORT", "8787"))
    if not 1 <= port <= 65535:
        raise ValueError("Invalid BRIDGE_PORT")
    key = Path(__file__).resolve().parents[1] / ".local" / "bridge.key"
    token = os.environ.get("BRIDGE_TOKEN") or key.read_text().strip()
    if not token:
        raise ValueError("Missing PromptPort token")
    return OpenAI(
        base_url=f"http://127.0.0.1:{port}/v1",
        api_key=token,
        max_retries=0,
        timeout=130.0,
        http_client=DefaultHttpxClient(trust_env=False, follow_redirects=False),
    )


def printable(text: str) -> str:
    """Keep newlines and tabs, but drop terminal controls and direction overrides."""
    return re.sub(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]", "", text)
