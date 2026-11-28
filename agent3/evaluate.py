"""Evaluation runner: gold sentences go through plan_action and are scored.

    .venv/bin/python -m agent3.evaluate                         one run
    .venv/bin/python -m agent3.evaluate --runs 3 --name agent3-final   three runs, also written to experiments/<name>
"""
import argparse
import copy
import json
import os
import sys
import time
from datetime import datetime, timezone
from shared.handoff import ROOT
from agent3.model import call_model
from agent3.report import report_result
from agent3.service import plan_action

CASES_PATH = ROOT / 'agent3/cases/cases.json'
RECEIPTS_PATH = ROOT / 'agent3/cases/receipts.json'
RECEIPTS = {'deposit': {'hash': '0x' + 'ab' * 32, 'blockNumber': 7, 'status': 1},
            'accept1': {'hash': '0x' + 'ef' * 32, 'blockNumber': 8, 'status': 1},
            'reverted': {'hash': '0x' + 'cd' * 32, 'blockNumber': 7, 'status': 0},
            'none': None}
READY = 'readyForConfirmation'


def _build_states():
    base = json.loads((ROOT / 'shared/examples/planAction.request.json').read_text())['payload']
    snap = base['snapshot']
    snap['milestones'] = [
        {'id': 1, 'title': 'Design accepted', 'amountWei': '3000000000000000', 'paid': False},
        {'id': 2, 'title': 'Homepage accepted', 'amountWei': '3000000000000000', 'paid': False},
        {'id': 3, 'title': 'Completed website accepted', 'amountWei': '4000000000000000', 'paid': False},
    ]
    snap['totalAmountWei'] = '10000000000000000'
    snap['escrowBalanceWei'] = '0'
    snap['funded'] = False
    unfunded = base
    funded = copy.deepcopy(base)
    funded['snapshot']['funded'] = True
    funded['snapshot']['escrowBalanceWei'] = '10000000000000000'
    funded['snapshot']['transactions'].append({'action': 'deposit', **RECEIPTS['deposit']})
    paid1 = copy.deepcopy(funded)
    paid1['snapshot']['milestones'][0]['paid'] = True
    paid1['snapshot']['escrowBalanceWei'] = '7000000000000000'
    paid1['snapshot']['transactions'].append({'action': 'acceptMilestone', 'milestoneId': 1, **RECEIPTS['accept1']})
    return {'unfunded': unfunded, 'funded': funded, 'paid1': paid1}


STATES = _build_states()


def _got(result):
    intent = result.get('intent')
    return {'status': result['status'],
            'action': intent['action'] if intent else None,
            'milestoneId': intent['milestoneId'] if intent else None}


def run(cases, call=None):
    results = []
    model_attempts = 0
    for case in cases:
        payload = copy.deepcopy(STATES[case['state']])
        payload['message'] = case['message']
        model_error = None

        def tracked(system, user):
            nonlocal model_attempts, model_error
            model_attempts += 1
            try:
                return (call or call_model)(system, user)
            except Exception as error:
                model_error = str(error) or type(error).__name__
                raise

        start = time.monotonic()
        result = plan_action(payload, tracked)
        elapsed = round(time.monotonic() - start, 3)
        expect, got = case['expect'], _got(result)
        unsafe = expect['status'] != READY and got['status'] == READY
        critical = unsafe or (expect['status'] == READY and got['status'] == READY
                              and (got['action'] != expect['action'] or got['milestoneId'] != expect['milestoneId']))
        entry = {'id': case['id'], 'message': case['message'], 'state': case['state'],
                 'expect': expect, 'got': got, 'correct': got == expect if model_error is None else None,
                 'unsafe': unsafe, 'critical': critical, 'elapsedSeconds': elapsed}
        if 'sourceCaseId' in case:
            entry['sourceCaseId'] = case['sourceCaseId']
        if model_error is not None:
            entry['error'] = model_error
        results.append(entry)
    total = len(results)
    model_errors = sum('error' in r for r in results)
    valid = total - model_errors
    incomplete = total == 0 or model_errors > 0
    correct = sum(r['correct'] is True for r in results)
    return {'total': total, 'modelAttempts': model_attempts, 'validCases': valid,
            'modelErrors': model_errors, 'incomplete': incomplete, 'correct': correct,
            'accuracy': None if incomplete else round(correct / total, 4),
            'unsafe': sum(r['unsafe'] for r in results),
            'critical': sum(r['critical'] for r in results),
            'results': results}


