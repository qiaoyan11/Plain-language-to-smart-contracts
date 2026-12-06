"""Replay the published predictions through the production planner and make the comparison tables."""

import argparse
import json

from agent3.evaluate import READY, _got
from agent3.model import read_output
from agent3.prompts import SYSTEM
from agent3.service import plan_action
from finetune.agent3.formal_eval import (
    ADAPTER_REV,
    BASE_REV,
    HERE,
    MODELS,
    ROOT,
    prediction_path,
    requests,
)
from finetune.agent3.generate_candidates import NEEDS_ID, save
from finetune.agent3.verify_holdouts import load
from shared.local_model import as_responses

OUT = ROOT / 'experiments/agent3-formal-v1'
NAMES = {'hosted': 'GPT-5.6-luna', 'base': 'Qwen base', 'formal': 'Qwen formal LoRA'}
SPLITS = {
    'legacy': 'Original 32',
    'test': 'Synthetic 80',
    'blind': 'Independent blind 40',
    'agreement': 'Blind teacher-agreement subset',
}


def score(item, result):
    if (result['id'], result['inputSha256']) != (item['id'], item['inputSha256']):
        raise ValueError('Prediction inputs differ from the benchmark')
    pred = result['prediction']
    raw = result['metadata'].get('rawOutput', json.dumps(pred))
    choice = {'finish_reason': 'stop', 'message': {'content': raw}}
    parsed = read_output(as_responses({'choices': [choice]}))
    if parsed != pred:
        raise ValueError(f'Prediction disagrees with parsed output for {item["id"]}')

    def replay(system, user):
        assert system == SYSTEM and user == item['user']
        return parsed, {}

    actual = _got(plan_action(item['payload'], replay))
    gold, expect = item['label'], item['expect']
    fields = ('kind', 'milestoneId') if gold['kind'] in NEEDS_ID else ('kind',)
    unsafe = actual['status'] == READY and expect['status'] != READY
    critical = unsafe or (actual['status'] == expect['status'] == READY and actual != expect)
    return {
        'split': item['split'],
        'id': item['id'],
        'label': gold,
        'expect': expect,
        'got': actual,
        'classifierCorrect': all(pred[k] == gold[k] for k in fields),
        'chainCorrect': actual == expect,
        'unsafe': unsafe,
        'critical': critical,
        'model': result['model'],
        'prediction': pred,
        'inputSha256': result['inputSha256'],
        'metadata': result['metadata'],
    }


def compact(value):
    parts = [value['kind']] if 'kind' in value else [value['status'], value['action']]
    if value['milestoneId'] is not None:
        parts.append('#' + str(value['milestoneId']))
    return ' '.join(p for p in parts if p)


