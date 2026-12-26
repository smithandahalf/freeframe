"""Calls to Claude for the AI helpers (fork).

Mostly text goes out (transcript lines, script dialogue, cue names), never
the media. The one exception is opt-in: "Read with Claude" on a script PDF
sends pictures of its pages. Every call's token use is counted per month in Redis, so the settings
page can show what this month has cost against the plan's credit.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone

import httpx

from ..config import settings

API_URL = "https://api.anthropic.com/v1/messages"
API_VERSION = "2023-06-01"

#: USD per million tokens (input, output), for the usage readout only.
PRICES = {
    "claude-sonnet-5-5": (2.0, 10.0),
    "claude-opus-5-5": (4.0, 20.0),
    "claude-haiku-5-5": (0.10, 0.50),
}
#: Reading a cached prompt costs a tenth of fresh input (a twentieth on these
#: models), and writing it a quarter more than fresh.
CACHE_READ_FACTOR = 0.1
CACHE_READ_FACTORS = {"claude-sonnet-5-5": 0.05, "claude-opus-5-5": 0.05}
CACHE_WRITE_FACTOR = 1.25


class AiError(RuntimeError):
    """Plain-language reason an AI call failed."""


class AiUnreadable(AiError):
    """The answer couldn't be read as JSON (fork): cut off at max_tokens, or
    malformed. Asking about less at once usually fixes it. `text` is what came."""

    def __init__(self, message: str, text: str = ""):
        super().__init__(message)
        self.text = text


class AiBusy(AiError):
    """Worth trying again in a while (fork): rate limited, overloaded, or not
    reached. `retry_after`: seconds Claude asked for, if it did."""

    def __init__(self, message: str, retry_after: float | None = None):
        super().__init__(message)
        self.retry_after = retry_after


class AiTimeout(AiBusy):
    """No answer in time (fork). Asking about less at once may fix it."""


def enabled() -> bool:
    return bool(settings.anthropic_api_key.strip())


def _month() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m")


def _record_usage(model: str, usage: dict) -> None:
    try:
        from .redis_service import get_redis
        r = get_redis()
        key = f"ai:usage:{_month()}"
        fresh_in = int(usage.get("input_tokens") or 0)
        written = int(usage.get("cache_creation_input_tokens") or 0)
        cached = int(usage.get("cache_read_input_tokens") or 0)
        out = int(usage.get("output_tokens") or 0)
        price_in, price_out = PRICES.get(model, PRICES["claude-sonnet-5-5"])
        read_factor = CACHE_READ_FACTORS.get(model, CACHE_READ_FACTOR)
        micro = round((fresh_in + written * CACHE_WRITE_FACTOR + cached * read_factor) * price_in + out * price_out)
        pipe = r.pipeline()
        pipe.hincrby(key, "input", fresh_in + written + cached)
        pipe.hincrby(key, "output", out)
        pipe.hincrby(key, "calls", 1)
        pipe.hincrby(key, "micro_usd", micro)  # millionths of a dollar
        pipe.expire(key, 60 * 60 * 24 * 100)
        pipe.execute()
    except Exception:
        pass


def month_usage() -> dict:
    try:
        from .redis_service import get_redis
        raw = get_redis().hgetall(f"ai:usage:{_month()}") or {}
        val = lambda k: int(raw.get(k) or raw.get(k.encode()) or 0)  # noqa: E731
        return {"calls": val("calls"), "input_tokens": val("input"), "output_tokens": val("output"),
                "usd": round(val("micro_usd") / 1_000_000, 2)}
    except Exception:
        return {"calls": 0, "input_tokens": 0, "output_tokens": 0, "usd": 0.0}


def _retry_after(res) -> float | None:
    try:
        return max(0.0, float(res.headers.get("retry-after")))
    except (AttributeError, TypeError, ValueError):
        return None


def ask_json(system: str, cached_context: str, prompt: str, *, max_tokens: int = 8000, timeout: float = 240,
             images: list[tuple[str, str]] | None = None, model: str | None = None) -> dict:
    """One call that must answer with a JSON object. `cached_context` (the
    script, say) is marked for prompt caching, so repeating it across the
    chunks of one job is charged at the cached rate after the first."""
    if not enabled():
        raise AiError("AI isn't set up on this server (no ANTHROPIC_API_KEY).")
    content = []
    if cached_context:
        content.append({"type": "text", "text": cached_context, "cache_control": {"type": "ephemeral"}})
    for media_type, data in images or []:
        content.append({"type": "image", "source": {"type": "base64", "media_type": media_type, "data": data}})
    content.append({"type": "text", "text": prompt})
    try:
        res = httpx.post(
            API_URL,
            headers={
                "x-api-key": settings.anthropic_api_key.strip(),
                "anthropic-version": API_VERSION,
                "content-type": "application/json",
            },
            json={
                "model": model or settings.ai_model,
                "max_tokens": max_tokens,
                "system": system,
                "messages": [{"role": "user", "content": content}],
            },
            timeout=timeout,
        )
    except httpx.ReadTimeout as err:
        raise AiTimeout("Claude took too long to answer.") from err
    except httpx.HTTPError as err:
        raise AiBusy(f"Couldn't reach Claude: {type(err).__name__}") from err
    if res.status_code == 401:
        raise AiError("Claude refused the API key. Check ANTHROPIC_API_KEY.")
    if res.status_code in (402, 403) or (res.status_code == 400 and "credit" in res.text.lower()):
        raise AiError("No API credit left this month. It refreshes with your plan, or add credit in the Console.")
    if res.status_code == 429:
        raise AiBusy("Claude is busy (rate limited). Try again in a minute.", _retry_after(res))
    if res.status_code >= 500:
        raise AiBusy(f"Claude answered {res.status_code}.", _retry_after(res))
    if res.status_code >= 400:
        raise AiError(f"Claude answered {res.status_code}.")
    data = res.json()
    _record_usage(data.get("model") or settings.ai_model, data.get("usage") or {})
    text = "".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text")
    if data.get("stop_reason") == "max_tokens":
        # Cut off mid-answer (fork): the JSON can't be whole.
        try:
            return parse_json(text)
        except AiError:
            raise AiUnreadable("Claude's answer was too long and got cut off.", text) from None
    return parse_json(text)


def parse_json(text: str) -> dict:
    """The JSON object in an answer, with or without a ``` fence around it."""
    t = text.strip()
    m = re.search(r"```(?:json)?\s*(.*?)```", t, re.S)
    if m:
        t = m.group(1).strip()
    start, end = t.find("{"), t.rfind("}")
    if start < 0 or end < start:
        raise AiUnreadable("Claude's answer wasn't readable.", text)
    try:
        return json.loads(t[start:end + 1])
    except json.JSONDecodeError as err:
        raise AiUnreadable("Claude's answer wasn't readable.", text) from err
