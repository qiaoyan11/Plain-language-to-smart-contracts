"""Collect one prediction per frozen request and model. Run from the repository root."""

import argparse
import hashlib
import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from dotenv import load_dotenv

from agent3.evaluate import CASES_PATH, STATES
from agent3.model import DEFAULT_MODEL, call_model
from agent3.prompts import SYSTEM, build_user
from finetune.agent3.generate_candidates import save
from finetune.agent3.verify_holdouts import HERE, ROOT, digest, load
from shared.handoff import validate

BASE = 'Qwen/Qwen3-4B-Instruct-2507'
BASE_REV = 'cdbee75f17c01a7cc42f958dc650907174af0554'
ADAPTER = 'luyuanxu/agent3-qwen3-4b-intent-lora-formal-v1'
ADAPTER_REV = '3fc63822835e82debd2401117d189f7f3ac8c125'
ADAPTER_SHA = '41e7e51291d2c3de28594edbe860bd55f6644827dc78dcef2d4ff67d2b4f3d50'
CACHE = ROOT / 'data/private/agent3-finetune/formal-eval-v1'
MODELS = {'hosted': DEFAULT_MODEL, 'base': BASE, 'formal': ADAPTER}


def requests():
    frozen = load(HERE / 'FROZEN.json')['files']
    prompt = 'agent3/prompts.py'
    for name, checksum in {
        **frozen,
        prompt: load(ROOT / 'experiments/PROMPTS_FROZEN.json')['files'][prompt],
    }.items():
        if digest(ROOT / name) != checksum:
            raise ValueError(f'Frozen file changed: {name}')
    label_path = HERE / 'legacy_eval_labels.json'
    if digest(label_path) != 'sha256:a6cb80e2447b2fa9eaa8405324242ddb13ad4c19c9b679cc9118dc3dd68421ea':
        raise ValueError('Legacy classifier reference changed after pre-registration')
    legacy = {r['id']: r for r in load(label_path)}
    fixture = load(ROOT / 'shared/examples/planAction.request.json')['payload']
    result = []
    for split, cases in [
        ('legacy', load(CASES_PATH)),
        ('test', load(HERE / 'requests/test.json')),
        ('blind', load(HERE / 'requests/blind.json')),
    ]:
        for row in cases:
            if split == 'legacy':
                payload = dict(STATES[row['state']], message=row['message'])
                label = {k: legacy[row['id']][k] for k in ('kind', 'milestoneId', 'language')}
            else:
                snap = row['snapshot']
                deployment = dict(
                    fixture['deployment'],
                    contractAddress=snap['contractAddress'],
                    specVersion=2 if 'review' in snap else 1,
                )
                payload = dict(
                    fixture,
                    projectId=snap['id'],
                    deployment=deployment,
                    snapshot=snap,
                    message=row['message'],
                )
                label = row['label']
            validate('PlanInput', payload)
            user = build_user(row['message'], payload['snapshot'])
            if 'user' in row and row['user'] != user:
                raise ValueError(row['id'])
            signature = hashlib.sha256(json.dumps([SYSTEM, user], ensure_ascii=False).encode()).hexdigest()
            result.append(
                {
                    'id': row['id'],
                    'split': split,
                    'state': row['state'],
                    'payload': payload,
                    'user': user,
                    'inputSha256': signature,
                    'label': label,
                    'expect': row['expect'],
                }
            )
    return result


def prediction_path(model, item):
    return CACHE / model / (item['id'] + '.json')


def record(model, item, prediction, metadata):
    value = {
        'id': item['id'],
        'model': MODELS[model],
        'inputSha256': item['inputSha256'],
        'prediction': prediction,
        'metadata': metadata,
    }
    save(prediction_path(model, item), json.dumps(value, ensure_ascii=False) + '\n')


def collect_hosted(items):
    load_dotenv(ROOT / '.env', override=False, interpolate=False)
    if os.environ.get('AGENT3_BASE_URL'):
        raise ValueError('The hosted baseline requires the production Responses endpoint.')

    def run(item):
        label, metadata = call_model(SYSTEM, item['user'], model=DEFAULT_MODEL)
        record('hosted', item, label, metadata)

    # Surface permanent credential/configuration errors before scheduling the rest.
    if items:
        run(items[0])
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(run, items[1:]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model', choices=MODELS)
    parser.add_argument('--base-dir', type=Path)
    parser.add_argument('--adapter-dir', type=Path)
    parser.add_argument('--mlx-dir', type=Path)
    args = parser.parse_args()
    items = []
    for item in requests():
        p = prediction_path(args.model, item)
        if not p.exists():
            items.append(item)
        else:
            cached = load(p)
            if cached['inputSha256'] != item['inputSha256'] or cached['model'] != MODELS[args.model]:
                raise ValueError(f'Stale cached prediction: {p}')
    if args.model == 'hosted':
        collect_hosted(items)
    elif items:
        from finetune.agent3.formal_qwen import collect_local

        collect_local(args.model, items, args.base_dir, args.adapter_dir, args.mlx_dir)
    print(f'{args.model}: {len(items)} new predictions', flush=True)


if __name__ == '__main__':
    main()