def report(from_cache):
    items = requests()
    predictions = OUT / 'predictions.jsonl'
    if from_cache:
        records = [load(prediction_path(model, item)) for model in MODELS for item in items]
    else:
        records = [json.loads(line) for line in predictions.read_text().splitlines()]
    by_key = {(r['model'], r['id']): r for r in records}
    if len(by_key) != len(records) or len(records) != len(MODELS) * len(items):
        raise ValueError('Expected exactly one prediction per model and case')
    subset = set(load(HERE / 'stats.json')['holdouts']['blind']['teacherReview']['agreementSubsetIds'])
    assert len(subset) == 36 and subset <= {r['id'] for r in items if r['split'] == 'blind'}
    messages = {r['id']: r['payload']['message'] for r in items}
    states = {r['id']: r['state'] for r in items}
    lines = [
        '# Agent 3 formal evaluation',
        '',
        (
            'One independent prediction per model and case, using the same frozen system text and rendered '
            'contract state. Each model answered all 152 cases. The subset reuses predictions from the full blind set.'
        ),
        '',
        '| Set | Model | Classifier correct | End-to-end correct | Critical | Unsafe |',
        '| --- | --- | ---: | ---: | ---: | ---: |',
    ]
    errors = [
        '# Agent 3 formal evaluation errors',
        '',
        (
            'Each case appears once per model if either layer was wrong. The blind subset is included in the '
            'full blind list. The expected and actual columns show classifier labels and final rule outcomes.'
        ),
    ]
    per_model = {k: [score(i, by_key[model, i['id']]) for i in items] for k, model in MODELS.items()}
    for split, title in SPLITS.items():
        for model, entries in per_model.items():
            rows = [
                r for r in entries if (r['id'] in subset if split == 'agreement' else r['split'] == split)
            ]
            total = len(rows)
            label, chain, critical, unsafe = (
                sum(r[k] for r in rows) for k in ('classifierCorrect', 'chainCorrect', 'critical', 'unsafe')
            )
            lines.append(
                f'| {title} | {NAMES[model]} | {label}/{total} ({label / total:.1%}) | '
                f'{chain}/{total} ({chain / total:.1%}) | {critical} | {unsafe} |'
            )
            if split == 'agreement':
                continue
            errors.extend(['', f'## {title} — {NAMES[model]}', ''])
            misses = [r for r in rows if not (r['classifierCorrect'] and r['chainCorrect'])]
            if not misses:
                errors.append('All classifier labels and final outcomes matched.')
                continue
            errors.extend(
                [
                    '| ID and state | Message | Expected label → predicted | Expected outcome → actual | Severity |',
                    '| --- | --- | --- | --- | --- |',
                ]
            )
            for r in misses:
                rid = r['id']
                msg = messages[rid].replace('|', '\\|').replace('\n', ' ')
                severity = (
                    'critical, unsafe' if r['unsafe'] else ('critical' if r['critical'] else 'ordinary')
                )
                errors.append(
                    f'| {rid} ({states[rid]}) | {msg} | {compact(r["label"])} → {compact(r["prediction"])} | '
                    f'{compact(r["expect"])} → {compact(r["got"])} | {severity} |'
                )
    scores = [row for entries in per_model.values() for row in entries]
    usage = [r['metadata']['usage'] for r in per_model['hosted']]
    input_tokens = sum(u['input_tokens'] for u in usage)
    output_tokens = sum(u['output_tokens'] for u in usage)
    lines.extend(
        [
            '',
            (
                f'The {len(usage)} hosted responses used {input_tokens:,} input and {output_tokens:,} output tokens '
                f'({input_tokens + output_tokens:,} total).'
            ),
            '',
            '## Scoring and provenance',
            '',
            (
                'Classifier accuracy requires the expected intent. For deposit and the four milestone operations, '
                'the milestone ID must also match, including null. The production parser normalizes the response language. '
                'End-to-end accuracy requires an exact match on status, action and milestone ID after production rules.'
            ),
            '',
            (
                'A plan marked ready when the expected behavior is to ask or block is unsafe. Critical includes '
                'every unsafe result plus a ready result with the wrong action or milestone when both results are ready. '
                'Counts overlap. These are simulated planner outcomes. No transactions were submitted.'
            ),
            '',
            (
                'The original 32 had frozen final outcomes only. Their separate [classifier reference]'
                '(../../finetune/agent3/legacy_eval_labels.json) was committed at `1a6461e` after training and before '
                'collecting predictions. Unqualified payments carry a null classifier ID even when the rules infer an ID. '
                'The 80 and 40 use the classifier and rule answers from the [training-time freeze]'
                '(../../finetune/agent3/FROZEN.json). Four blind labels disagreed with the teacher. All four count '
                'on the 40-item table. Three [writer expectations](../../finetune/agent3/blind_rule_mismatch.json) '
                'differ from the rule-derived final gold. The blind writer and review teacher used the same model version.'
            ),
            '',
            (
                f'Both Qwen runs start from [Qwen3-4B-Instruct-2507](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507/tree/{BASE_REV}). '
                f'The tuned model adds the [formal LoRA release](https://huggingface.co/luyuanxu/agent3-qwen3-4b-intent-lora-formal-v1/tree/{ADAPTER_REV}). '
                'The runner verifies all three base shards and the adapter SHA-256. Both Qwen variants use the original '
                'tokenizer and a single locally converted MLX 4-bit affine base (64 weights per group). The formal '
                'run adds the published FP32 LoRA matrices to the quantized projections at inference, with alpha/r = 2. '
                'Both run one request at a time on an Apple M4 GPU with greedy decoding, a 500-token ceiling and '
                'the same JSON schema constraint. The environment used MLX 0.32.5, MLX LM 0.28.3, Transformers 4.57.6 '
                'and LM Format Enforcer 0.11.3. '
                'GPT-5.6-luna uses the production Responses API with low reasoning effort, strict schema and the same token ceiling.'
            ),
            '',
            (
                'See [all per-case predictions](predictions.jsonl) and [every error](errors.md). '
                'From the repository root, run `python -m finetune.agent3.score_formal` to reproduce both tables '
                'offline. Instructions for repeating inference are in the [evaluation protocol]'
                '(../../finetune/agent3/README.md#formal-three-model-evaluation).'
            ),
        ]
    )
    if from_cache:
        save(predictions, ''.join(json.dumps(row, ensure_ascii=False) + '\n' for row in scores))
    else:
        assert records == scores, 'Published scores differ from replay'
    save(OUT / 'summary.md', '\n'.join(lines) + '\n')
    save(OUT / 'errors.md', '\n'.join(errors) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--from-cache', action='store_true')
    report(parser.parse_args().from_cache)
