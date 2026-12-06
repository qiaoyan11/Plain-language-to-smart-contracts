"""Publish train/validation only after teacher, cross-split and schema checks pass."""

import hashlib
import json
from collections import Counter

from agent3.model import OUTPUT_SCHEMA, read_output
from agent3.prompts import SYSTEM, build_user
from finetune.agent3.check_corpus import chat, validate_corpus
from finetune.agent3.corpus_api import (
    WORK,
    client,
    dump,
    load,
    receipt_path,
    response_body,
    usage_totals,
)
from finetune.agent3.corpus_leakage import (
    WordingIndex,
    protected,
    semantic_audit,
    vectors,
)
from finetune.agent3.corpus_plan import TARGET, seed_library, stable
from finetune.agent3.generate_candidates import save
from finetune.agent3.pilot import TEACHER
from finetune.agent3.verify_holdouts import HERE, ROOT, rule_result


def choose(rows, split, fixed, reasons, allow_reallocation):
    pool = list(rows)
    index = WordingIndex(fixed)
    wanted = TARGET[split]
    total = sum(wanted.values())
    lang_goal = {
        "en": round(total * 0.9),
        "es": round(total * 0.05),
        "zh": total - round(total * 0.9) - round(total * 0.05),
    }
    counts = {name: Counter() for name in ("kind", "lang", "seed", "contract", "style", "state", "reference")}
    selected = []
    while len(selected) < total:
        choices = [r for r in pool if counts["kind"][r["label"]["kind"]] < wanted[r["label"]["kind"]]]
        if not choices and allow_reallocation:
            choices = pool
        if not choices:
            break

        def rank(r):
            k, lang = r["label"]["kind"], r["inputLanguage"]
            # Preserve scarce classes/languages and give more independent seeds a turn.
            return (
                counts["lang"][lang] >= lang_goal[lang],
                counts["kind"][k] / wanted[k],
                counts["lang"][lang] / lang_goal[lang],
                counts["seed"][r["seedId"]],
                counts["contract"][r["contract"]],
                counts["style"][r["style"]],
                counts["state"][r["state"]],
                counts["reference"][r["referenceType"]],
                r["id"],
            )

        r = min(choices, key=rank)
        pool.remove(r)
        if index.matches(r["message"]):
            reasons["similar wording within selected corpus"] += 1
            continue
        selected.append(r)
        index.add(r["message"])
        for name, key in (
            ("kind", r["label"]["kind"]),
            ("lang", r["inputLanguage"]),
            ("seed", r["seedId"]),
            ("contract", r["contract"]),
            ("style", r["style"]),
            ("state", r["state"]),
            ("reference", r["referenceType"]),
        ):
            counts[name][key] += 1
    return selected


def distribution(rows):
    return {
        name: dict(sorted(Counter(values).items()))
        for name, values in {
            "byKind": [r["label"]["kind"] for r in rows],
            "byState": [r["state"] for r in rows],
            "byContract": [r["contract"] for r in rows],
            "byStyle": [r["style"] for r in rows],
            "bySourceType": [r["sourceType"] for r in rows],
            "bySourceUrl": [r["sourceUrl"] for r in rows],
            "byInputLanguage": [r["inputLanguage"] for r in rows],
            "byReference": [r["referenceType"] for r in rows],
            "byScenario": [r["scenario"] for r in rows],
            "byRuleStatus": [r["expect"]["status"] for r in rows],
        }.items()
    }


