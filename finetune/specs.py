"""Synthetic confirmed specifications for Agent 2 fine-tuning, with fixed train/valid/test splits.

Every specification is made from a seeded random generator, so each split is reproducible and the
splits never share a specification. The test split is for evaluation only: it must not be sent to
the teacher model and must not appear in training data.
"""
import random

SPLITS = {'train': (4011, 40, 40), 'valid': (4012, 5, 5), 'test': (4013, 15, 15)}  # seed, v1 count, v2 count

PROJECTS = ['Company website', 'Mobile app redesign', 'Logo and brand kit', 'Data dashboard', 'Product video',
            'Technical translation', 'Market research report', 'Online store setup', 'API integration',
            'Annual report layout', 'Podcast editing', 'Security review', 'Course materials', 'Photo shoot',
            'SEO audit', 'Machine learning prototype', 'Legal document review', 'Interior design plan',
            '品牌设计项目', '小程序开发', '宣传片制作', '论文翻译']
STEPS = ['Kickoff accepted', 'First draft accepted', 'Design mockups accepted', 'Prototype accepted',
         'Beta version accepted', 'Revisions accepted', 'Final delivery accepted', 'Handover accepted',
         'Testing completed', 'Documentation accepted', 'Launch accepted', '初稿验收', '终稿验收', '上线验收']
REVIEW_DAYS = [1, 2, 3, 5, 7, 10, 14, 21, 30]
UNITS = [10 ** 12, 10 ** 13, 10 ** 14, 10 ** 15, 10 ** 16, 10 ** 17]


def _address(rng):
    return '0x' + ''.join(rng.choice('0123456789abcdef') for _ in range(40))


def _spec(rng, spec_id, review):
    count = rng.choice([1, 2, 2, 3, 3, 3, 4, 4, 5])
    unit = rng.choice(UNITS)
    amounts = [rng.randint(1, 900) * unit + rng.choice([0, 0, 0, rng.randint(1, 999)]) for _ in range(count)]
    client = _address(rng)
    provider = _address(rng)
    while provider == client:
        provider = _address(rng)
    spec = {'schemaVersion': 1, 'projectId': spec_id, 'specVersion': rng.randint(1, 4), 'name': rng.choice(PROJECTS),
            'clientWallet': client, 'developerWallet': provider,
            'milestones': [{'id': i + 1, 'title': title, 'amountWei': str(amount)}
                           for i, (title, amount) in enumerate(zip(rng.sample(STEPS, count), amounts))],
            'totalAmountWei': str(sum(amounts)), 'approvalRole': 'client', 'refundPolicy': 'none', 'deadline': None}
    if review:
        seconds = rng.choice(REVIEW_DAYS) * 86400 if rng.random() < 0.8 else rng.randint(60, 7776000)
        spec['reviewPeriodSeconds'] = seconds
        spec['changeRequestLimit'] = rng.choice([0, 0, 1, 2, 3, 5])
    return spec


def make_specs(split):
    """Return the list of specifications for 'train', 'valid' or 'test'."""
    seed, v1, v2 = SPLITS[split]
    rng = random.Random(seed)
    specs = [_spec(rng, f'ft-{split}-v1-{i + 1:03d}', False) for i in range(v1)]
    specs += [_spec(rng, f'ft-{split}-v2-{i + 1:03d}', True) for i in range(v2)]
    return specs


def make_request(spec, model, max_repairs, feedback='C'):
    """A generate request for one specification, in the shared handoff format."""
    return {'interfaceVersion': 1, 'requestId': 'finetune-' + spec['projectId'], 'operation': 'generate',
            'payload': {'spec': spec,
                        'confirmation': {'projectId': spec['projectId'], 'specVersion': spec['specVersion'],
                                         'confirmationId': 'synthetic-finetune-specification',
                                         'confirmedAt': '2026-11-28T00:00:00Z'},
                        'runConfig': {'validationMode': 'development', 'maxRepairs': max_repairs,
                                      'feedbackSetting': feedback, 'model': model}}}
