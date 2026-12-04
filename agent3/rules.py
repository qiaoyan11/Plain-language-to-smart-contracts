"""Pure decision rules: a parsed request plus the project state give a PlanResult."""
import re
from decimal import Context, Decimal

# A deposit funds the whole escrow, so a deposit request that also names the milestone it covers
# ("put the rent for Dec 21-25 into escrow") is still a deposit. Without any deposit word the model
# may have misread "pay milestone 1" on an unfunded escrow, so that still asks first.
DEPOSIT_WORDS = re.compile(r'\b(?:deposit|fund|funds|funding|top\s*up|put|lock|escrow)\b|\u5b58\u5165|\u5145\u503c|\u6258\u7ba1', re.I)
PAY_WORDS = re.compile(r'\b(?:pay|pays|paid|paying|release|approve|approved|accept|accepted)\b|\u652f\u4ed8|\u4ed8\u6b3e|\u653e\u6b3e|\u9a8c\u6536', re.I)

TEXT = {
    'en': {
        'done': 'No transaction has been sent.',
        'mismatch': 'The project record does not match the deployed contract address. {done}',
        'unsupported': 'Nothing has been deposited yet, so no money is held. This contract cannot cancel, refund, '
                       'schedule a payment, change an amount or pay anyone other than the provider wallet; if you do '
                       'not go ahead, simply do not deposit. {done}',
        'unsupported_done': 'Everything in this agreement has been paid and the escrow is empty. The contract cannot '
                            'refund or pay more; for new work, start a new agreement. {done}',
        'unsupported_held': 'This contract cannot refund, cancel, schedule a payment, change an amount, mark a milestone '
                            'as paid without paying it, or pay anyone other than the provider wallet. Approving a '
                            'milestone always pays its amount from the escrow. The escrow keeps its {balance} test ETH '
                            'until the client approves the next milestone; settle anything else under your written '
                            'agreement. {done}',
        'unclear_summary': 'The request is not clear enough to act on. {done}',
        'unclear_question': 'What do you want to do: check the escrow, deposit funds, or accept a milestone?',
        'unclear_unfunded': 'Nothing has been deposited yet, so nothing can be paid. Do you want to deposit the agreed '
                            '{total} test ETH, or check the escrow?',
        'unclear_next': 'Nothing is paid until the client approves it. The next payment is milestone #{id} "{title}" '
                        '({eth} test ETH). When you are happy with that work, say "approve milestone {id}". You can '
                        'also ask about the escrow.',
        'all_done': 'Everything in this agreement has been paid and the escrow is empty. {done}',
        'query': 'Escrow balance: {balance} test ETH. Funded: {funded}. Milestones: {items}.{next} {done}',
        'query_next': ' Each unpaid milestone is paid only when the client approves it.',
        'query_item': '#{id} {title}, {eth} test ETH, {state}',
        'yes': 'yes', 'no': 'no', 'paid': 'paid', 'unpaid': 'unpaid',
        'deposit': 'Deposit the full agreed {total} test ETH into the escrow. The contract takes the whole amount in '
                   'one deposit; each milestone is then paid only when the client approves it. {done}',
        'deposit_named': 'Deposit {total} test ETH into the escrow. One deposit funds every milestone; '
                         'milestone #{id} is paid to the provider only after you accept it. {done}',
        'deposit_or_pay': 'The escrow is not funded yet, so no milestone can be paid. Deposit the full {total} test ETH '
                          'first? Reply "yes" and I will prepare the deposit for you to review.',
        'already_funded': 'The escrow is already funded, so it cannot be deposited again. {done}',
        'all_paid': 'All milestones are already paid. {done}',
        'unknown_id': 'Milestone #{id} does not exist in this project. {done}',
        'unfunded': 'The escrow is not funded yet, so no milestone can be accepted. {done}',
        'is_paid': 'Milestone #{id} is already paid. {done}',
        'out_of_order': 'Milestones must be accepted in order. The next unpaid milestone is #{next_id}. {done}',
        'accept': 'Accept milestone #{id} "{title}" and pay {eth} test ETH to the provider wallet {wallet}.{more} {done}',
        'accept_more': ' After it, {count} more milestone{s} ({eth} test ETH) stay{verb} in escrow; each is paid only '
                       'when you approve it.',
        'no_review': 'This contract has no review period: the client approves each payment, and nothing is delivered '
                     'or claimed on chain. {done}',
        'deliver': 'Mark milestone #{id} "{title}" as delivered. The client then has {days} to approve it or ask for '
                   'changes; after that the provider can claim the payment. {done}',
        'already_delivered': 'Milestone #{id} is already delivered and in review until {ends}. {done}',
        'not_delivered': 'Milestone #{id} has no delivery awaiting review, so there is nothing to {what}. {done}',
        'review_running': 'The review of milestone #{id} runs until {ends}; the provider can claim the payment after that '
                          'if the client has not responded. {done}',
        'review_over': 'The review of milestone #{id} ended at {ends}, so changes can no longer be requested; the client can '
                       'still approve it, or the provider can claim it. {done}',
        'limit_reached': 'All {limit} change request(s) for milestone #{id} have been used. {done}',
        'request_changes': 'Ask for changes to milestone #{id} "{title}". The delivery is withdrawn, and the review starts '
                           'again when the provider delivers again. {done}',
        'claim': 'Claim milestone #{id} "{title}": its review ended without a response, so {eth} test ETH goes to the '
                 'provider wallet {wallet}.{more} {done}',
        'model_error': 'The request could not be understood because {reason} {advice} {done} Details: {detail}.',
        'too_long': 'The message is too long. Please shorten it and try again. {done}',
        'bad_ids': 'The project data is not in the expected form, so the request cannot be handled. {done}',
    },
}


