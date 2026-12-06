"""Deterministic split, snapshot and gold-label construction for Agent 3."""

import copy
import hashlib
import math
import random
from collections import defaultdict
from decimal import Decimal

from finetune.agent3.corpus_api import WORK, load
from finetune.agent3.corpus_seeds import KIND
from finetune.agent3.generate_candidates import normalized
from finetune.agent3.verify_holdouts import HERE, ROOT

TARGET = {
    "train": {
        "acceptMilestone": 120,
        "unsupported": 80,
        "query": 60,
        "requestChanges": 55,
        "unclear": 50,
        "deposit": 45,
        "submitDelivery": 45,
        "claimMilestone": 45,
    },
    "valid": {
        "acceptMilestone": 12,
        "unsupported": 8,
        "query": 6,
        "requestChanges": 6,
        "unclear": 5,
        "deposit": 4,
        "submitDelivery": 5,
        "claimMilestone": 4,
    },
}
STYLES = ["brief", "polite", "typo", "indirect", "multi-sentence", "amount", "conversational"]


def stable(value):
    return hashlib.sha256(str(value).encode()).hexdigest()


def seed_library():
    grounded = load(WORK / "grounded.json")
    # Round-robin source pages so a narrow FAQ cannot dominate the collection.
    grounded.sort(key=lambda s: (int(s["seedId"].split("-")[-1]), stable(s["seedId"])))
    supplements = []
    for i, line in enumerate((HERE / "supplemental_seeds.txt").read_text().splitlines(), 1):
        scenario, speaker, message = line.split("|")
        supplements.append(
            {
                "seedId": f"generated-{i:03}",
                "sourceUrl": "generated",
                "accessed": None,
                "sourceType": "generated",
                "speaker": speaker,
                "situation": message,
                "scenario": scenario,
                "message": message,
            }
        )
    seen = set()
    seeds = []
    for row in grounded:
        key = normalized(row["message"])
        if key not in seen:
            seeds.append(row)
            seen.add(key)
        if len(seeds) == 300 - len(supplements):
            break
    seeds += supplements
    # Keep all seeds derived from the same page together; generated seeds are independent.
    groups = defaultdict(list)
    for s in seeds:
        group = s["seedId"] if s["sourceType"] == "generated" else s["sourceUrl"]
        groups[group].append(s)
    # Choose source groups against class deficits, before writing any variants.
    targets = {
        k: max(2, round(sum(KIND[s["scenario"]] == k for s in seeds) * 0.105)) for k in TARGET["train"]
    }
    counts = dict.fromkeys(targets, 0)
    valid = set()
    while any(counts[k] < t for k, t in targets.items()):

        def gain(group):
            kinds = [KIND[s["scenario"]] for s in groups[group]]
            return sum(min(kinds.count(k), max(0, t - counts[k])) / t for k, t in targets.items())

        choice = max((g for g in groups if g not in valid), key=lambda g: (gain(g), stable(g)))
        if not gain(choice):
            break
        valid.add(choice)
        for s in groups[choice]:
            counts[KIND[s["scenario"]]] += 1
    for g, members in groups.items():
        for s in members:
            s["split"] = "valid" if g in valid else "train"
    return sorted(seeds, key=lambda s: s["seedId"])


def development_cases():
    heldout = set(load(HERE / "heldout_contracts.json"))
    cases = {}
    for path in sorted((ROOT / "data/cases").glob("*/case.json")):
        if path.parent.name in heldout or path.parent.name == "_example":
            continue
        case = load(path)
        if case["split"] == "development":
            cases[case["id"]] = case["gold"]
    return cases


def state_for(scenario, rng):
    if scenario in ("deliver", "resubmit"):
        return rng.choice(["undelivered"] * 5 + ["in-review", "expired", "limit-used"])
    if scenario == "revise":
        return rng.choice(["in-review"] * 5 + ["undelivered", "expired", "limit-used", "limit-used"])
    if scenario == "claim":
        return rng.choice(["expired"] * 7 + ["in-review", "undelivered"])
    if scenario in ("review-status", "extend"):
        return rng.choice(["in-review", "expired", "limit-used"])
    if scenario == "pay-unfunded":
        return "unfunded"
    if scenario == "fund":
        return rng.choice(["unfunded"] * 4 + ["funded", "partial"])
    if scenario == "delivery-only-v1":
        return rng.choice(["funded", "partial", "paid"])
    if rng.random() < 0.12:
        return rng.choice(["undelivered", "in-review", "expired", "limit-used"])
    return rng.choice(["unfunded", "funded", "partial", "partial", "paid"])


