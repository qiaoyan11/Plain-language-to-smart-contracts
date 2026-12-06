"""Build pilot records or collect the teacher's v1 calibration votes."""
import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path

import httpx
from dotenv import load_dotenv

from agent3.model import OUTPUT_SCHEMA, read_output
from agent3.prompts import SYSTEM, build_user
from agent3.rules import decide
from shared.handoff import ROOT

HERE = Path(__file__).resolve().parent
TEACHER = "gpt-6.1-sol"
CONTRACT = "edgar-unity-forge-inc-unit-ex102"
SOURCES = [
    "https://support.upwork.com/hc/en-us/articles/17974824831507--Review-and-pay-for-fixed-price-contracts-and-milestones",
    "https://support.upwork.com/hc/en-us/articles/360000990428-What-happens-to-the-money-I-deposit-for-future-milestone-payments?mobile_site=true",
    "https://support.upwork.com/hc/en-us/articles/40525949818387-Why-was-money-released-without-my-approval",
]
# These are newly written messages. A linked page supplies a situation, not the wording.
CASES = [
    ("query", 2, "review", "Is the beta installment still being held, or did it go out?", 2),
    ("deposit", None, "unfunded", "Reserve the project funds in escrow so we can get started.", 1),
    ("acceptMilestone", 2, "review", "The beta build is ready to ship. Release its installment.", 0),
    ("acceptMilestone", None, "review", "付款吧。", None),
    ("acceptMilestone", 2, "review", "Pay for the beta build next Friday.", None),
    ("submitDelivery", 2, "pending", "I've handed over the beta build for your review.", None),
    ("requestChanges", 2, "review", "El beta falla al arrancar. Corrígelo antes de que lo apruebe.", 0),
    ("claimMilestone", 2, "expired", "My beta delivery went unanswered through the whole review period. Release my installment.", None),
    ("unsupported", None, "review", "Please return the escrow money to me and close this job.", None),
    ("unclear", None, "review", "Thanks for walking me through the process.", None),
    ("unclear", None, "v1", "I have delivered the work to the client.", None),
]


def dump(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def payload_for(state):
    case = json.loads((ROOT / "data/cases" / CONTRACT / "case.json").read_text())
    assert case["split"] == "development"
    payload = json.loads((ROOT / "shared/examples/planAction.request.json").read_text())["payload"]
    snap = payload["snapshot"]
    snap["name"] = case["gold"]["name"]
    snap["funded"] = state != "unfunded"
    snap["milestones"] = []
    for i, item in enumerate(case["gold"]["milestones"], 1):
        paid = i == 1 and snap["funded"]
        m = dict(id=i, title=item["title"], paid=paid, amountWei=str(i * 10**15))
        snap["milestones"].append(m)
    snap["totalAmountWei"] = str(sum(int(m["amountWei"]) for m in snap["milestones"]))
    snap["escrowBalanceWei"] = str(sum(int(m["amountWei"]) for m in snap["milestones"] if not m["paid"]) if snap["funded"] else 0)
    if state in {"review", "expired", "pending"}:
        now = 1800000000
        snap["review"] = dict(periodSeconds=86400, chainTime=now, changeRequestLimit=2)
        for m in snap["milestones"]:
            m.update(changeRequests=0, deliveredAt=0)
        if state != "pending":
            snap["milestones"][1]["deliveredAt"] = now - (86400 if state == "expired" else 3600)
        payload["deployment"]["specVersion"] = 2
    return payload


def examples():
    rows = []
    for i, (kind, mid, state, message, source) in enumerate(CASES, 1):
        p = payload_for(state)
        p["message"] = message
        label = dict(kind=kind, milestoneId=mid, language="en")
        result = decide(label, p)
        intent = result["intent"] or {}
        rows.append(dict(id=f"pilot-{i:02}", seedId=f"pilot-seed-{i:02}", contract=CONTRACT,
                         sourceUrl="generated" if source is None else SOURCES[source],
                         accessed=None if source is None else "2026-12-05",
                         message=message, snapshot=p["snapshot"], label=label,
                         expect=dict(status=result["status"], action=intent.get("action"), milestoneId=intent.get("milestoneId")),
                         user=build_user(message, p["snapshot"])))
    return rows


def calibrate():
    load_dotenv(ROOT / ".env")
    if not os.getenv("OPENAI_API_KEY"):
        raise SystemExit("Set OPENAI_API_KEY for teacher calibration.")
    p = payload_for("v1")
    titles = [m["title"] for m in p["snapshot"]["milestones"]]
    phrases = ["I've delivered {}.", "I just handed over {}.", "Please mark {} delivered.",
               "{} is submitted for review.", "I sent the files for {}.",
               "My delivery for {} is ready for review.", "I uploaded {} for your review.",
               "The handoff for {} is complete.", "I have submitted {}.", "I just delivered {} to the client."]
    rows = []
    with httpx.Client(timeout=60, headers={"Authorization": "Bearer " + os.environ["OPENAI_API_KEY"]}) as api:
        for phrase in phrases:
            for title in titles:
                message = phrase.format(title)
                res = api.post("https://api.openai.com/v1/responses", json={
                    "model": TEACHER, "instructions": SYSTEM, "input": build_user(message, p["snapshot"]),
                    "store": False, "text": {"format": {"type":"json_schema","name":"agent3_intent",
                                                        "strict":True,"schema":OUTPUT_SCHEMA}}})
                res.raise_for_status()
                body = res.json()
                rows.append(dict(message=message, label=read_output(body), usage=body.get("usage")))
    counts = Counter(r["label"]["kind"] for r in rows)
    top, n = counts.most_common(1)[0]
    dump(HERE / "calibration.json", dict(model=TEACHER, votes=counts,
                                         majority=top if n > len(rows)/2 else None, rows=rows))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["preview", "calibrate"])
    args = parser.parse_args()
    path = "agent3/prompts.py"
    expected = json.loads((ROOT / "experiments/PROMPTS_FROZEN.json").read_text())["files"][path]
    if "sha256:" + hashlib.sha256((ROOT / path).read_bytes()).hexdigest() != expected:
        raise SystemExit("Frozen prompt hash mismatch.")
    if args.command == "preview":
        dump(HERE / "pilot.json", examples())
    else:
        calibrate()