def main():
    seeds = load(HERE / "seeds.json") if (HERE / "seeds.json").exists() else seed_library()
    by_id = {s["seedId"]: s for s in seeds}
    holdouts = protected()
    reserved = WordingIndex(holdouts)
    waves = sorted(WORK.glob("wave-*.json"))
    all_rows = [r for p in waves for r in load(p)]
    allow_reallocation = len(waves) > 1
    if not all_rows or len({r["id"] for r in all_rows}) != len(all_rows):
        raise ValueError("Expected unique candidates in saved waves")
    reasons = Counter(r["rejected"] for r in all_rows if r["rejected"])
    candidates = []
    for r in all_rows:
        if not r["rejected"]:
            if reserved.matches(r["message"]):
                reasons["similar wording to frozen benchmark"] += 1
            else:
                candidates.append(r)
    with client() as api:
        vecs = vectors(api, holdouts + candidates)
        flagged, first = semantic_audit(api, candidates, holdouts, vecs)
        reasons["paraphrase of frozen benchmark"] += len(flagged)
        safe = [r for r in candidates if r["id"] not in flagged]
        valid = choose(
            [r for r in safe if by_id[r["seedId"]]["split"] == "valid"],
            "valid",
            [],
            reasons,
            allow_reallocation,
        )
        train = [r for r in safe if by_id[r["seedId"]]["split"] == "train"]
        val_index = WordingIndex(valid)
        distinct = [r for r in train if not val_index.matches(r["message"])]
        reasons["similar wording to validation"] += len(train) - len(distinct)
        flagged, second = semantic_audit(api, distinct, valid, vecs)
        reasons["paraphrase of validation"] += len(flagged)
        train = choose(
            [r for r in distinct if r["id"] not in flagged], "train", valid, reasons, allow_reallocation
        )
    splits = {"train": train, "valid": valid}
    shortages = {}
    for split, rows in splits.items():
        counts = Counter(r["label"]["kind"] for r in rows)
        shortages[split] = {k: n - counts[k] for k, n in TARGET[split].items() if n > counts[k]}
        print(split, len(rows), dict(counts), dict(Counter(r["inputLanguage"] for r in rows)), flush=True)
    print("Shortages", shortages, "Filter counts", dict(reasons), flush=True)
    dump(WORK / "shortages.json", shortages)
    if any(len(rows) < sum(TARGET[split].values()) for split, rows in splits.items()):
        raise SystemExit("More candidates are needed. Training files were not written.")
    fixture = load(ROOT / "shared/examples/planAction.request.json")["payload"]
    for split, rows in splits.items():
        rows.sort(key=lambda r: stable(r["id"]))
        for r in rows:
            s = by_id[r["seedId"]]
            r.update({k: s[k] for k in ("sourceUrl", "accessed", "sourceType", "speaker")})
            r.pop("rejected")
            r["expect"] = rule_result(r, fixture)
            body = response_body("teacher", SYSTEM, build_user(r["message"], r["snapshot"]), OUTPUT_SCHEMA)
            receipt = load(receipt_path("teacher", body))
            if receipt["model"] != TEACHER or read_output(receipt) != r["teacherLabel"]:
                raise ValueError(f"Teacher receipt does not match {r['id']}")
            r["teacherUsage"] = {
                k: receipt["usage"][k] for k in ("input_tokens", "output_tokens", "total_tokens")
            }
    validate_corpus(seeds, splits)
    stats = load(HERE / "stats.json")
    reasons["eligible surplus beyond selection"] = (
        len(all_rows) - sum(reasons.values()) - len(train) - len(valid)
    )
    review_counts = {}
    for split in splits:
        reviewed = [r for r in all_rows if "teacherLabel" in r and by_id[r["seedId"]]["split"] == split]
        agree = sum(not (r.get("rejected") or "").startswith("teacher ") for r in reviewed)
        review_counts[split] = {
            "reviewed": len(reviewed),
            "agreed": agree,
            "agreement": agree / len(reviewed),
        }
    source_stats = (
        load(WORK / "source_counts.json")
        if (WORK / "source_counts.json").exists()
        else stats["corpus"]["sourceExtraction"]
    )
    corpus = {
        "sourceExtraction": source_stats,
        "seedCount": len(seeds),
        "additionalWaveQuotas": {
            p.stem.split("-")[-1]: load(p) for p in sorted((WORK / "plans").glob("needs-*.json"))
        },
        "seedsBySourceType": dict(Counter(s["sourceType"] for s in seeds)),
        "seedsBySourceUrl": dict(sorted(Counter(s["sourceUrl"] for s in seeds).items())),
        "seedsBySplit": dict(Counter(s["split"] for s in seeds)),
        "candidateCount": len(all_rows),
        "filterCounts": dict(reasons),
        "teacherReview": review_counts,
        "semanticChecks": {"againstFrozen": first, "againstValidation": second},
        "usage": usage_totals(),
        "splits": {
            s: dict(
                records=len(rows), representedSeeds=len({r["seedId"] for r in rows}), **distribution(rows)
            )
            for s, rows in splits.items()
        },
    }
    corpus["usageTotals"] = {
        key: sum(stage[key] for stage in corpus["usage"].values())
        for key in ("calls", "inputTokens", "outputTokens", "totalTokens")
    }
    files = {"seeds.json": json.dumps(seeds, ensure_ascii=False, indent=2) + "\n"}
    for split, rows in splits.items():
        files[f"requests/{split}.json"] = json.dumps(rows, ensure_ascii=False, indent=2) + "\n"
        files[f"data/{split}.jsonl"] = "".join(json.dumps(chat(r), ensure_ascii=False) + "\n" for r in rows)
    corpus["publishedSha256"] = {
        name: "sha256:" + hashlib.sha256(content.encode()).hexdigest() for name, content in files.items()
    }
    stats["corpus"] = corpus
    for filename, content in files.items():
        save(HERE / filename, content)
    dump(HERE / "stats.json", stats)


if __name__ == "__main__":
    main()
