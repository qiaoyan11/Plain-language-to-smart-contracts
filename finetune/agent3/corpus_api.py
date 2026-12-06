"""Private, content-addressed receipts for corpus preparation calls."""

import hashlib
import json
import os
import time
from collections import Counter

import httpx
from dotenv import load_dotenv

from finetune.agent3.generate_candidates import save
from finetune.agent3.pilot import TEACHER
from finetune.agent3.verify_holdouts import ROOT, load

WORK = ROOT / "data/private/agent3-finetune/corpus"


def dump(path, obj):
    save(path, json.dumps(obj, ensure_ascii=False, indent=2) + "\n")


def object_schema(fields):
    return {"type": "object", "properties": fields, "required": list(fields), "additionalProperties": False}


def client():
    load_dotenv(ROOT / ".env", override=False, interpolate=False)
    key = os.getenv("OPENAI_API_KEY", "").strip()
    if not key:
        raise SystemExit("Set OPENAI_API_KEY in the local project environment.")
    return httpx.Client(
        base_url="https://api.openai.com/v1/",
        timeout=120,
        trust_env=False,
        headers={"Authorization": "Bearer " + key},
    )


def receipt_path(stage, body):
    signature = json.dumps(body, ensure_ascii=False, sort_keys=True)
    return WORK / "receipts" / stage / (hashlib.sha256(signature.encode()).hexdigest() + ".json")


def cached(api, stage, endpoint, body):
    path = receipt_path(stage, body)
    if not path.exists():
        for attempt in range(5):
            try:
                response = api.post(endpoint, json=body)
            except httpx.TransportError:
                if attempt == 4:
                    raise
                time.sleep(2**attempt)
                continue
            if response.status_code == 200:
                dump(path, response.json())
                break
            if response.status_code not in (429, 500, 502, 503, 504) or attempt == 4:
                raise RuntimeError(f"{stage}: API returned HTTP {response.status_code}")
            try:
                retry_after = float(response.headers.get("retry-after", "0"))
            except ValueError:
                retry_after = 0
            time.sleep(min(45, max(2**attempt, retry_after)))
    return load(path)


def response_body(stage, system, user, schema):
    return {
        "model": TEACHER,
        "store": False,
        "instructions": system,
        "input": user,
        "text": {"format": {"type": "json_schema", "strict": True, "name": stage, "schema": schema}},
    }


def call(api, stage, system, user, schema):
    return cached(api, stage, "responses", response_body(stage, system, user, schema))


def parsed(response):
    if response.get("status") != "completed":
        raise ValueError("Incomplete structured response")
    return json.loads(
        "".join(
            p["text"]
            for m in response["output"]
            if m["type"] == "message"
            for p in m["content"]
            if p["type"] == "output_text"
        )
    )


def usage_totals():
    result = {}
    for folder in sorted((WORK / "receipts").iterdir()):
        totals = Counter()
        for file in folder.glob("*.json"):
            usage = load(file)["usage"]
            totals.update(
                calls=1,
                inputTokens=usage.get("input_tokens", usage.get("prompt_tokens", 0)),
                outputTokens=usage.get("output_tokens", 0),
                totalTokens=usage["total_tokens"],
            )
        result[folder.name] = dict(totals)
    return result
