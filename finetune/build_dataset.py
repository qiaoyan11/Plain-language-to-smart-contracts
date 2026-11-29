"""Turn teacher records into chat-format training files (train.jsonl, valid.jsonl).

A record is used only when the independent validator accepted its final source. Each model call
of that record gives one example: the exact prompt Agent 2 sent (first generation or repair) and,
as the answer, the validated final source in Agent 2's output format {"source": ...}.
Usage: python -m finetune.build_dataset
"""
import json
from shared.handoff import ROOT

TEACHER = ROOT / 'finetune/data/teacher'
OUT = ROOT / 'finetune/data'


def examples(record):
    if record['status'] != 'validated':
        return []
    final = next(c['source'] for c in reversed(record['calls']) if c['source'])
    answer = json.dumps({'source': final}, ensure_ascii=False)
    return [{'messages': [{'role': 'system', 'content': call['system']}, {'role': 'user', 'content': call['user']},
                          {'role': 'assistant', 'content': answer}]} for call in record['calls']]


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    stats = {}
    for split in ('train', 'valid'):
        rows, used, skipped, repairs = [], 0, 0, 0
        for path in sorted(TEACHER.glob(f'ft-{split}-*.json')):
            record = json.loads(path.read_text())
            new = examples(record)
            rows += new
            used += bool(new)
            skipped += not new
            repairs += max(len(new) - 1, 0)
        (OUT / f'{split}.jsonl').write_text(''.join(json.dumps(r, ensure_ascii=False) + '\n' for r in rows))
        stats[split] = {'specifications': used, 'notValidated': skipped, 'examples': len(rows), 'repairExamples': repairs}
    (OUT / 'stats.json').write_text(json.dumps(stats, indent=1) + '\n')
    print(json.dumps(stats, indent=1))


if __name__ == '__main__':
    main()
