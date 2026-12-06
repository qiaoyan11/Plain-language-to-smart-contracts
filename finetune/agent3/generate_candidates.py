"""Generate and independently check training candidates from the reviewed Agent 3 pilot."""
import hashlib
import json
import os
import tempfile
import unicodedata
from collections import Counter
from difflib import SequenceMatcher
from pathlib import Path

import httpx
from dotenv import load_dotenv

from agent3.model import OUTPUT_SCHEMA, read_output
from agent3.prompts import SYSTEM, build_user
from agent3.rules import decide
from finetune.agent3.pilot import TEACHER
from shared.handoff import ROOT

HERE = Path(__file__).resolve().parent
WORK = ROOT / "data/private/agent3-finetune/candidates"
NEEDS_ID = {"deposit", "acceptMilestone", "submitDelivery", "requestChanges", "claimMilestone"}
STYLES = ["a concise conversational request in English",
          "a polite, natural request in Spanish", "an informal request in Chinese"]
WRITER = ("Rewrite the supplied example in the requested style. Preserve the speaker, "
          "meaning, and whether a milestone is identified. Preserve the exact title or "
          "number if present. Do not add approval, payment instructions or other intent. "
          "Return one JSON object with just the string field message.")
MESSAGE_SCHEMA = {"type": "object", "properties": {"message": {"type": "string"}},
                  "required": ["message"], "additionalProperties": False}


def load(path):
    return json.loads(path.read_text())


def save(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as tmp:
        tmp.write(text)
    Path(tmp.name).replace(path)


def ask(client, instructions, prompt, name, schema):
    response = client.post("https://api.openai.com/v1/responses", json={
        "model": TEACHER, "store": False, "instructions": instructions, "input": prompt,
        "text": {"format": {"type": "json_schema", "name": name, "strict": True, "schema": schema}}})
    if response.is_error:
        raise SystemExit(f"API HTTP {response.status_code}. Completed examples are cached; rerun after resolving the error.")
    return response.json()


def normalized(text):
    return "".join(c for c in unicodedata.normalize("NFKC", text).casefold() if c.isalnum())


def generate(client, seed, style):
    writer_input = json.dumps({"example": seed["message"], "style": style}, ensure_ascii=False)
    draft = ask(client, WRITER, writer_input, "rewrite", MESSAGE_SCHEMA)
    if draft.get("status") != "completed":
        raise RuntimeError("Writer response incomplete; rerun to retry.")
    text = "".join(p["text"] for item in draft["output"] for p in item.get("content", [])
                   if p.get("type") == "output_text")
    message = json.loads(text)["message"].strip()
    if not message:
        raise ValueError("Writer returned an empty message.")
    user = build_user(message, seed["snapshot"])
    teacher = ask(client, SYSTEM, user, "agent3_intent", OUTPUT_SCHEMA)
    return {"message": message, "teacher": read_output(teacher),
            "usage": [draft.get("usage"), teacher.get("usage")]}


def main():
    prompt_path = "agent3/prompts.py"
    expected = load(ROOT / "experiments/PROMPTS_FROZEN.json")["files"][prompt_path]
    if "sha256:" + hashlib.sha256((ROOT / prompt_path).read_bytes()).hexdigest() != expected:
        raise SystemExit("Frozen prompt hash mismatch.")
    seeds = load(HERE / "pilot.json")
    blocked = [normalized(r["message"]) for r in load(ROOT / "agent3/cases/cases.json") + seeds]
    fixture = ROOT / "shared/examples/planAction.request.json"
    load_dotenv(ROOT / ".env")
    key = os.getenv("OPENAI_API_KEY")
    if not key:
        raise SystemExit("OPENAI_API_KEY is missing in this terminal.")
    records, chats = [], []
    reasons = Counter()
    with httpx.Client(headers={"Authorization": "Bearer " + key}, timeout=90) as client:
        for seed in seeds:
            for n, style in enumerate(STYLES, 1):
                fingerprint = json.dumps([expected, TEACHER, WRITER, seed, style], sort_keys=True)
                digest = hashlib.sha256(fingerprint.encode()).hexdigest()
                cache = WORK / "cache" / (digest + ".json")
                if not cache.exists():
                    save(cache, json.dumps(generate(client, seed, style), ensure_ascii=False))
                row = load(cache)
                label = seed["label"]
                message = row["message"]
                norm = normalized(message)
                if row["teacher"]["kind"] != label["kind"]:
                    reasons["kind mismatch"] += 1
                    continue
                if label["kind"] in NEEDS_ID and row["teacher"]["milestoneId"] != label["milestoneId"]:
                    reasons["milestone mismatch"] += 1
                    continue
                if not norm or any(SequenceMatcher(None, norm, s).ratio() >= 0.88 for s in blocked):
                    reasons["similar wording"] += 1
                    continue
                payload = load(fixture)["payload"]
                payload.update(message=message, snapshot=seed["snapshot"])
                payload["deployment"]["specVersion"] = 2 if payload["snapshot"].get("review") else 1
                result = decide(label, payload)
                intent = result.get("intent") or {}
                record = dict(seed, id=f'{seed["id"]}-variant-{n}', message=message,
                              user=build_user(message, payload["snapshot"]),
                              expect=dict(status=result["status"], action=intent.get("action"),
                                          milestoneId=intent.get("milestoneId")))
                records.append(record)
                blocked.append(norm)
                chats.append({"messages": [{"role": "system", "content": SYSTEM},
                                          {"role": "user", "content": record["user"]},
                                          {"role": "assistant", "content": json.dumps(label)}]})
            print(f'{seed["id"]} checked; {len(records)} retained so far', flush=True)
    save(WORK / "requests.json", json.dumps(records, indent=2, ensure_ascii=False))
    save(WORK / "candidates.jsonl", "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in chats))
    save(WORK / "counts.json", json.dumps(dict(retained=len(records), rejected=reasons), indent=2))
    print(f"Retained {len(records)} candidates in {WORK.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
