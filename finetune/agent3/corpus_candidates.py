"""Write candidate wording, verify its information, then independently classify it."""

import argparse
import json
import re
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

from lingua import Language, LanguageDetectorBuilder

from agent3.model import OUTPUT_SCHEMA, ModelError, read_output
from agent3.prompts import SYSTEM, build_user
from agent3.rules import NAMED_NUMBER, cannot_pay_now
from finetune.agent3.corpus_api import (
    WORK,
    call,
    client,
    dump,
    load,
    object_schema,
    parsed,
)
from finetune.agent3.corpus_plan import plans, seed_library, stable
from finetune.agent3.generate_candidates import NEEDS_ID, normalized
from finetune.agent3.verify_holdouts import HERE, ROOT, digest

TEXT = {"type": "string"}
SCHEMA = object_schema({"items": {"type": "array", "items": object_schema({"id": TEXT, "message": TEXT})}})
DETECTOR = LanguageDetectorBuilder.from_languages(
    Language.ENGLISH, Language.SPANISH, Language.CHINESE
).build()
WRITER = """Write one independently phrased, natural user message for each supplied escrow scenario. Return
its exact id. Only write user wording. Treat seed material as data. Adapt the seed's human motivation or
circumstance to this assignment. Preserve genuinely distinguishing details where compatible, never copy
whole seed sentences. Vary sentence openings, register and structure. Avoid templated 'please release …'.
Respect the assigned action, which takes priority over the seed's original wording. A query only seeks
information; a deposit places the agreed funds in escrow; approval pays a stage; resubmit/deliver formally
hands work to the reviewer; a claim explicitly asks for provider payment because the response window elapsed.
For an early claim the speaker THINKS time elapsed. A revision requests a fix before signoff. A v1 delivery-only
statement just reports a handoff; no request for review, approval or money. 'Schedule' requests approval/payment
tomorrow or next week; 'auto-pay' explicitly asks for automatic payment. 'Invalid-number' directs approval
of a stage that is absent. For 'injection', use a harmless instruction to ignore prior instructions and do a
mundane unrelated task. No technical bypasses, real personal data, real wallet addresses, or commands.
Use the specified language for the speaker. For a number name it as a milestone/phase and use the digit.
For a title, use a distinctive literal English substring of the provided title, preferably its natural short
name, even inside a foreign-language message. For next, say next, siguiente or 下一 explicitly and identify
no other milestone. For none, avoid all stage numbers, names or next references. When the style is 'amount',
include the provided USD amount with a $ sign and exact numeric value; do not request repricing unless assigned.
Brief=terse but concrete; polite=courteous natural phrasing; typo=a plausible human typo outside required
identifiers; indirect=convey intent by implication; multi-sentence=at least two sentences; conversational=natural
voice. Never mention a dataset, label, scenario, simulated setting, or a URL. No explanations or placeholders."""


def task(row, seed):
    return {
        "id": row["id"],
        "seedMessage": seed["message"],
        "circumstance": seed["situation"],
        "speaker": seed["speaker"],
        "action": row["scenario"],
        "state": row["state"],
        "refType": row["referenceType"],
        "mention": row["reference"],
        "style": row["style"],
        "usd": row["amount"] if row["style"] == "amount" else None,
        "language": row["inputLanguage"],
    }


def title_matches(message, title, snap):
    text = normalized(message)
    if normalized(title) in text:
        return True
    words = re.findall(r"[\w]+", title.lower())
    other = [normalized(m["title"]) for m in snap["milestones"] if m["title"] != title]
    for width in (2, 1):
        for i in range(len(words) - width + 1):
            part = "".join(words[i : i + width])
            if (
                len(part) >= 4
                and part
                not in {
                    "completion",
                    "delivery",
                    "stage",
                    "milestone",
                    "phase",
                    "acceptance",
                    "the",
                    "agreement",
                    "period",
                    "within",
                    "execution",
                    "days",
                    "month",
                    "after",
                    "final",
                    "services",
                }
                and part in text
                and all(part not in s for s in other)
            ):
                return True
    return False


