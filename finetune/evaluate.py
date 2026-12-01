"""Evaluate one Agent 2 model on the held-out test specifications with the independent validator.

The model is whatever Agent 2 is configured to call: a local server (AGENT2_BASE_URL and
AGENT2_MODEL), or with --hosted MODEL a hosted model. Each specification runs the normal
generate/validate/repair flow, so the numbers are the same checks the product uses.
Usage: python -m finetune.evaluate --label base-1.5b [--max-repairs 3] [--limit N] [--hosted gpt-5.6-luna]
"""
import argparse
import json
import os
import time
from shared.handoff import ROOT
from finetune.specs import make_request, make_specs

OUT = ROOT / 'artifacts/finetune/eval'
CHECKS = ('compilation', 'staticAnalysis', 'clauseTests')
SUMMARY_CODES = ('STATIC_SUMMARY', 'CLAUSE_SUMMARY')


def attempt_record(item):
    """Status of each check, the Slither finding counts and the failure codes of one validated source."""
    checks = (item['validationReport'] or {}).get('checks', [])
    slither = [f for c in checks if c['name'] == 'staticAnalysis' for f in c['findings'] if f['code'] not in SUMMARY_CODES]
    return {'status': item['status'], 'checks': {c['name']: c['status'] for c in checks},
            'slitherFindings': len(slither),
            'slitherBlocking': sum(f['severity'] in ('high', 'medium') for f in slither),
            'failureCodes': sorted({c['name'] + ':' + f['code'] for c in checks if c['status'] == 'failed'
                                    for f in c['findings'] if f['code'] not in SUMMARY_CODES})}


def evaluate_one(spec, model, max_repairs):
    from flows.generation import run_generation
    start = time.monotonic()
    feedback = 'C' if max_repairs else 'A'
    try:
        run = run_generation(make_request(spec, model, max_repairs, feedback))
    except Exception as error:
        return {'specId': spec['projectId'], 'status': f'error:{type(error).__name__}', 'attempts': []}
    attempts = [attempt_record(h) for h in run['history']]
    return {'specId': spec['projectId'], 'status': run['response']['result']['status'], 'stopReason': run['stopReason'],
            'modelErrors': [c['error'] for c in run['modelCalls'] if c['error']], 'modelCalls': len(run['modelCalls']),
            'attempts': attempts, 'usage': run['metadata'].get('usage'), 'seconds': round(time.monotonic() - start, 1)}


def summarize(rows):
    def rate(values):
        values = list(values)
        return round(sum(values) / len(values), 4) if values else None
    out = {}
    for name, group in (('all', rows), ('v1', [r for r in rows if '-v1-' in r['specId']]),
                        ('v2', [r for r in rows if '-v2-' in r['specId']])):
        first = [r['attempts'][0] if r['attempts'] else None for r in group]
        out[name] = {'specifications': len(group),
                     'sourceReturned': rate(f is not None for f in first),
                     'firstAttemptValidated': rate(bool(f) and f['status'] == 'validated' for f in first),
                     **{f'firstAttempt_{c}': rate(bool(f) and f['checks'].get(c) == 'passed' for f in first) for c in CHECKS},
                     'finalValidated': rate(r['status'] == 'validated' for r in group),
                     'slitherFindingsFirst': sum(f.get('slitherFindings', 0) for f in first if f),
                     'slitherFindingsFinal': sum(r['attempts'][-1].get('slitherFindings', 0) for r in group if r['attempts']),
                     'slitherBlockingFirst': sum(f.get('slitherBlocking', 0) for f in first if f),
                     'slitherBlockingFinal': sum(r['attempts'][-1].get('slitherBlocking', 0) for r in group if r['attempts']),
                     'toolErrors': sum(r['status'] == 'toolError' for r in group),
                     'meanModelCalls': rate(r.get('modelCalls', 0) for r in group) and round(
                         sum(r.get('modelCalls', 0) for r in group) / len(group), 2),
                     'meanSeconds': round(sum(r.get('seconds', 0) for r in group) / len(group), 1) if group else None}
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--label', required=True)
    parser.add_argument('--max-repairs', type=int, default=3)
    parser.add_argument('--limit', type=int)
    parser.add_argument('--only', choices=['v1', 'v2'])
    parser.add_argument('--hosted')
    args = parser.parse_args()
    if args.hosted:
        import agent2.model
        agent2.model.ALLOWED_MODELS.add(args.hosted)
        model = args.hosted
    else:
        model = os.environ['AGENT2_MODEL']
    specs = [s for s in make_specs('test') if not args.only or f'-{args.only}-' in s['projectId']]
    specs = specs[:args.limit] if args.limit else specs
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f'{args.label}.json'
    rows = json.loads(path.read_text())['results'] if path.exists() else []
    done = {r['specId'] for r in rows}
    for spec in specs:
        if spec['projectId'] in done:
            continue
        row = evaluate_one(spec, model, args.max_repairs)
        rows.append(row)
        print(row['specId'], row['status'], 'calls=' + str(row.get('modelCalls')), flush=True)
        path.write_text(json.dumps({'label': args.label, 'model': model, 'maxRepairs': args.max_repairs,
                                    'summary': summarize(rows), 'results': rows}, ensure_ascii=False, indent=1) + '\n')
    print(json.dumps(summarize(rows), indent=1))


if __name__ == '__main__':
    main()