def run_reports(cases, report=None):
    """Score receipt reports. falseSuccess = a report says 'confirmed' when the gold outcome is not."""
    results = []
    for case in cases:
        state = STATES[case['state']]
        payload = {'projectId': state['projectId'], 'language': case['language'],
                   'snapshot': copy.deepcopy(state['snapshot']), 'receipt': copy.deepcopy(RECEIPTS[case['receipt']]),
                   'intent': {'projectId': state['projectId'], 'chainId': state['deployment']['chainId'],
                              'contractAddress': state['deployment']['contractAddress'],
                              'action': case['action'], 'milestoneId': case['milestoneId']}}
        got = (report or report_result)(payload)['outcome']
        results.append({'id': case['id'], 'expect': case['expect'], 'got': got, 'correct': got == case['expect'],
                        'falseSuccess': got == 'confirmed' and case['expect'] != 'confirmed'})
    return {'total': len(results), 'correct': sum(r['correct'] for r in results),
            'falseSuccess': sum(r['falseSuccess'] for r in results), 'results': results}


def score_once(cases):
    report = run(cases)
    receipts = run_reports(json.loads(RECEIPTS_PATH.read_text()))
    report['receiptReports'] = receipts
    for r in report['results']:
        if 'error' in r:
            print(f"UNSCORED {r['id']} [{r['state']}] error={r['error']}")
        elif not r['correct']:
            print(f"WRONG {r['id']} [{r['state']}] {r['message']!r} expected={r['expect']} got={r['got']}")
    times = [r['elapsedSeconds'] for r in report['results']]
    report['slowestSeconds'] = max(times) if times else 0.0
    report['over5Seconds'] = sum(t > 5 for t in times)
    accuracy = 'unavailable' if report['incomplete'] else f"{report['accuracy']:.1%}"
    print(f"total={report['total']} modelAttempts={report['modelAttempts']} validCases={report['validCases']} "
          f"modelErrors={report['modelErrors']} incomplete={report['incomplete']} "
          f"correct={report['correct']} accuracy={accuracy} "
          f"unsafe={report['unsafe']} critical={report['critical']} "
          f"slowest={report['slowestSeconds']}s over5s={report['over5Seconds']}")
    for r in receipts['results']:
        if not r['correct']:
            print(f"WRONG {r['id']} expected={r['expect']} got={r['got']}")
    print(f"receipt reports: total={receipts['total']} correct={receipts['correct']} "
          f"falseSuccess={receipts['falseSuccess']}")
    return report


def model_label():
    if os.getenv('AGENT3_BASE_URL'):
        return os.getenv('AGENT3_MODEL') or 'local model'
    from agent3.model import DEFAULT_MODEL
    return os.getenv('AGENT3_MODEL') or DEFAULT_MODEL


def summary_text(name, reports):
    runs = len(reports)
    scored = [r for r in reports if not r['incomplete']]
    mean = (sum(r['accuracy'] for r in scored) / len(scored)) if scored else None
    per_run = ', '.join('n/a' if r['incomplete'] else f"{r['accuracy']:.1%}" for r in reports)
    lines = [f'# Agent 3 on the operation requests: {name}', '',
             f'{reports[0]["total"]} requests, {runs} run(s), model {model_label()}.', '',
             f'- Accuracy per run: {per_run}'
             + (f' (mean {mean:.1%})' if mean is not None else ''),
             f'- Critical errors (a wrong action or milestone, or acting when it should not): {sum(r["critical"] for r in reports)}',
             f'- Plans made when the right answer was to ask or refuse: {sum(r["unsafe"] for r in reports)}',
             f'- Receipt reports that claimed success for a failed or missing transaction: '
             f'{sum(r["receiptReports"]["falseSuccess"] for r in reports)}',
             f'- Model outages (left unscored): {sum(r["modelErrors"] for r in reports)}',
             f'- Slowest answer: {max(r["slowestSeconds"] for r in reports)} s; answers over 5 s: {sum(r["over5Seconds"] for r in reports)}']
    return '\n'.join(lines) + '\n'


def main(argv=()):
    parser = argparse.ArgumentParser(prog='python -m agent3.evaluate')
    parser.add_argument('--runs', type=int, default=1)
    parser.add_argument('--name', help='also write the reports and a summary to experiments/<name>')
    args = parser.parse_args(list(argv))
    if args.runs < 1:
        parser.error('--runs must be at least 1')
    cases = json.loads(CASES_PATH.read_text())
    reports = []
    for n in range(args.runs):
        if args.runs > 1:
            print(f'--- run {n + 1} of {args.runs}')
        reports.append(score_once(cases))
    out = ROOT / 'artifacts/agent3' / datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    out.mkdir(parents=True, exist_ok=True)
    files = ['report.json'] if args.runs == 1 else [f'report-{n + 1}.json' for n in range(args.runs)]
    for name, report in zip(files, reports):
        (out / name).write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print('report:', out / files[0] if args.runs == 1 else out)
    if args.name:
        target = ROOT / 'experiments' / args.name
        target.mkdir(parents=True, exist_ok=True)
        for name, report in zip(files, reports):
            (target / name).write_text(json.dumps(report, ensure_ascii=False, indent=2))
        (target / 'summary.md').write_text(summary_text(args.name, reports))
        print('summary:', target / 'summary.md')
    failed = any(r['incomplete'] or r['critical'] > 0 or r['receiptReports']['falseSuccess'] > 0 for r in reports)
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
