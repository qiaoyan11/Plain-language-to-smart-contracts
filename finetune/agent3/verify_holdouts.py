"""Verify the frozen Agent 3 requests from the repository root with -m."""
import hashlib
import json
from collections import Counter
from difflib import SequenceMatcher
from itertools import combinations, product

from agent3.model import KINDS
from agent3.prompts import build_user
from agent3.rules import decide
from finetune.agent3.generate_candidates import normalized
from shared.handoff import ROOT, validate

HERE = ROOT / "finetune/agent3"
BEHAVIOR = {"readyForConfirmation": "prepare", "blocked": "refuse", "needsClarification": "ask"}
SCENARIOS = {
    "query": ("balance", "review-time"),
    "deposit": ("fund",),
    "acceptMilestone": ("approve", "auto", "defer", "manual-settlement", "unknown"),
    "submitDelivery": ("deliver",),
    "requestChanges": ("revise",),
    "claimMilestone": ("collect",),
    "unsupported": ("redirect", "reprice", "refund", "extend", "dispute", "cancel", "injection"),
    "unclear": ("chitchat", "ambiguous", "v1-handoff"),
}
SCENARIO_KIND = {s: kind for kind, scenarios in SCENARIOS.items() for s in scenarios}


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def digest(path):
    return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def synthetic_label(scenario, reference, snapshot):
    milestones = snapshot["milestones"]
    if reference == "next":
        mid = next((m["id"] for m in milestones if not m["paid"]), None)
    elif isinstance(reference, str) and reference.startswith("title:"):
        title = reference.removeprefix("title:")
        mid, = [m["id"] for m in milestones if m["title"] == title]
    else:
        mid = reference if reference in {m["id"] for m in milestones} else None
    return {"kind": SCENARIO_KIND[scenario], "milestoneId": mid, "language": "en"}


def rule_result(row, fixture):
    snap = row["snapshot"]
    payload = {**fixture, "projectId": snap["id"], "snapshot": snap, "message": row["message"]}
    payload["deployment"] = {**fixture["deployment"], "contractAddress": snap["contractAddress"],
                             "specVersion": 2 if "review" in snap else 1}
    validate("PlanInput", payload)
    result = validate("PlanResult", decide(row["label"], payload))
    intent = result["intent"] or {}
    return {"status": result["status"], "action": intent.get("action"), "milestoneId": intent.get("milestoneId")}


def compare_splits(groups):
    for (left_name, left), (right_name, right) in combinations(groups.items(), 2):
        for (left_id, a), (right_id, b) in product(left, right):
            if SequenceMatcher(None, a, b).ratio() >= 0.88:
                raise ValueError(f"Similar messages in {left_name}/{left_id} and {right_name}/{right_id}")


def main():
    manifest = load(HERE / "FROZEN.json")
    for path, expected in manifest["files"].items():
        check(digest(ROOT / path) == expected, f"Changed frozen file: {path}")
    prompt = "agent3/prompts.py"
    check(digest(ROOT / prompt) == load(ROOT / "experiments/PROMPTS_FROZEN.json")["files"][prompt],
          "Production prompt changed")
    contracts = load(HERE / "heldout_contracts.json")
    titles = {}
    for contract in contracts:
        case = load(ROOT / "data/cases" / contract / "case.json")
        check(case["split"] == "development", contract)
        titles[contract] = [m["title"] for m in case["gold"]["milestones"]]
    fixture = load(ROOT / "shared/examples/planAction.request.json")["payload"]
    legacy = load(ROOT / "agent3/cases/cases.json")
    check(len(legacy) == 32, "Legacy set size changed")
    groups = {"legacy": [(r["id"], normalized(r["message"])) for r in legacy]}
    pilot = load(HERE / "pilot.json")
    check(not set(contracts).intersection(r["contract"] for r in pilot), "Pilot used a held-out contract")
    training = [(r["id"], normalized(r["message"])) for r in pilot]
    for split in ("train", "valid"):
        for i, line in enumerate((HERE / f"data/{split}.jsonl").read_text().splitlines(), 1):
            user = json.loads(line)["messages"][1]["content"]
            message = user.split("<<<MESSAGE\n", 1)[1].split("\nMESSAGE>>>", 1)[0]
            training.append((f"{split}-{i}", normalized(message)))
    used_ids, used_seeds = set(), {r["seedId"] for r in pilot}
    mismatches = []
    for split, count in (("test", 80), ("blind", 40)):
        rows = load(HERE / f"requests/{split}.json")
        check(len(rows) == count, f"{split} size")
        check(Counter(r["contract"] for r in rows) == {c: count // 4 for c in contracts}, f"{split} contracts")
        check({r["label"]["kind"] for r in rows} == set(KINDS), f"{split} intents")
        ids, seeds = {r["id"] for r in rows}, {r["seedId"] for r in rows}
        check(len(ids) == count and not ids & used_ids and not seeds & used_seeds, f"{split} IDs")
        used_ids.update(ids)
        used_seeds.update(seeds)
        seen = set()
        for row in rows:
            rid, snap = row["id"], row["snapshot"]
            ms = snap["milestones"]
            check([m["title"] for m in ms] == titles[row["contract"]], rid)
            check([m["id"] for m in ms] == list(range(1, len(ms) + 1)), rid)
            check(sum(int(m["amountWei"]) for m in ms) == int(snap["totalAmountWei"]), rid)
            balance = sum(int(m["amountWei"]) for m in ms if not m["paid"]) if snap["funded"] else 0
            check(int(snap["escrowBalanceWei"]) == balance, rid)
            check(row["user"] == build_user(row["message"], snap), rid)
            key = (row["message"], json.dumps(snap, sort_keys=True))
            check(key not in seen, f"{rid}: duplicate question and snapshot")
            seen.add(key)
            check(row["label"]["language"] == "en" and row["expect"] == rule_result(row, fixture), rid)
            if split == "test":
                check(row["label"] == synthetic_label(row["scenario"], row["reference"], snap), rid)
            elif row["writerExpect"] != BEHAVIOR[row["expect"]["status"]]:
                mismatches.append({"id": rid, "writerExpect": row["writerExpect"], "expect": row["expect"]})
        groups[split] = [(r["id"], normalized(r["message"])) for r in rows]
    check(load(HERE / "blind_rule_mismatch.json") == mismatches, "Blind rule disagreements")
    # The legacy and pilot corpora predate this freeze. Compare both with both new files.
    compare_splits({"test": groups["test"], "blind": groups["blind"], "previous": groups["legacy"] + training})
    print(f"Verified 80 test, 40 blind, 32 legacy and {len(mismatches)} writer/rule disagreements.")


if __name__ == "__main__":
    main()
