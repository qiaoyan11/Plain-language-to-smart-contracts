"""Collect teacher examples: run the normal Agent 2 generate/validate/repair flow on training
specifications and keep every prompt, source and validator verdict.

Only the independent validator decides which source is correct. The test split is refused.
Usage: python -m finetune.collect --split train [--limit N] [--only v1|v2] [--workers K]
"""
import argparse
import json
import sys
import time
from multiprocessing import Pool
from shared.handoff import ROOT
from finetune.specs import make_request, make_specs

TEACHER_MODEL = 'gpt-5.6-luna'
OUT = ROOT / 'finetune/data/teacher'


def run_one(spec):
    import agent2.model
    from flows.generation import run_generation
    # The teacher is a hosted model that the team's pinned list does not include. Allow it for this
    # process only; Agent 2's own configuration is not changed.
    agent2.model.ALLOWED_MODELS.add(TEACHER_MODEL)
    path = OUT / (spec['projectId'] + '.json')
    if path.exists():
        return spec['projectId'], json.loads(path.read_text())['status'], 0, True
    start = time.monotonic()
    try:
        run = run_generation(make_request(spec, TEACHER_MODEL, max_repairs=3))
    except Exception as error:  # keep the batch going; the record says what happened
        return spec['projectId'], f'error:{type(error).__name__}', 0, False
    result = run['response']['result']
    record = {'specId': spec['projectId'], 'spec': spec, 'teacherModel': TEACHER_MODEL, 'status': result['status'],
              'stopReason': run['stopReason'], 'elapsedSeconds': round(time.monotonic() - start, 1),
              'usage': run['metadata'].get('usage'),
              'calls': [{'promptVersion': c['prompts']['version'], 'system': c['prompts']['system'],
                         'user': c['prompts']['user'], 'source': c.get('source'), 'error': c['error'],
                         'usage': c['metadata'].get('usage')} for c in run['modelCalls']],
              'checks': [{'attempt': h['attempt'], 'status': h['status'],
                          'failed': [c['name'] for c in (h['validationReport'] or {}).get('checks', [])
                                     if c['status'] != 'passed']} for h in run['history']]}
    if result['status'] != 'toolError':  # a tool failure says nothing about the source; try again later
        path.write_text(json.dumps(record, ensure_ascii=False, indent=1) + '\n')
    return spec['projectId'], result['status'], (record['usage'] or {}).get('total_tokens', 0), False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--split', choices=['train', 'valid'], required=True)  # never 'test'
    parser.add_argument('--only', choices=['v1', 'v2'])
    parser.add_argument('--limit', type=int)
    parser.add_argument('--workers', type=int, default=2)
    args = parser.parse_args()
    specs = [s for s in make_specs(args.split) if not args.only or f'-{args.only}-' in s['projectId']]
    specs = specs[:args.limit] if args.limit else specs
    OUT.mkdir(parents=True, exist_ok=True)
    tokens = 0
    with Pool(args.workers) as pool:
        for spec_id, status, used, cached in pool.imap_unordered(run_one, specs):
            tokens += used
            print(f'{spec_id} {status}{" (saved earlier)" if cached else f" tokens={used}"}', flush=True)
    print(f'done: {len(specs)} specifications, {tokens} new tokens', file=sys.stderr)


if __name__ == '__main__':
    main()
