"""Review both frozen holdouts with the teacher. Run as a module from the repo root."""
import hashlib
import json
import os
from collections import Counter

import httpx
from dotenv import load_dotenv

from agent3.model import OUTPUT_SCHEMA, read_output
from agent3.prompts import SYSTEM, build_user
from finetune.agent3.generate_candidates import NEEDS_ID, ask, save
from finetune.agent3.pilot import TEACHER
from finetune.agent3.verify_holdouts import HERE, ROOT, load, main as verify_holdouts

CACHE = ROOT / "data/private/agent3-finetune/teacher-review"
USAGE_FIELDS = ("input_tokens", "output_tokens", "total_tokens")


def write_json(path, value):
    save(path, json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def teacher_call(client, row, cache):
    user = build_user(row["message"], row["snapshot"])
    # Include the item ID so identical rendered inputs in a state pair get separate calls.
    signature = json.dumps([row["id"], TEACHER, SYSTEM, user, OUTPUT_SCHEMA], sort_keys=True)
    path = cache / (hashlib.sha256(signature.encode()).hexdigest() + ".json")
    if not path.exists():
        response = ask(client, SYSTEM, user, "agent3_intent", OUTPUT_SCHEMA)
        # Save the body before parsing so inspection of an incomplete reply is free.
        write_json(path, response)
    response = load(path)
    label = read_output(response)
    usage = response.get("usage") or {}
    if any(type(usage.get(field)) is not int or usage[field] < 0 for field in USAGE_FIELDS):
        raise ValueError(f"{row['id']}: API response is missing valid token usage")
    return {"id": row["id"], "model": response["model"], "teacherLabel": label, "usage": usage}


def summarize(records):
    total = len(records)
    agreed = sum(r["agrees"] for r in records)
    usage = {name: sum(r["usage"][name] for r in records) for name in USAGE_FIELDS}
    return {"model": TEACHER, "status": "completed", "reviewed": total, "agreed": agreed,
            "disagreed": total - agreed, "agreement": agreed / total, "tokenUsage": usage}


def collect(client, folder, cache):
    all_records = {}
    for split in ("test", "blind"):
        records = []
        for row in load(folder / f"requests/{split}.json"):
            result = teacher_call(client, row, cache)
            gold, teacher = row["label"], result["teacherLabel"]
            fields = ["kind", "milestoneId"] if gold["kind"] in NEEDS_ID else ["kind"]
            differences = [f for f in fields if gold[f] != teacher[f]]
            result.update(frozenLabel=gold, agrees=not differences, differingFields=differences)
            records.append(result)
            if len(records) % 10 == 0:
                print(f"{split}: {len(records)} reviewed", flush=True)
        all_records[split] = records
    return all_records


def report(folder, all_records):
    stats = load(folder / "stats.json")
    for split, records in all_records.items():
        summary = summarize(records)
        differences = [r for r in records if not r["agrees"]]
        if split == "blind":
            summary["agreementSubsetIds"] = [r["id"] for r in records if r["agrees"]]
        stats["holdouts"][split]["teacherReview"] = summary
        write_json(folder / f"{split}_disagree.json", differences)
    combined = all_records["test"] + all_records["blind"]
    stats["holdoutTeacherReview"] = summarize(combined)
    stats["holdoutTeacherReview"]["returnedModels"] = dict(Counter(r["model"] for r in combined))
    write_json(folder / "teacher_review.json", all_records)
    write_json(folder / "stats.json", stats)


def main():
    verify_holdouts()
    load_dotenv(ROOT / ".env", override=False, interpolate=False)
    key = os.getenv("OPENAI_API_KEY", "").strip()
    if not key:
        raise SystemExit("OPENAI_API_KEY is missing. Set it in the repository .env file.")
    with httpx.Client(headers={"Authorization": "Bearer " + key}, timeout=90,
                      follow_redirects=False, trust_env=False) as client:
        results = collect(client, HERE, CACHE)
    verify_holdouts()
    report(HERE, results)


if __name__ == "__main__":
    main()