def _t(language, key, **kw):
    # Language remains an accepted argument for existing callers; UI copy is always English.
    table = TEXT['en']
    return table[key].format(done=table['done'], **kw)


def format_eth(wei):
    value = Decimal(wei)
    # The default context keeps 28 digits; widen it so scaleb stays exact.
    text = format(value.scaleb(-18, Context(prec=max(28, len(value.as_tuple().digits)))), 'f')
    if '.' in text:
        text = text.rstrip('0').rstrip('.')
    return text


def _blocked(language, key, **kw):
    return {'status': 'blocked', 'question': None, 'intent': None, 'summary': _t(language, key, **kw)}


# What a failed model call means for the person using the page, by the start of its error code.
MODEL_ERROR_REASONS = [
    ('MODEL_CONFIG', 'the language model is not set up on this server (for example, its API key is missing).',
     'Ask the person running the site to check its settings.'),
    ('MODEL_HTTP_401', 'the language model service did not accept the API key.',
     'Ask the person running the site to check the key.'),
    ('MODEL_HTTP_403', 'the language model service did not accept the API key.',
     'Ask the person running the site to check the key.'),
    ('MODEL_HTTP_429', 'the language model service is busy or the account has no quota left.',
     'Please wait a minute and try again.'),
    ('MODEL_HTTP_5', 'the language model service had a temporary problem.', 'Please try again.'),
    ('MODEL_HTTP_', 'the language model service refused the request.', 'Please try again.'),
    ('MODEL_NETWORK', 'the language model did not answer in time or could not be reached.', 'Please try again.'),
    ('MODEL_FORMAT', 'the language model gave an answer that could not be read.', 'Please try again.'),
    ('MODEL_INCOMPLETE', 'the language model gave an answer that could not be read.', 'Please try again.'),
    ('MODEL_SIZE', 'the language model gave an answer that could not be read.', 'Please try again.'),
    ('MODEL_REFUSAL', 'the language model declined to answer.', 'Please rephrase the request and try again.'),
    ('INTERNAL', 'Agent 3 ran into an internal error.', 'Please try again; if it happens again, restart the site.'),
]
OTHER_MODEL_ERROR = ('of a service error.', 'Please try again.')


def model_error_detail(error):
    """Only the error code and its short reason: never a key, a header or a response body."""
    text = ' '.join(str(error).split())[:160].rstrip('.') if error is not None else ''
    return text or 'unknown error'