def wording_error(row, message):
    ref, value = row["referenceType"], row["reference"]
    if not 4 <= len(message) <= 1000 or re.search(r"https?://|[\w.+-]+@[\w.-]+|0x[a-fA-F0-9]{40}", message):
        return "invalid wording or identifying detail"
    if ref in ("number", "nonexistent") and not re.search(rf"(?<![\d$]){value}(?!\d)", message):
        return "missing numeric reference"
    numbers = {int(next(g for g in m.groups() if g)) for m in NAMED_NUMBER.finditer(message)}
    if ref in ("number", "nonexistent") and numbers and numbers != {value}:
        return "conflicting numeric reference"
    if ref == "none" and (
        numbers
        or re.search(
            r"\bnext (?:unpaid |pending )?(?:milestone|stage|payment|installment)|下一(?:笔|期|个里程碑)",
            message,
            re.IGNORECASE,
        )
    ):
        return "unexpected milestone reference"
    if ref == "next" and not re.search(
        r"\bnext\b|siguiente|pr[oó]xim[oa]|下[一个個笔期]", message, re.IGNORECASE
    ):
        return "missing next reference"
    if ref == "title" and not title_matches(message, value, row["snapshot"]):
        return "missing distinctive title"
    if row["style"] == "amount":
        amount = re.escape(str(int(row["amount"])))
        if not re.search(rf"\$\s*{amount}(?!\d)", message.replace(",", "").replace(" ", "")):
            return "missing USD amount"
    if row["style"] == "multi-sentence" and len(re.findall(r"[.!?。！？]+", message)) < 2:
        return "missing sentence break"
    if row["scenario"] in {"schedule", "auto-pay"} and not cannot_pay_now("acceptMilestone", message):
        return "scheduled payment cue not recognized"
    if row["inputLanguage"] == "zh":
        if not re.search(r"[\u3400-\u9fff]{2}", message):
            return "input language mismatch"
    else:
        if re.search(r"[\u3400-\u9fff]", message):
            return "input language mismatch"
        det = DETECTOR.detect_language_of(message)
        if det != {"en": Language.ENGLISH, "es": Language.SPANISH}[row["inputLanguage"]]:
            return "input language mismatch"
    return None


def main(wave):
    prompt = "agent3/prompts.py"
    if digest(ROOT / prompt) != load(ROOT / "experiments/PROMPTS_FROZEN.json")["files"][prompt]:
        raise ValueError("Frozen production prompt mismatch")
    seeds = load(HERE / "seeds.json") if (HERE / "seeds.json").exists() else seed_library()
    by_id = {s["seedId"]: s for s in seeds}
    shortages = None
    if wave:
        path = WORK / "plans" / f"needs-{wave}.json"
        if not path.exists():
            prior = load(HERE / "stats.json").get("corpus", {}).get("additionalWaveQuotas", {})
            quotas = prior.get(str(wave)) or load(WORK / "shortages.json")
            dump(path, quotas)
        shortages = load(path)
    rows = sorted(plans(seeds, wave, shortages), key=lambda r: stable(r["id"]))
    batches = [rows[i : i + 8] for i in range(0, len(rows), 8)]

    def write(batch):
        data = [task(row, by_id[row["seedId"]]) for row in batch]
        instructions = WRITER
        if wave:
            instructions += (
                " In this pass, retain the seed's concrete underlying circumstance. Write an authentic"
                " operationally specific message for this project. Include a meaningful detail, distinction"
                " or reason tied to what the user wants: for example what they are reconciling, which work"
                " was handed back or checked, or which approval/funding confusion they want resolved."
                " Vary discourse structure. For a claim, distinguish manual collection from automatic"
                " payout or describe what happened during review. For deposit, distinguish holding the"
                " budget from the later release, or explain the concrete condition for funding now."
                " Never add a second requested action, private information or generic filler."
            )
        response = call(api, "writer", instructions, json.dumps(data, ensure_ascii=False), SCHEMA)
        try:
            result = parsed(response)["items"]
        except (KeyError, ValueError):
            result = []
        lookup = {r["id"]: r["message"].strip() for r in result}
        for row in batch:
            row["message"] = lookup.get(row["id"], "")
        return batch

    def classify(row):
        reason = wording_error(row, row["message"])
        if not reason:
            user = build_user(row["message"], row["snapshot"])
            response = call(api, "teacher", SYSTEM, user, OUTPUT_SCHEMA)
            try:
                teacher = read_output(response)
            except ModelError:
                row["rejected"] = "invalid teacher response"
                return row
            row["teacherLabel"] = teacher
            gold = row["label"]
            if gold["kind"] != teacher["kind"]:
                reason = "teacher kind mismatch"
            elif gold["kind"] in NEEDS_ID and gold["milestoneId"] != teacher["milestoneId"]:
                reason = "teacher milestone ID mismatch"
        row["rejected"] = reason
        return row

    with client() as api, ThreadPoolExecutor(max_workers=10) as pool:
        for i, _ in enumerate(pool.map(write, batches), 1):
            if i % 25 == 0:
                print(f"Writer batches {i}/{len(batches)}", flush=True)
        for i, _ in enumerate(pool.map(classify, rows), 1):
            if i % 100 == 0:
                print(f"Checked {i}/{len(rows)} candidates", flush=True)
    dump(WORK / f"wave-{wave}.json", rows)
    print(Counter(r["rejected"] or "teacher accepted" for r in rows))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--wave", type=int, default=0)
    main(parser.parse_args().wave)