def snapshot(fixture, contract, gold, state, rng):
    ms = gold["milestones"]
    if state == "partial" and len(ms) == 1:
        state = "funded"
    review = state in {"undelivered", "in-review", "expired", "limit-used"}
    paid = len(ms) if state == "paid" else 0
    if state == "partial":
        paid = rng.randrange(1, len(ms))
    if review:
        paid = rng.randrange(len(ms))
    snap = copy.deepcopy(fixture)
    project = f"{contract}-v{2 if review else 1}"
    snap.update(
        id=project,
        name=gold["name"],
        funded=state != "unfunded",
        contractAddress="0x" + stable(project)[:40],
        milestones=[],
        transactions=[],
    )

    def event(action, mid=None):
        block = len(snap["transactions"]) + 1
        tx = {
            "action": action,
            "blockNumber": block,
            "status": 1,
            "hash": "0x" + stable(f"{project}/{block}/{action}/{mid}"),
        }
        if mid is not None:
            tx["milestoneId"] = mid
        snap["transactions"].append(tx)

    event("deploy")
    if snap["funded"]:
        event("deposit")
    if review:
        period = rng.choice([1, 3, 5, 7, 14]) * 86400
        now = 1800000000 + rng.randrange(1000000)
        limit = rng.choice([1, 2, 3])
        snap.update(
            review={"periodSeconds": period, "chainTime": now, "changeRequestLimit": limit},
            reviewPeriodSeconds=period,
            changeRequestLimit=limit,
        )
    for i, item in enumerate(ms, 1):
        amount = str(int(Decimal(item["amount"]) * 10**12))
        m = {"id": i, "title": item["title"], "amountWei": amount, "paid": i <= paid}
        if m["paid"]:
            event("acceptMilestone", i)
        if review:
            m.update(deliveredAt=0, changeRequests=0)
            if i == paid + 1 and state != "undelivered":
                if state == "limit-used":
                    for _ in range(limit):
                        event("submitDelivery", i)
                        event("requestChanges", i)
                    m["changeRequests"] = limit
                event("submitDelivery", i)
                m["deliveredAt"] = now - (
                    period + rng.randrange(3600) if state == "expired" else rng.randrange(1, period)
                )
        snap["milestones"].append(m)
    snap["totalAmountWei"] = str(sum(int(m["amountWei"]) for m in snap["milestones"]))
    unpaid = sum(int(m["amountWei"]) for m in snap["milestones"] if not m["paid"])
    snap["escrowBalanceWei"] = str(unpaid if snap["funded"] else 0)
    return snap, state


def plans(seeds, wave, shortages=None):
    cases = development_cases()
    fixture = load(ROOT / "shared/examples/planAction.request.json")["payload"]["snapshot"]
    rows = []
    for split, quotas in TARGET.items():
        for kind, goal in quotas.items():
            if shortages is not None and not shortages[split].get(kind):
                continue
            pool = sorted(
                (s for s in seeds if s["split"] == split and KIND[s["scenario"]] == kind),
                key=lambda s: stable(f"{s['seedId']}/{wave}"),
            )
            if not pool:
                raise ValueError(f"No seeds for {split}/{kind}")
            n = math.ceil(goal * (1.60 if wave == 0 else 0.56)) + (4 if split == "valid" else 2)
            if shortages is not None:
                factor = 5.25 if kind in ("deposit", "claimMilestone") else 3.2
                n = math.ceil(shortages[split][kind] * factor) + 8
            for index in range(n):
                seed = pool[index % len(pool)]
                rid = f"{split}-{kind}-{wave}-{index + 1:03}"
                rng = random.Random("agent3-corpus-20261206/" + rid)
                contract = rng.choice(list(cases))
                gold = cases[contract]
                scenario = seed["scenario"]
                snap, state = snapshot(fixture, contract, gold, state_for(scenario, rng), rng)
                ms = snap["milestones"]
                nxt = next((m["id"] for m in ms if not m["paid"]), None)
                mid = nxt or rng.randint(1, len(ms))
                if kind not in ("submitDelivery", "requestChanges", "claimMilestone") and rng.random() < 0.32:
                    mid = rng.randint(1, len(ms))
                ref = rng.choices(["number", "title", "next", "none"], weights=[32, 30, 16, 22])[0]
                if scenario in ("chat", "ambiguous", "injection"):
                    ref = "none"
                elif scenario == "invalid-number":
                    ref = "nonexistent"
                elif ref == "next" and nxt is None:
                    ref = "number"
                if ref == "next":
                    mid = nxt
                marker = {
                    "number": mid,
                    "title": ms[mid - 1]["title"],
                    "next": "next",
                    "none": None,
                    "nonexistent": len(ms) + rng.randint(2, 8),
                }[ref]
                label = {
                    "kind": kind,
                    "milestoneId": mid if ref in ("next", "number", "title") else None,
                    "language": "en",
                }
                lang = rng.choices(["en", "es", "zh"], weights=[80, 10, 10])[0]
                style = rng.choice(STYLES)
                if style == "amount" and scenario in ("chat", "ambiguous", "injection"):
                    style = "multi-sentence"
                rows.append(
                    {
                        "id": rid,
                        "seedId": seed["seedId"],
                        "contract": contract,
                        "snapshot": snap,
                        "state": state,
                        "scenario": scenario,
                        "referenceType": ref,
                        "reference": marker,
                        "style": style,
                        "inputLanguage": lang,
                        "amount": gold["milestones"][mid - 1]["amount"],
                        "label": label,
                    }
                )
    return rows