def refusal(key, language, error=None):
    if key != 'model_error':
        return _blocked(language, key)
    detail = model_error_detail(error)
    reason, advice = next(((r, a) for code, r, a in MODEL_ERROR_REASONS if detail.startswith(code)),
                          OTHER_MODEL_ERROR)
    return _blocked(language, key, reason=reason, advice=advice, detail=detail)


def clarify(language, snapshot=None):
    """Ask what to do next, said for the state the escrow is in when it is known."""
    question = _t(language, 'unclear_question')
    if snapshot:
        unpaid = [m for m in snapshot.get('milestones', []) if not m.get('paid')]
        if not snapshot.get('funded'):
            question = _t(language, 'unclear_unfunded', total=format_eth(snapshot['totalAmountWei']))
        elif not unpaid:
            return _blocked(language, 'all_done')
        else:
            nxt = min(unpaid, key=lambda m: m['id'])
            question = _t(language, 'unclear_next', id=nxt['id'], title=nxt['title'],
                          eth=format_eth(nxt['amountWei']))
    return {'status': 'needsClarification', 'question': question,
            'intent': None, 'summary': _t(language, 'unclear_summary')}


# A milestone named by number ("milestone 3", "payment #2", "第3笔"). A number the project does not
# have is refused even when the model leaves milestoneId empty, so no other milestone is paid instead.
NAMED_NUMBER = re.compile(r'\b(?:milestones?|payments?|installments?|instalments?|stages?|phases?)\s*'
                          r'(?:#|no\.?|number)?\s*(\d{1,3})\b|#\s*(\d{1,3})\b|\u7b2c\s*(\d{1,3})\s*[\u7b14\u671f\u4e2a]', re.I)


# Requests the escrow cannot carry out even when they read like a payment: a payment for later or an
# automatic one, and a milestone settled outside the escrow ("I paid her in cash, mark it done"),
# since approving a milestone always pays it again from the escrow.
SCHEDULED = re.compile(r'\b(?:next\s+(?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|tomorrow|'
                       r'automatic(?:ally)?|auto-?pay|schedul(?:e|ed|ing)|in\s+\d+\s+(?:days?|weeks?|months?)|'
                       r'on\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|every\s+(?:week|month)|'
                       r'end\s+of\s+(?:the\s+)?(?:week|month))\b|\u660e\u5929|\u4e0b\u5468|\u4e0b\u4e2a\u6708|\u81ea\u52a8', re.I)
OFF_ESCROW = re.compile(r'\balready\s+(?:paid|sent|gave)\s+(?:her|him|them)\b|\b(?:in\s+cash|venmo|zelle|paypal|cash\s*app|'
                        r'wire\s+transfer|bank\s+transfer)\b|\bmark(?:ed)?\s+(?:it|this|that|[\w#\s]{1,30}?)\s+as\s+'
                        r'(?:done|paid|complete|completed)\b|\u5df2\u7ecf\u4ed8\u8fc7|\u73b0\u91d1', re.I)


def cannot_pay_now(kind, message):
    """True when a deposit or payment request asks for something the escrow cannot do now."""
    text = message or ''
    return bool(SCHEDULED.search(text)) or (kind != 'deposit' and bool(OFF_ESCROW.search(text)))


def named_unknown_id(message, ids):
    for match in NAMED_NUMBER.finditer(message or ''):
        number = int(next(g for g in match.groups() if g))
        if number not in ids:
            return number
    return None


def _ready(payload, action, milestone_id, summary):
    d = payload['deployment']
    return {'status': 'readyForConfirmation', 'question': None, 'summary': summary,
            'intent': {'projectId': payload['projectId'], 'chainId': d['chainId'],
                       'contractAddress': d['contractAddress'], 'action': action,
                       'milestoneId': None if action in ('deposit', 'query') else milestone_id}}


