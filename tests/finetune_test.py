"""Offline checks for the Agent 2 fine-tuning data tools. No model call."""
import json
import unittest
from finetune.build_dataset import examples
from finetune.evaluate import summarize
from finetune.serve import strip_fence
from finetune.specs import SPLITS, make_request, make_specs
from shared.handoff import validate, validate_request


def body(spec):
    return json.dumps({k: v for k, v in spec.items() if k != 'projectId'}, sort_keys=True)


class SpecsTest(unittest.TestCase):
    def test_every_specification_is_valid_and_reproducible(self):
        for split, (_, v1, v2) in SPLITS.items():
            specs = make_specs(split)
            self.assertEqual(len(specs), v1 + v2)
            self.assertEqual(specs, make_specs(split))
            for spec in specs:
                validate('ConfirmedSpec', spec)
                self.assertEqual(sum(int(m['amountWei']) for m in spec['milestones']), int(spec['totalAmountWei']))
                self.assertNotEqual(spec['clientWallet'], spec['developerWallet'])
                validate_request(make_request(spec, 'any-model', 3))

    def test_splits_do_not_share_a_specification(self):
        train, valid, test = ({body(s) for s in make_specs(n)} for n in ('train', 'valid', 'test'))
        self.assertFalse(train & test or train & valid or valid & test)
        ids = [s['projectId'] for n in SPLITS for s in make_specs(n)]
        self.assertEqual(len(ids), len(set(ids)))

    def test_review_fields_only_on_v2(self):
        for spec in make_specs('train'):
            self.assertEqual('reviewPeriodSeconds' in spec, '-v2-' in spec['projectId'])

    def test_collect_refuses_the_test_split(self):
        from finetune import collect
        import sys
        old = sys.argv
        sys.argv = ['collect', '--split', 'test']
        try:
            with self.assertRaises(SystemExit):
                collect.main()
        finally:
            sys.argv = old


class DatasetTest(unittest.TestCase):
    RECORD = {'status': 'validated', 'calls': [
        {'system': 'S', 'user': 'first', 'source': 'bad', 'error': None},
        {'system': 'S', 'user': 'repair', 'source': 'good', 'error': None}]}

    def test_each_prompt_gets_the_validated_final_source(self):
        rows = examples(self.RECORD)
        self.assertEqual([r['messages'][1]['content'] for r in rows], ['first', 'repair'])
        for row in rows:
            self.assertEqual(json.loads(row['messages'][2]['content']), {'source': 'good'})

    def test_unvalidated_record_gives_nothing(self):
        self.assertEqual(examples({**self.RECORD, 'status': 'failed'}), [])


class SummaryTest(unittest.TestCase):
    def test_rates(self):
        ok = {'status': 'validated', 'checks': {'compilation': 'passed', 'staticAnalysis': 'passed', 'clauseTests': 'passed'}}
        bad = {'status': 'failed', 'checks': {'compilation': 'passed', 'staticAnalysis': 'failed', 'clauseTests': 'failed'}}
        rows = [{'specId': 'ft-test-v1-001', 'status': 'validated', 'attempts': [ok], 'modelCalls': 1, 'seconds': 2},
                {'specId': 'ft-test-v1-002', 'status': 'validated', 'attempts': [bad, ok], 'modelCalls': 2, 'seconds': 4},
                {'specId': 'ft-test-v2-001', 'status': 'failed', 'attempts': [], 'modelCalls': 1, 'seconds': 1}]
        s = summarize(rows)
        self.assertEqual(s['v1']['firstAttemptValidated'], 0.5)
        self.assertEqual(s['v1']['finalValidated'], 1.0)
        self.assertEqual(s['v1']['firstAttempt_compilation'], 1.0)
        self.assertEqual(s['v2']['sourceReturned'], 0.0)
        self.assertEqual(s['all']['specifications'], 3)


class ServeTest(unittest.TestCase):
    def test_strip_fence_removes_only_a_fence_around_the_whole_reply(self):
        inner = '{"source": "contract A {}"}'
        self.assertEqual(strip_fence('```json\n' + inner + '\n```'), inner)
        self.assertEqual(strip_fence('  ```\n' + inner + '\n```\n'), inner)
        self.assertEqual(strip_fence(inner), inner)
        prose = 'Here it is:\n```json\n' + inner + '\n```'
        self.assertEqual(strip_fence(prose), prose)


if __name__ == '__main__':
    unittest.main()
