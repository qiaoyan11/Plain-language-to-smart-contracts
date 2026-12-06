"""Refuse a formal corpus with incorrect records or overlap across splits."""

import json
from collections import Counter

from agent3.prompts import SYSTEM, build_user
from finetune.agent3.corpus_candidates import wording_error
from finetune.agent3.corpus_leakage import WordingIndex, protected
from finetune.agent3.corpus_plan import KIND, development_cases
from finetune.agent3.generate_candidates import NEEDS_ID
from finetune.agent3.verify_holdouts import HERE, ROOT, check, digest, load, rule_result


def chat(row):
    return {
        "messages": [
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": build_user(row["message"], row["snapshot"])},
            {"role": "assistant", "content": json.dumps(row["label"], ensure_ascii=False)},
        ]
    }


def validate_corpus(seeds, splits):
    manifest = load(HERE / "FROZEN.json")
    for path, expected in manifest["files"].items():
        check(digest(ROOT / path) == expected, f"Frozen file changed: {path}")
    filename = "agent3/prompts.py"
    check(
        digest(ROOT / filename) == load(ROOT / "experiments/PROMPTS_FROZEN.json")["files"][filename],
        "Frozen prompt",
    )
    cases = development_cases()
    fixture = load(ROOT / "shared/examples/planAction.request.json")["payload"]
    source_map = {s["seedId"]: s for s in seeds}
    check(len(source_map) == len(seeds) and 150 <= len(seeds) <= 300, "Seed count or uniqueness")
    split_sources = {
        s: {r["sourceUrl"] for r in seeds if r["split"] == s and r["sourceType"] != "generated"}
        for s in splits
    }
    check(not split_sources["train"] & split_sources["valid"], "Source page shared across splits")
    held = protected()
    ids = {r["id"] for r in held}
    held_seeds = {r.get("seedId") for r in held}
    index = WordingIndex(held)
    for split in ("valid", "train"):
        rows = splits[split]
        check({r["label"]["kind"] for r in rows} == set(KIND.values()), f"{split} intents")
        check({r["contract"] for r in rows} == set(cases), f"{split} contract coverage")
        for r in rows:
            rid, snap = r["id"], r["snapshot"]
            s = source_map[r["seedId"]]
            check(rid not in ids and r["seedId"] not in held_seeds and s["split"] == split, rid)
            ids.add(rid)
            for key in ("scenario", "sourceUrl", "sourceType", "accessed"):
                check(s[key] == r[key], f"{rid} {key}")
            check(
                r["sourceUrl"] == "generated"
                if s["sourceType"] == "generated"
                else bool(r["sourceUrl"].startswith("https://") and r["accessed"]),
                rid,
            )
            ms = snap["milestones"]
            check([m["title"] for m in ms] == [m["title"] for m in cases[r["contract"]]["milestones"]], rid)
            check(
                [m["id"] for m in ms] == list(range(1, len(ms) + 1))
                and [m["paid"] for m in ms] == sorted([m["paid"] for m in ms], reverse=True),
                rid,
            )
            check(sum(int(m["amountWei"]) for m in ms) == int(snap["totalAmountWei"]), rid)
            balance = sum(int(m["amountWei"]) for m in ms if not m["paid"]) if snap["funded"] else 0
            check(
                int(snap["escrowBalanceWei"]) == balance
                and (snap["funded"] or not any(m["paid"] for m in ms)),
                rid,
            )
            label, teacher = r["label"], r["teacherLabel"]
            ref = r["referenceType"]
            mid = None
            if ref == "number":
                mid = r["reference"]
            elif ref == "title":
                (mid,) = [m["id"] for m in ms if m["title"] == r["reference"]]
            elif ref == "next":
                mid = next((m["id"] for m in ms if not m["paid"]), None)
            check(label == {"kind": KIND[r["scenario"]], "milestoneId": mid, "language": "en"}, rid)
            check(
                label["kind"] == teacher["kind"]
                and (label["kind"] not in NEEDS_ID or mid == teacher["milestoneId"]),
                rid,
            )
            check(wording_error(r, r["message"]) is None and r["expect"] == rule_result(r, fixture), rid)
            check(not index.matches(r["message"]), f"Near-duplicate message: {rid}")
            index.add(r["message"])


def main():
    stats = load(HERE / "stats.json")["corpus"]
    seeds = load(HERE / "seeds.json")
    splits = {s: load(HERE / f"requests/{s}.json") for s in ("train", "valid")}
    validate_corpus(seeds, splits)
    for path, expected in stats["publishedSha256"].items():
        check(digest(HERE / path) == expected, path)
    for split, rows in splits.items():
        data = [json.loads(line) for line in (HERE / f"data/{split}.jsonl").read_text().splitlines()]
        check(data == [chat(r) for r in rows], split + " training serialization")
        check(Counter(r["inputLanguage"] for r in rows) == stats["splits"][split]["byInputLanguage"], split)
    print(
        f"Verified {len(seeds)} seeds and {len(splits['train'])}/{len(splits['valid'])} train/valid records."
    )


if __name__ == "__main__":
    main()