def decide(parsed, payload):
    lang = 'en'
    kind = parsed['kind']
    mid = parsed['milestoneId']
    snap = payload['snapshot']
    addr = snap['contractAddress']
    if addr is None or addr.lower() != payload['deployment']['contractAddress'].lower():
        return _blocked(lang, 'mismatch')
    milestones = snap['milestones']
    if [m['id'] for m in milestones] != list(range(1, len(milestones) + 1)):
        return _blocked(lang, 'bad_ids')
    if kind in ('deposit', 'acceptMilestone', 'claimMilestone') and cannot_pay_now(kind, payload.get('message')):
        kind = 'unsupported'
    if kind == 'unsupported':
        if snap['funded'] and any(not m['paid'] for m in milestones):
            # Say plainly where the money stays, so a dispute is not mistaken for a pending refund.
            return _blocked(lang, 'unsupported_held', balance=format_eth(snap['escrowBalanceWei']))
        return _blocked(lang, 'unsupported_done' if snap['funded'] else 'unsupported')
    if kind == 'unclear':
        return clarify(lang, snap)
    if kind in ('acceptMilestone', 'submitDelivery', 'requestChanges', 'claimMilestone'):
        unknown = named_unknown_id(payload.get('message'), [m['id'] for m in milestones])
        if unknown is not None:
            return _blocked(lang, 'unknown_id', id=unknown)
    funded = snap['funded']
    if kind == 'query':
        items = '; '.join(_t(lang, 'query_item', id=m['id'], title=m['title'], eth=format_eth(m['amountWei']),
                             state=_milestone_state(m, snap.get('review'), lang)) for m in milestones)
        summary = _t(lang, 'query', balance=format_eth(snap['escrowBalanceWei']),
                     funded=_t(lang, 'yes' if funded else 'no'), items=items,
                     next=_t(lang, 'query_next') if any(not m['paid'] for m in milestones) else '')
        return _ready(payload, 'query', None, summary)
    if kind == 'deposit':
        total = format_eth(snap['totalAmountWei'])
        if mid is not None:
            message = payload.get('message') or ''
            if funded or mid not in [m['id'] for m in milestones]:
                return clarify(lang)
            if not DEPOSIT_WORDS.search(message):
                # Possibly "pay milestone 1" on an unfunded escrow: say what has to happen first.
                return {'status': 'needsClarification', 'intent': None,
                        'question': _t(lang, 'deposit_or_pay', total=total),
                        'summary': _t(lang, 'unclear_summary')}
            return _ready(payload, 'deposit', None, _t(lang, 'deposit_named', total=total, id=mid))
        if funded:
            return _blocked(lang, 'already_funded')
        return _ready(payload, 'deposit', None, _t(lang, 'deposit', total=total))
    if kind in ('submitDelivery', 'requestChanges', 'claimMilestone'):
        return _review_action(kind, mid, payload, lang)
    # acceptMilestone
    unpaid = [m for m in milestones if not m['paid']]
    if not unpaid:
        return _blocked(lang, 'all_paid')
    lowest = min(unpaid, key=lambda m: m['id'])
    if mid is None:
        # Milestones are paid in order, so "approve it" can only mean the next unpaid one.
        # The preview names it and its amount before anything is sent.
        mid = lowest['id']
    target = next((m for m in milestones if m['id'] == mid), None)
    if target is None:
        return _blocked(lang, 'unknown_id', id=mid)
    if not funded:
        # Funding comes first, as on escrow platforms: offer the deposit instead of a dead end.
        # A "yes" reply comes back with this question attached (Node keeps it briefly).
        return {'status': 'needsClarification', 'intent': None,
                'question': _t(lang, 'deposit_or_pay', total=format_eth(snap['totalAmountWei'])),
                'summary': _t(lang, 'unfunded')}
    if target['paid']:
        return _blocked(lang, 'is_paid', id=mid)
    if mid != lowest['id']:
        return _blocked(lang, 'out_of_order', next_id=lowest['id'])
    wallet = snap['developerWallet']
    # "Pay everything that's left" still pays one milestone per approval: say what remains after it.
    later = [m for m in unpaid if m['id'] != mid]
    more = _t(lang, 'accept_more', count=len(later), s='' if len(later) == 1 else 's',
              verb='s' if len(later) == 1 else '',
              eth=format_eth(sum(int(m['amountWei']) for m in later))) if later else ''
    summary = _t(lang, 'accept', id=mid, title=target['title'], eth=format_eth(target['amountWei']),
                 wallet=wallet[:6] + '…' + wallet[-4:], more=more)
    return _ready(payload, 'acceptMilestone', mid, summary)


def _milestone_state(m, review, lang):
    """"paid" or "unpaid"; with a review period, also the review and the change requests used."""
    state = _t(lang, 'paid' if m['paid'] else 'unpaid')
    if not review or m['paid']:
        return state
    if m.get('deliveredAt'):
        ends = m['deliveredAt'] + review['periodSeconds']
        state += (f', delivered, in review until {_when(ends)}' if review['chainTime'] < ends
                  else ', delivered, review ended (the provider can claim it)')
    if review.get('changeRequestLimit'):
        state += f", {m.get('changeRequests', 0)} of {review['changeRequestLimit']} change requests used"
    return state


def _when(seconds):
    from datetime import datetime, timezone
    return datetime.fromtimestamp(seconds, timezone.utc).strftime('%Y-%m-%d %H:%M UTC')


def _review_action(kind, mid, payload, lang):
    """v2: a delivery by the provider, a change request by the client, or the provider's claim.
    The contract enforces the same rules; these only explain why a request cannot go ahead."""
    snap = payload['snapshot']
    review = snap.get('review')
    if not review:
        return _blocked(lang, 'no_review')
    milestones = snap['milestones']
    unpaid = [m for m in milestones if not m['paid']]
    if not unpaid:
        return _blocked(lang, 'all_paid')
    if not snap['funded']:
        return {'status': 'needsClarification', 'intent': None,
                'question': _t(lang, 'deposit_or_pay', total=format_eth(snap['totalAmountWei'])),
                'summary': _t(lang, 'unfunded')}
    lowest = min(unpaid, key=lambda m: m['id'])
    mid = lowest['id'] if mid is None else mid
    target = next((m for m in milestones if m['id'] == mid), None)
    if target is None:
        return _blocked(lang, 'unknown_id', id=mid)
    if target['paid']:
        return _blocked(lang, 'is_paid', id=mid)
    if mid != lowest['id']:
        return _blocked(lang, 'out_of_order', next_id=lowest['id'])
    period, now = review['periodSeconds'], review['chainTime']
    delivered = target.get('deliveredAt') or 0
    ends = delivered + period
    if kind == 'submitDelivery':
        if delivered:
            return _blocked(lang, 'already_delivered', id=mid, ends=_when(ends))
        days = round(period / 86400, 1)
        days_text = f'{days:g} day' + ('' if days == 1 else 's') if period >= 86400 else f'{period // 60} minutes'
        return _ready(payload, 'submitDelivery', mid, _t(lang, 'deliver', id=mid, title=target['title'], days=days_text))
    if not delivered:
        return _blocked(lang, 'not_delivered', id=mid, what='review' if kind == 'requestChanges' else 'claim')
    if kind == 'requestChanges':
        if now >= ends:
            return _blocked(lang, 'review_over', id=mid, ends=_when(ends))
        limit = review['changeRequestLimit']
        if limit and target.get('changeRequests', 0) >= limit:
            return _blocked(lang, 'limit_reached', id=mid, limit=limit)
        return _ready(payload, 'requestChanges', mid, _t(lang, 'request_changes', id=mid, title=target['title']))
    if now < ends:
        return _blocked(lang, 'review_running', id=mid, ends=_when(ends))
    wallet = snap['developerWallet']
    later = [m for m in unpaid if m['id'] != mid]
    more = _t(lang, 'accept_more', count=len(later), s='' if len(later) == 1 else 's', verb='s' if len(later) == 1 else '',
              eth=format_eth(sum(int(m['amountWei']) for m in later))) if later else ''
    return _ready(payload, 'claimMilestone', mid, _t(lang, 'claim', id=mid, title=target['title'],
                                                     eth=format_eth(target['amountWei']), wallet=wallet[:6] + '…' + wallet[-4:], more=more))
