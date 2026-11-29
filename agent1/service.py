"""Extract terms, reconcile exact payments, then validate the existing v1 handoff."""
import copy
import json
import re
import time
from fractions import Fraction
from uuid import uuid4

from agent1 import currency
from agent1.model import extract
from agent1.prompts import INSTRUCTIONS
from agent1.review import DEEMED, review_terms
from shared.handoff import MAX_UINT, ROOT, validate
try:
    import fcntl
except ImportError:  # Windows
    fcntl = None

# What the model extracted on each live turn, next to what the program made of it. Local and
# git-ignored: it shows why a real request needed a question, and is training data for a
# locally served Agent 1 model later.
TRACE = ROOT / 'data' / 'private' / 'agent1-traces.jsonl'
TRACE_LINES = 500


def record_trace(payload, terms, result, error=None):
    entry = {'time': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'message': payload['message'],
             'historyTurns': len(payload['history']), 'terms': terms, 'error': error,
             'result': result and {key: result.get(key) for key in
                                   ('status', 'questions', 'unsupportedTerms', 'notEnforced', 'exchangeRates', 'draftSpec')}}
    try:
        TRACE.parent.mkdir(parents=True, exist_ok=True)
        # Several conversations can finish at once: read, trim and rewrite under one file lock so
        # no turn overwrites another's line. Without fcntl (Windows) lines are only appended.
        with TRACE.open('a+', encoding='utf-8') as stream:
            if fcntl is None:
                stream.write(json.dumps(entry, ensure_ascii=False) + '\n')
                return
            fcntl.flock(stream, fcntl.LOCK_EX)
            stream.seek(0)
            lines = [line for line in stream.read().splitlines() if line.strip()]
            lines = (lines + [json.dumps(entry, ensure_ascii=False)])[-TRACE_LINES:]
            stream.seek(0)
            stream.truncate()
            stream.write('\n'.join(lines) + '\n')
    except OSError:
        pass  # Tracing never affects the conversation.

AMOUNT = re.compile(r'([0-9]+(?:\.[0-9]+)?)\s*(?:(?:test|Sepolia|\u6d4b\u8bd5)\s*)?(ETH|wei|%|\uff05)', re.I)
NUMBER = re.compile(r'[0-9]+(?:\.[0-9]+)?')
PERCENT_OF = re.compile(r'([0-9]+(?:\.[0-9]+)?)\s*[%\uff05]\s+of\s+(.+)', re.I)
TOTAL_BASIS = re.compile(r'(?:the\s+)?(?:(?:agreed|contract)\s+)?total(?:\s+(?:amount|price|budget))?\b', re.I)
WALLET = re.compile(r'0x[0-9a-fA-F]{40}')
PAYMENT_TERMS = re.compile(
    r'\b(?:half|halves|thirds?|quarters?|percent(?:age)?|split|share|price|amount|budget|cost|fee|'
    r'pay|paid|payment|payable|deposit|refund|total|eth|wei)\b|[%\uff05$\u20ac\u00a3\u00a5]'
    r'|[\u4ed8\u6b3e\u4ef7\u989d\u534a]|\u767e\u5206|\u5206\u4e4b', re.I)


def mentions_payment(message):
    """Whether a message could change a payment value. Wallet addresses alone cannot."""
    text = WALLET.sub(' ', message)
    return bool(re.search(r'\d', text) or PAYMENT_TERMS.search(text))


OPEN_ENDED = re.compile(
    r'(?:\u76f4\u81f3|\u76f4\u5230|\u6539\u81f3|\u6539\u5230|\u6539\u5f97|\u4fee\u6539\u81f3)\s*'
    r'(?:\u7532\u65b9|\u5ba2\u6237|\u4e1a\u4e3b)(?:\u5b8c\u5168)?\u6ee1\u610f'
    r'|(?:\u65e0\u9650\u6b21|\u4e0d\u9650\u6b21\u6570)(?:\u514d\u8d39)?\u4fee\u6539'
    r'|\buntil (?:the (?:client|customer) is (?:fully )?)?satisfied\b'
    r'|\bunlimited (?:rounds of )?revisions\b', re.I)
REVISION_FIELD = 'acceptance.openEndedRevisions'


def canonical_field(field):
    if field == 'total':
        return 'totalAmountWei'
    return re.sub(r'^(milestones\.\d+)\.amount$', r'\1.amountWei', field)


def previous_result(history):
    """Read the result retained by the caller, including its unresolved questions."""
    for turn in reversed(history):
        if turn['role'] != 'assistant':
            continue
        try:
            entry = json.loads(turn['content'])
        except ValueError:
            continue
        if isinstance(entry, dict):
            result = entry.get('result', entry)
            if isinstance(result, dict) and 'unsupportedTerms' in result:
                if 'separateTerms' in entry and 'separateTerms' not in result:
                    result = dict(result, separateTerms=entry['separateTerms'])
                if 'result' in entry and 'question' in entry:
                    return dict(result, displayedQuestion=entry['question'])
                return result
    return {}


def resolved_question_fields(terms, message):
    resolutions = terms.get('resolvedQuestions', [])
    if not isinstance(resolutions, list):
        return set()
    # Entries without a field and an exact current quote are not evidence; ignore them.
    return {canonical_field(item['field']) for item in resolutions
            if isinstance(item, dict) and isinstance(item.get('field'), str) and item['field'].strip()
            and isinstance(item.get('userQuote'), str) and item['userQuote'].strip()
            and item['userQuote'] in message}


REVISION_NOTE = 'open-ended revisions'
REVISION_FIELDS = (REVISION_FIELD, 'acceptance', 'revision.followup')


def revision_note(message, previous, terms):
    """Open-ended revisions become a note, not a question: like Upwork, Fiverr and Escrow.com,
    the fix is a review window, which the v1 contract does not have, not wording from the user.
    Returns (note or None, resolved)."""
    quote = terms.get('revisionResolutionQuote')
    if (not terms['revisionRiskOpen'] and isinstance(quote, str) and quote.strip() and quote in message):
        return None, True
    tail = "payment waits for the client's approval and has no review deadline"
    match = OPEN_ENDED.search(message)
    if match:
        return f'{REVISION_NOTE} (\u201c{match.group()}\u201d): {tail}', False
    # An older draft may still hold the revision question; carry it over as a note.
    prior = next((q for q in previous.get('questions', []) if q['field'] in REVISION_FIELDS), None)
    if terms['revisionRiskOpen'] or prior:
        return f'{REVISION_NOTE}: {tail}', False
    return None, False


MONEY_UNITS = (r'usd[ct]?|eur|gbp|cny|rmb|jpy|cad|aud|inr|btc|wbtc|weth|gwei|dai|sol|'
               r'dollars?|euros?|pounds?|yuan|yen|rupees?|bitcoins?|satoshis?|ether|eth|wei')
UNIT_BEFORE = re.compile(r'\b(?:' + MONEY_UNITS + r')\s*$', re.I)
UNIT_AFTER = re.compile(r'\s*(?:[%\uff05]|(?:' + MONEY_UNITS
                        + r'|percent(?:age)?|per\s+cent|bps|basis\s+points?'
                          r'|hundred|thousand|million|billion|trillion)\b)', re.I)


def quote_in(quote, sources, bare=False):
    literal = re.compile(r'(?<![a-zA-Z0-9_.+-])' + re.escape(quote.strip()) + r'(?![a-zA-Z0-9]|\.\d)', re.I)
    for source in sources:
        for found in literal.finditer(source):
            before, after = source[:found.start()], source[found.end():]
            separator = re.search(r"[0-9]([,.' \u00a0\u202f]+)$", before)
            # Only a quote that starts with a digit can be the tail of a longer number.
            if separator and quote.strip()[:1].isdigit():
                # "1, 500 ETH" or "1.5 ETH" continue one number. In "Stages 3 to 6, 24 ETH" a comma
                # and a space list the next number: a group after ", " always has three digits.
                digits = re.match(r'[0-9]+', quote.strip())
                listed = re.fullmatch(r',[ \u00a0\u202f]+', separator[1]) and digits and len(digits[0]) != 3
                if not listed:
                    continue
            # A bare quote must not strip an explicit unit or currency from the source.
            if bare and (UNIT_BEFORE.search(before) or UNIT_AFTER.match(after)
                         or re.search(r'[$\u20ac\u00a3\u00a5\u20b9\u20bf]\s*$', before)
                         or re.search(r'\b[A-Z]{3,6}\s*$', before)
                         or re.match(r'\s*[A-Z]{3,6}\b', after)):
                continue
            return True
    return False


def same_money(quote, sources):
    """"$800" for the user's "800 dollars": the same currency and amount, only written differently."""
    wanted = currency.parse(quote)
    return bool(wanted) and any(currency.parse(found[0]) == wanted for source in sources
                                for found in re.finditer(currency.AMOUNT_TEXT, source, re.I))


def leading_amount(text):
    """The amount that starts text: "0.02 ETH", "$1,000" or "1,000 USD"."""
    amount = AMOUNT.match(text)
    if amount:
        return amount[0]
    fiat = re.match(currency.AMOUNT_TEXT, text, re.I)
    return fiat[0].strip() if fiat and currency.parse(fiat[0].strip()) else None


PRODUCT = re.compile(r'\s*([0-9]+(?:\.[0-9]+)?)\s*(?:\u00d7|x|X|\*)\s*(.+?)\s*|\s*(.+?)\s*(?:\u00d7|x|X|\*)\s*([0-9]+(?:\.[0-9]+)?)\s*')


def value_of(quote, sources, old_amounts, total=None, unit=None):
    if not isinstance(quote, str):
        return None
    product = PRODUCT.fullmatch(quote)
    if product and not AMOUNT.fullmatch(quote.strip()):
        # "20 × 300块": a count and a unit price the user gave ("20 lessons, 300 each").
        count, price = (product[1], product[2]) if product[1] else (product[4], product[3])
        price = currency.NOT_ONE_AMOUNT.sub(' ', price).strip()
        if not any(count in s for s in sources):
            return None
        fiat = currency.parse(price)
        if fiat and quote_in(price, sources):
            # Multiply in the original currency, then convert once, so rounding happens once.
            wei = currency.wei_for(fiat[0], fiat[1] * Fraction(count), sources)
            return str(wei) if wei and wei <= MAX_UINT else None
        each = value_of(price, sources, old_amounts, total, unit)
        value = Fraction(count) * int(each) if each else None
        return str(int(value)) if value and value.denominator == 1 and value <= MAX_UINT else None
    if not AMOUNT.fullmatch(quote.strip()) and not currency.parse(quote):
        # "0.5 ETH when the mockups are approved": the one ETH amount inside a longer quote.
        inside = AMOUNT.findall(quote)
        if len(inside) == 1 and len(NUMBER.findall(quote)) == 1 and quote_in(quote, sources):
            found = AMOUNT.search(quote)
            return value_of(found[0], sources, old_amounts, total, unit)
    if not AMOUNT.fullmatch(quote.strip()) and currency.parse(quote):
        # "$8,000" or "89,800 元": converted to test ETH, so the user never has to.
        if quote not in old_amounts and not quote_in(quote, sources) and not same_money(quote, sources):
            return None
        wei = currency.to_wei(quote, sources)
        return str(wei) if wei and wei <= MAX_UINT else None
    match = AMOUNT.fullmatch(quote.strip())
    bare = NUMBER.fullmatch(quote.strip())
    expression = PERCENT_OF.fullmatch(quote.strip())
    if quote not in old_amounts and not quote_in(quote, sources, bool(bare)):
        # "25% of 0.02 ETH" may restate a percentage the user listed ("25%, 25% and 50% of
        # 0.02 ETH"); the expression's basis is still checked against the agreed total below.
        stated_percent = expression and any(quote_in(expression[1] + sign, sources) for sign in ('%', '\uff05'))
        # The model may add the known unit to an otherwise exact user quote.
        # Check the number without a unit in the source before accepting that formatting.
        if not stated_percent and not (match and unit in ('eth', 'wei') and match[2].lower() == unit
                                       and quote_in(match[1], sources, bare=True)):
            return None
    if expression:
        basis = total if TOTAL_BASIS.fullmatch(expression[2].strip()) else value_of(expression[2], sources, set())
        if total is None or basis is None or basis != total:
            return None
        value, unit = Fraction(expression[1]), '%'
    elif match:
        value, unit = Fraction(match[1]), match[2].lower().replace('\uff05', '%')
        if unit == '%':
            literal = re.compile(r'(?<![a-zA-Z0-9_.+-])' + re.escape(quote.strip()) + r'(?![a-zA-Z0-9])', re.I)
            for source in reversed(sources):
                occurrences = list(literal.finditer(source))
                if not occurrences:
                    continue
                for found in occurrences:
                    tail = source[found.end():]
                    of = re.match(r'\s+of\s+', tail, re.I)
                    if of:
                        text = tail[of.end():]
                        amount = leading_amount(text)
                        basis = total if TOTAL_BASIS.match(text) else value_of(amount, [source], set()) if amount else None
                        if basis is None or basis != total:
                            return None
                break
    elif bare and unit in ('eth', 'wei'):
        value = Fraction(quote.strip())
    elif bare and unit in currency.CODES:
        # A bare "800" answering a question about a price in USD.
        wei = currency.to_wei(f'{quote.strip()} {unit}', sources)
        return str(wei) if wei and wei <= MAX_UINT else None
    else:
        return None
    if unit == '%':
        if total is None or value > 100:
            return None
        value *= Fraction(int(total), 100)
    elif unit == 'eth':
        value *= 10**18
    if value.denominator == 1 and 0 < value <= MAX_UINT:
        return str(value.numerator)
    return None


def question_unit(question):
    if not isinstance(question, dict):
        return None
    text = question.get('question', '')
    if re.search(r'[%\uff05]|\bpercent(?:age)?\b', text, re.I):
        return None
    units = {u.lower() for u in re.findall(r'\b(ETH|wei)\b', text, re.I)}
    return next(iter(units)) if len(units) == 1 else None


def repeats_stored_total(quote, stored, unit):
    """Compare a model's reformatting to a verified old value; never establish a new amount."""
    if not isinstance(quote, str) or stored is None:
        return False
    match = AMOUNT.fullmatch(quote.strip())
    if match:
        number, unit = match[1], match[2].lower()
    elif NUMBER.fullmatch(quote.strip()):
        number = quote.strip()
    else:
        return False
    return unit in ('eth', 'wei') and Fraction(number) * (10**18 if unit == 'eth' else 1) == int(stored)


def established_unit(payload, total, total_quote=None):
    """Require a source-denominated total, or an exact answer to a displayed unit question."""
    if total is None:
        return None
    sources = [m['content'] for m in payload['history'] if m['role'] == 'user'] + [payload['message']]
    direct = AMOUNT.fullmatch(total_quote.strip()) if isinstance(total_quote, str) else None
    if direct and direct[2].lower() in ('eth', 'wei') and value_of(total_quote, sources, set()) == total:
        return direct[2].lower()
    units, displayed = set(), None
    for turn in payload['history'] + [dict(role='user', content=payload['message'])]:
        if turn['role'] == 'assistant':
            try:
                entry = json.loads(turn['content'])
            except ValueError:
                continue
            displayed = entry.get('question') if isinstance(entry, dict) else None
            continue
        text = turn['content']
        for token in AMOUNT.finditer(text):
            unit = token[2].lower()
            if unit in ('eth', 'wei') and value_of(token[0], [text], set()) == total:
                units.add(unit)
        unit = question_unit(displayed)
        if (isinstance(displayed, dict) and canonical_field(displayed.get('field', '')) == 'totalAmountWei'
                and NUMBER.fullmatch(text.strip()) and value_of(text.strip(), [text], set(), unit=unit) == total):
            units.add(unit)
    return next(iter(units)) if len(units) == 1 else None


def missing_question(field, question):
    """Only remove our concrete missing-value prompts, never a model's new ambiguity question."""
    if field == 'totalAmountWei':
        return question in ('Please state the exact total in ETH or wei.', 'What is the total escrow amount in ETH or wei?')
    if field == 'milestones':
        return question == 'What deliverables should the client accept, in payment order?'
    match = re.fullmatch(r'milestones\.(\d+)\.amountWei', field)
    return bool(match and question == f'What exact amount is payable for milestone {match[1]}?')


def standard_missing_question(field, fallback):
    if field == 'totalAmountWei':
        return 'What is the total escrow amount in ETH or wei?'
    if field == 'milestones':
        return 'What deliverables should the client accept, in payment order?'
    match = re.fullmatch(r'milestones\.(\d+)\.amountWei', field)
    return f'What exact amount is payable for milestone {match[1]}?' if match else fallback


def wallet_in(wallet, sources):
    return isinstance(wallet, str) and any(
        re.search(r'(?<![a-zA-Z0-9_])' + re.escape(wallet) + r'(?![a-zA-Z0-9_])', s)
        for s in sources)


def repeats_payment(message, spec):
    """An entire message that only restates a verified price cannot revise other terms."""
    text = message.strip().rstrip('.').strip()
    total = spec.get('totalAmountWei')
    if not total:
        return False
    label = re.fullmatch(r'(?:(?:the )?(?:agreed )?total(?: (?:amount|price))?\s*(?:is|:|=)?\s+(.+)|'
                         r'(.+?)\s+(?:in total|total))', text, re.I)
    if label:
        quote = label[1] or label[2]
        return bool(AMOUNT.fullmatch(quote) and value_of(quote, [text], set()) == total)
    allocation = re.fullmatch(r'(.+?)\s+(?:(?:will be|is) (?:paid|payable)\s+)?for\s+'
                              r'(?:mil[e]?stone|stage|installment)\s+#?(\d+)', text, re.I)
    if not allocation:
        return False
    amount = value_of(allocation[1], [text], set(), total)
    return bool(amount and any(str(row['id']) == allocation[2] and row['amountWei'] == amount
                               for row in spec['milestones']))


def shorten(text, limit=120):
    """Keep the user's words but fit the 120-character name and title limit at a word boundary."""
    if not isinstance(text, str) or not text.strip():
        return None
    text = ' '.join(text.split())
    if len(text) <= limit:
        return text
    cut = text[:limit - 1]
    space = cut.rfind(' ')
    return (cut[:space] if space > limit // 2 else cut).rstrip(' ,;:') + '\u2026'


def amount_token(text, sources=()):
    """A comparable form of one stated amount: wei for money, the number for a percentage."""
    match = AMOUNT.fullmatch(text.strip())
    if not match:
        wei = currency.to_wei(text, list(sources)) if converted(text) else None
        return ('wei', Fraction(wei)) if wei else None
    unit = match[2].lower().replace('\uff05', '%')
    if unit == '%':
        return ('%', Fraction(match[1]))
    return ('wei', Fraction(match[1]) * (10**18 if unit == 'eth' else 1))


# Everyday ways to state a share of the total, grouped by meaning. A model quote counts when the
# user wrote any word of the same group: models translate ("剩下的" -> "the remaining balance").
SHARE_GROUPS = [
    ('fraction', (1, 2), ['half', 'a half', 'one half', '1/2', '50/50', 'fifty-fifty', '\u4e00\u534a', '\u534a\u6570',
                          '\u5bf9\u534a', '\u53e6\u4e00\u534a', 'the other half', 'other half']),
    ('fraction', (1, 3), ['a third', 'one third', '1/3', '\u4e09\u5206\u4e4b\u4e00']),
    ('fraction', (2, 3), ['two thirds', '2/3', '\u4e09\u5206\u4e4b\u4e8c']),
    ('fraction', (1, 4), ['a quarter', 'one quarter', 'a fourth', '1/4', '\u56db\u5206\u4e4b\u4e00']),
    ('fraction', (3, 4), ['three quarters', '3/4', '\u56db\u5206\u4e4b\u4e09']),
    ('rest', None, ['the rest', 'rest', 'the remaining', 'remaining', 'the remainder', 'remainder', 'the balance',
                    'balance', 'the remaining balance', 'remaining balance', 'the remaining amount',
                    'whatever is left', 'what is left', 'the other half', 'other half', '\u5269\u4e0b\u7684',
                    '\u5269\u4e0b', '\u5269\u4f59', '\u4f59\u6b3e', '\u5c3e\u6b3e', '\u4f59\u4e0b', '\u53e6\u4e00\u534a']),
    ('equal', None, ['equal', 'equally', 'evenly', 'equal share', 'equal shares', 'equal parts', 'equal payments',
                     'equal installments', 'equal instalments', 'the same', 'same amount', 'the same amount',
                     'an equal amount', 'split evenly', '\u5e73\u5747', '\u5747\u5206', '\u5e73\u5206', '\u7b49\u989d', '\u5747\u644a']),
]
FIVE_LIMIT = 'The requested schedule exceeds the five-milestone limit.'
_PREFIXES = sorted(((word, index) for index, (_, _, words) in enumerate(SHARE_GROUPS) for word in words),
                   key=lambda item: len(item[0]), reverse=True)


def _written(word, text):
    if word.isascii():
        return re.search(r'(?<![a-z0-9])' + re.escape(word) + r'(?![a-z0-9])', text) is not None
    return word in text


def natural_word(quote, sources):
    """(kind, fraction) for a share quote such as "half upfront" or "the remaining balance",
    when the user wrote a word with that meaning; None otherwise."""
    if not isinstance(quote, str):
        return None
    text = ' '.join(quote.casefold().strip(' .,;:!\u3002\uff0c').split())
    if NUMBER.search(text.replace('1/2', '').replace('1/3', '').replace('2/3', '').replace('1/4', '').replace('3/4', '')
                     .replace('50/50', '')):
        return None
    match = next((index for word, index in _PREFIXES if text == word or text.startswith(word + ' ')
                  or (not word.isascii() and text.startswith(word))), None)
    if match is None:
        return None
    said = [' '.join(source.casefold().split()) for source in sources]
    kind, share, words = SHARE_GROUPS[match]
    if not any(_written(word, source) for word in words for source in said):
        return None
    return kind, share


def round_step(value):
    return int((Fraction(value) / currency.STEP + Fraction(1, 2)).__floor__()) * currency.STEP


def asked_for(kind, sources):
    """Whether the user wrote a share word of this kind ("equal", "rest"). A bare "the same"
    ("the same freelancer") does not ask for equal payments."""
    said = [' '.join(source.casefold().split()) for source in sources]
    return any(_written(word, text) for group, _, words in SHARE_GROUPS if group == kind
               for word in words if not (kind == 'equal' and word == 'the same') for text in said)


def computed_shares(rows, milestones, total, sources, words):
    """Shares the model worked out although the user only said "the rest" or "equal payments".

    The model is asked to quote the user's words, but sometimes quotes its own arithmetic
    ("£1,300" for "the rest of £1,800"). Such a figure is never taken as the amount. When the user
    did write the matching share word and the figure agrees with it, the share word decides:
    the program computes the amount from the agreed total, exactly as if the word had been quoted.
    """
    def wrote(kind):
        return asked_for(kind, sources)

    figures = {}
    for row, milestone in zip(rows, milestones):
        quote = row['amount']
        if milestone['amountWei'] is not None or milestone['id'] in words or not isinstance(quote, str):
            continue
        fiat = currency.parse(quote)
        wei = currency.wei_for(fiat[0], fiat[1], sources) if fiat else None
        if wei:
            figures[milestone['id']] = wei
    if not figures:
        return {}
    total, tolerance = int(total), currency.STEP * len(milestones)
    open_ids = [m['id'] for m in milestones if m['amountWei'] is None and m['id'] not in words]
    if wrote('equal') and len(figures) == len(milestones) == len(open_ids) > 1:
        values = list(figures.values())
        if max(values) - min(values) <= tolerance and abs(sum(values) - total) <= tolerance:
            return {mid: ('equal', None) for mid in open_ids}
    if wrote('rest') and len(open_ids) == 1 and open_ids[0] in figures:
        known = sum(int(m['amountWei']) for m in milestones if m['amountWei'])
        if abs(figures[open_ids[0]] - (total - known)) <= tolerance:
            return {open_ids[0]: ('rest', None)}
    return {}


def fill_natural_amounts(rows, milestones, total, sources):
    """Resolve "half", "the rest" and "equal" rows from the agreed total; returns resolved ids."""
    if not total:
        return set()
    words = {m['id']: natural_word(row['amount'], sources) for row, m in zip(rows, milestones)
             if m['amountWei'] is None}
    words = {mid: word for mid, word in words.items() if word}
    words.update(computed_shares(rows, milestones, total, sources, words))
    resolved = set()
    for mid, (kind, share) in words.items():
        if kind == 'fraction':
            top, bottom = share
            milestones[mid - 1]['amountWei'] = str(round_step(Fraction(int(total) * top, bottom)))
            resolved.add(mid)
    equal = [mid for mid, (kind, _) in words.items() if kind == 'equal']
    rest = [mid for mid, (kind, _) in words.items() if kind == 'rest']
    known = sum(int(m['amountWei']) for m in milestones if m['amountWei'] and m['id'] not in equal + rest)
    open_rows = [m for m in milestones if m['amountWei'] is None and m['id'] not in equal + rest]
    left = int(total) - known
    if open_rows or left <= 0:
        return resolved
    if equal and not rest:
        share = (left // len(equal)) // currency.STEP * currency.STEP
        for mid in equal[:-1]:
            milestones[mid - 1]['amountWei'] = str(share)
        milestones[equal[-1] - 1]['amountWei'] = str(left - share * (len(equal) - 1))
        resolved.update(equal)
    elif len(rest) == 1 and not equal:
        milestones[rest[0] - 1]['amountWei'] = str(left)
        resolved.add(rest[0])
    return {mid for mid in resolved if int(milestones[mid - 1]['amountWei']) > 0}


# "支付至审定价的 97%", "bringing total payments to 90%": the share of the total paid so far,
# not the size of this payment alone.
CUMULATIVE_BEFORE = (r'(?:(?:\u7d2f\u8ba1)?(?:\u652f\u4ed8|\u4ed8\u6b3e|\u4ed8)(?:\u81f3|\u5230)|\u7d2f\u8ba1(?:\u652f\u4ed8|\u4ed8\u6b3e)?(?:\u8fbe\u5230)?'
                     r'|bring(?:s|ing)?\s+(?:the\s+)?(?:total|cumulative)[\w\s]{0,24}?\s+to'
                     r'|cumulative(?:ly)?(?:\s+paid)?\s+(?:up\s+)?to|up\s+to\s+a\s+total\s+of)')


def cumulative_share(quote, sources):
    """The percentage in an amount quote, when the user's text states it as a running total."""
    if not isinstance(quote, str):
        return None
    found = re.match(r'\s*([0-9]+(?:\.[0-9]+)?)\s*[%\uff05]', quote)
    if not found:
        return None
    number = re.escape(found[1])
    # The marker and the percentage stay within one clause: no other figure or clause break between.
    pattern = re.compile(CUMULATIVE_BEFORE + r'[^\d%\uff05\u3002\uff1b\uff0c;,.]{0,14}?(?<![0-9.])' + number
                         + r'\s*[%\uff05]', re.I)
    return Fraction(found[1]) if any(pattern.search(source) for source in sources) else None


def fill_cumulative_amounts(rows, milestones, total, sources):
    """Turn running-total percentages into the payment each milestone adds; returns their ids."""
    if not total:
        return set()
    resolved = set()
    for row, milestone in zip(rows, milestones):
        share = cumulative_share(row['amount'], sources)
        if share is None or share > 100:
            continue
        before = milestones[:milestone['id'] - 1]
        if not before or any(not m['amountWei'] for m in before):
            continue
        paid = sum(int(m['amountWei']) for m in before)
        amount = round_step(Fraction(int(total)) * share / 100) - paid
        milestone['amountWei'] = str(amount) if amount > 0 else None
        if amount > 0:
            resolved.add(milestone['id'])
    return resolved


def money_of(quote):
    """An amount in its own currency, ('ETH', value) or (fiat code, value); None for words or %."""
    if not isinstance(quote, str):
        return None
    text = quote.strip()
    match = AMOUNT.fullmatch(text)
    if match:
        kind = match[2].lower()
        if kind == 'eth':
            return ('ETH', Fraction(match[1]))
        if kind == 'wei':
            return ('ETH', Fraction(match[1]) / 10**18)
        return None
    fiat = currency.parse(text)
    return (fiat[0], Fraction(fiat[1])) if fiat else None


def stated_figures(sources):
    """Every amount the user wrote, in its own currency, and every percentage in the order written.

    Exchange rates ("1 ETH = 1,000 USD") are left out: they are not amounts of the agreement.
    """
    money, percents = [], []
    for source in sources:
        rates = [m.span() for pattern in (currency.RATE_AFTER, currency.RATE_BEFORE) for m in pattern.finditer(source)]
        inside = lambda span: any(start <= span[0] and span[1] <= end for start, end in rates)
        for found in AMOUNT.finditer(source):
            if inside(found.span()) or re.match(r'\s*(?:=|\uff1d|equals\b|is worth\b)', source[found.end():], re.I):
                continue
            if found[2] in ('%', '\uff05'):
                percents.append(Fraction(found[1]))
            else:
                money.append(money_of(found[0]))
        for found in re.finditer(currency.AMOUNT_TEXT, source, re.I):
            parsed = currency.parse(found[0].strip())
            if parsed and not inside(found.span()):
                money.append((parsed[0], Fraction(parsed[1])))
    return [m for m in money if m], percents


def wei_of(money, sources):
    code, value = money
    if code == 'ETH':
        wei = value * 10**18
        return str(int(wei)) if wei.denominator == 1 and 0 < wei <= MAX_UINT else None
    wei = currency.wei_for(code, value, sources)
    return str(wei) if wei and wei <= MAX_UINT else None


def derive_stated_arithmetic(rows, milestones, total, total_quote, sources, protected):
    """Accept figures the model worked out from the user's own figures, after redoing the arithmetic.

    "2 ETH: 0.5 ETH for design, 0.7 ETH for the build, launch gets what's left over" -> 0.8 ETH;
    "30% at design, 70% at launch" of 1 ETH -> 0.3 and 0.7 ETH; "$500 and $300" -> total $800.
    The model's figure is never taken on trust. All arithmetic is exact, in the currency the user
    wrote, and a figure is accepted only when:
      - every amount involved is one the user wrote, in one currency;
      - for open milestones: the user wrote the total, the schedule adds up to it exactly, and each
        open milestone is the n-th percentage the user wrote for the n-th milestone, an equal share
        the user asked for ("equal", "evenly"), or the single remainder;
      - for the total: every milestone amount was written by the user, the total is their exact
        sum, and the user wrote no other amount in that currency that could be a different total.
    Anything else stays a question. Returns (total, ids of milestones filled here).
    """
    claims = [money_of(row['amount']) for row in rows]
    if not rows or any(c is None for c in claims) or len({c[0] for c in claims}) != 1:
        return total, set()
    code = claims[0][0]
    values = [c[1] for c in claims]
    if any(v <= 0 for v in values):
        return total, set()
    stated, percents = stated_figures(sources)
    if any(c != code for c, _ in stated):
        return total, set()  # Mixed currencies: the user decides.
    written = {v for _, v in stated}
    claimed_total = money_of(total_quote)
    if claimed_total and claimed_total[0] != code:
        return total, set()
    filled = set()
    open_ids = [m['id'] for m in milestones if m['amountWei'] is None]
    if (total and open_ids and claimed_total and claimed_total[1] in written and sum(values) == claimed_total[1]
            and not any(f'milestones.{mid}.amountWei' in protected for mid in open_ids)
            and all(values[m['id'] - 1] in written for m in milestones if m['id'] not in open_ids)):
        whole = claimed_total[1]
        explained = {mid for mid in open_ids
                     if mid <= len(percents) and values[mid - 1] == whole * percents[mid - 1] / 100}
        if asked_for('equal', sources) and len(set(values)) == 1:
            explained |= set(open_ids)
        if len([mid for mid in open_ids if mid not in explained]) <= 1:
            amounts = {mid: wei_of((code, values[mid - 1]), sources) for mid in open_ids}
            if all(amounts.values()):
                for mid, wei in amounts.items():
                    milestones[mid - 1]['amountWei'] = wei
                filled = set(open_ids)
    if (total is None and 'totalAmountWei' not in protected and claimed_total
            and all(m['amountWei'] for m in milestones) and all(v in written for v in values)
            and claimed_total[1] == sum(values) and all(v in values or v == sum(values) for v in written)):
        total = wei_of(claimed_total, sources)
    return total, filled


def converted(quote):
    return isinstance(quote, str) and not AMOUNT.fullmatch(quote.strip()) and bool(currency.parse(quote))


def named_amounts(message):
    """Every amount the message states, as tokens, leaving out exchange rates such as 1 ETH = $1,000."""
    rates = [m.span() for pattern in (currency.RATE_AFTER, currency.RATE_BEFORE) for m in pattern.finditer(message)]
    inside = lambda span: any(start <= span[0] and span[1] <= end for start, end in rates)
    tokens = []
    for found in AMOUNT.finditer(message):
        if not inside(found.span()) and not re.match(r'\s*(?:=|\uff1d|equals\b|is worth\b)', message[found.end():], re.I):
            tokens.append(amount_token(found[0]))
    for found in re.finditer(currency.AMOUNT_TEXT, message, re.I):
        text = found[0].strip()
        if currency.parse(text) and not inside(found.span()):
            tokens.append(amount_token(text, [message]))
    return tokens


def complete_schedule(message, rows, milestones, row_units, total, disputed, model_total=None):
    """Amount fields settled by one message that states every milestone amount in ETH or wei.

    The total is settled too when the same message states it as the sum, when the amounts
    add up to the agreed total, or when the message states no total and the model's own total
    is exactly their sum. Percentages always add up to the total, so they settle only when the
    message also states that total. A message that also names another candidate amount, or
    whose amounts the model disputes this turn, settles nothing.
    """
    if not rows or not all(m['amountWei'] for m in milestones):
        return set()
    sources = [message]
    absolute = True
    allowed = set()
    for row, milestone, unit in zip(rows, milestones, row_units):
        quote = row['amount'].strip() if isinstance(row['amount'], str) else None
        if quote is None or value_of(quote, sources, set(), total, unit) != milestone['amountWei']:
            return set()
        match = AMOUNT.fullmatch(quote)
        if not ((match and match[2].lower() in ('eth', 'wei')) or (NUMBER.fullmatch(quote) and unit in ('eth', 'wei'))
                or converted(quote)):
            absolute = False
        allowed.add(amount_token(quote, sources) or ('wei', Fraction(int(milestone['amountWei']))))
        allowed.add(('wei', Fraction(int(milestone['amountWei']))))
    calculated = str(sum(int(m['amountWei']) for m in milestones))
    # A total written in another currency may differ from the sum by the 6-decimal rounding.
    # With ETH or wei only there is no rounding, so a small milestone is never taken for the total.
    fiat = any(converted(row['amount']) for row in rows) or any(
        currency.parse(found[0].strip()) for found in re.finditer(currency.AMOUNT_TEXT, message, re.I))
    slack = currency.STEP * len(milestones) if fiat else 0
    close = lambda token: token and token[0] == 'wei' and abs(token[1] - int(calculated)) <= slack
    allowed.add(('wei', Fraction(int(calculated))))
    # "1 ETH = 1,000 USD" is an exchange rate, not a candidate amount.
    named = named_amounts(message)
    if any(token not in allowed and not close(token) for token in named):
        return set()
    stated = {str(calculated) if close(token) else None for token in named}
    fields = {f'milestones.{m["id"]}.amountWei' for m in milestones}
    if (fields | {'totalAmountWei'}) & disputed:
        return set()
    if calculated in stated:
        return fields | {'totalAmountWei'}
    if absolute and total == calculated:
        return fields | {'totalAmountWei'}
    # "Milestone 1: 0.002 ETH. Milestone 2: 0.003 ETH" with no total: the model may add them up
    # ("0.005 ETH"). That figure is not in the message, but the message names no other amount.
    summed = (isinstance(model_total, str) and AMOUNT.fullmatch(model_total.strip()) is not None
              and amount_token(model_total) == ('wei', Fraction(int(calculated))))
    if absolute and total is None and summed:
        return fields | {'totalAmountWei'}
    return fields if absolute else set()


def term_key(term):
    return ' '.join(re.findall(r'\w+', term.casefold()))


def same_term(a, b):
    """The model rewords a condition slightly between turns; treat close rewordings as one."""
    if term_key(a) == term_key(b):
        return True
    x, y = set(term_key(a).split()), set(term_key(b).split())
    return bool(x and y) and len(x & y) / len(x | y) >= 0.7


def withdrawn_terms(history, previous):
    """Conditions flagged on an earlier turn and no longer open on the latest one."""
    earlier = []
    for turn in history:
        if turn['role'] != 'assistant':
            continue
        try:
            entry = json.loads(turn['content'])
        except ValueError:
            continue
        result = entry.get('result', entry) if isinstance(entry, dict) else None
        if isinstance(result, dict) and isinstance(result.get('unsupportedTerms'), list):
            earlier += [t for t in result['unsupportedTerms'] if isinstance(t, str)]
    still_open = previous.get('unsupportedTerms', [])
    return [t for t in earlier if not any(same_term(t, o) for o in still_open)]


def title_key(title):
    return ' '.join(title.split()).casefold()


def draft_agreement(payload, extractor=extract):
    validate('ClarifyInput', payload)
    previous = previous_result(payload['history'])
    sources = [m['content'] for m in payload['history'] if m['role'] == 'user'] + [payload['message']]
    # One rate per currency for the whole turn, reused on later turns so amounts do not drift.
    book = currency.RateBook(sources, previous.get('exchangeRates'))
    token = currency.ACTIVE.set(book)
    captured = {}
    def capture(*args):
        captured['terms'] = extractor(*args)
        return copy.deepcopy(captured['terms'])
    try:
        result, notes = reconcile(payload, capture)
    except Exception as error:
        if extractor is extract:
            record_trace(payload, captured.get('terms'), None, f'{type(error).__name__}: {error}')
        raise
    finally:
        currency.ACTIVE.reset(token)
    rates = book.records()
    if rates:
        result['exchangeRates'] = rates
    if extractor is extract:
        record_trace(payload, captured.get('terms'), result)
    return validate('ClarifyResult', result), notes


def reconcile(payload, extractor):
    old = payload['draftSpec'] or {}
    previous = previous_result(payload['history'])
    # Only reuse an already reconciled schedule. A changed price, an extra sentence,
    # an open business question or an incomplete allocation still needs interpretation.
    if (old and previous.get('draftSpec') == old and not previous['unsupportedTerms']
            and all(q['field'] in ('clientWallet', 'developerWallet') for q in previous['questions'])
            and old['milestones'] and all(row['amountWei'] for row in old['milestones'])
            and sum(int(row['amountWei']) for row in old['milestones']) == int(old['totalAmountWei'] or 0)
            and repeats_payment(payload['message'], old)):
        result = {key: previous[key] for key in ('status', 'draftSpec', 'questions', 'unsupportedTerms')}
        if previous.get('notEnforced'):
            result['notEnforced'] = previous['notEnforced']
        return validate('ClarifyResult', result), previous.get('separateTerms', [])
    sources = [m['content'] for m in payload['history'] if m['role'] == 'user'] + [payload['message']]
    terms = extractor(INSTRUCTIONS, payload)
    questions = terms['questions']
    unsupported = terms['unsupportedTerms']
    if not isinstance(questions, list) or not isinstance(unsupported, list):
        raise ValueError('Expected lists of questions and unsupported terms.')
    missing_fields = {canonical_field(q['field']) for q in questions if q.get('kind') == 'missing'}
    protected_fields = {canonical_field(q['field']) for q in questions if q.get('kind') in ('conflict', 'semantic')}
    # A message without any payment terms (for example, only wallet addresses) cannot change or
    # dispute an amount, whatever the model reports for this turn.
    payment_message = mentions_payment(payload['message'])
    if not payment_message:
        protected_fields = {f for f in protected_fields
                            if f != 'totalAmountWei' and not re.fullmatch(r'milestones\.\d+\.amountWei', f)}
    questions = [dict(field=canonical_field(q['field']),
                      question=standard_missing_question(canonical_field(q['field']), q['question'])
                      if q.get('kind') == 'missing' else q['question']) for q in questions]
    changes = terms.get('changedFields')
    changed_fields = None
    # Malformed change metadata disables retention (changed_fields stays None); it never fails the turn.
    if (isinstance(changes, list) and all(isinstance(item, dict) and isinstance(item.get('field'), str)
            and isinstance(item.get('userQuote'), str) for item in changes)
            and all(item['userQuote'].strip() and item['userQuote'] in payload['message'] for item in changes)):
        changed_fields = {canonical_field(item['field']) for item in changes}
    # The model re-reads the original agreement every turn. A condition the user already moved
    # out of the contract stays out unless the current message raises it again.
    withdrawn = withdrawn_terms(payload['history'], previous)
    said = set(term_key(payload['message']).split())
    def raised_again(term):
        words = set(term_key(term).split())
        return bool(words) and len(words & said) / len(words) >= 0.5
    unsupported = [t for t in unsupported if raised_again(t) or not any(same_term(t, w) for w in withdrawn)]
    previous['questions'] = [dict(q, field=canonical_field(q['field'])) for q in previous.get('questions', [])]
    prior_questions = previous['questions']
    displayed = previous.get('displayedQuestion', prior_questions[0] if prior_questions else None)
    focus = canonical_field(displayed.get('field', '')) if isinstance(displayed, dict) and not previous.get('unsupportedTerms') else None
    answer = payload['message'].strip().rstrip('\u3002.').strip()
    answer_unit = question_unit(displayed)
    # Once the agreement is priced in one currency, a bare number answering an amount
    # question is in that currency ("800" after "$2,400 total").
    priced = [r['currency'] for r in previous.get('exchangeRates', []) if isinstance(r, dict)]
    if (answer_unit is None and len(priced) == 1 and focus
            and (focus == 'totalAmountWei' or re.fullmatch(r'milestones\.\d+\.amountWei', focus))):
        answer_unit = priced[0]
    resolved = resolved_question_fields(terms, payload['message'])
    pending = [q for q in previous.get('questions', [])
               if q['field'] != REVISION_FIELD and q['field'] not in resolved]
    def ask(field, question):
        existing = next((q for q in questions if q['field'] == field), None)
        if existing:
            return
        questions.append({'field': field, 'question': question})

    # A missing title is not worth a question: the user can rename the agreement on review.
    name = shorten(terms['name']) or old.get('name') or 'Service agreement'
    draft = dict(schemaVersion=1, projectId=old.get('projectId') or str(uuid4()),
                 specVersion=old.get('specVersion', 1), name=name,
                 approvalRole='client', refundPolicy='none', deadline=None)
    for field, role in [('clientWallet', 'client'), ('developerWallet', 'provider')]:
        wallet = terms[field]
        known = isinstance(wallet, str) and (wallet == old.get(field) or wallet_in(wallet, sources))
        if not known or not re.fullmatch(r'0x[0-9a-fA-F]{40}', wallet) or int(wallet, 16) == 0:
            wallet = None
            ask(field, f'What is the {role} wallet address?')
        draft[field] = wallet
    if draft['clientWallet'] and draft['clientWallet'].lower() == (draft['developerWallet'] or '').lower():
        draft['developerWallet'] = None
        ask('developerWallet', 'Which distinct wallet belongs to the provider?')

    old_amounts = {f"{n} wei" for n in [old.get('totalAmountWei')] +
                   [m['amountWei'] for m in old.get('milestones', [])] if n}
    total_unit = established_unit(payload, old.get('totalAmountWei'))
    if focus == 'totalAmountWei' and NUMBER.fullmatch(answer):
        total_unit = answer_unit
    total_quote = answer if focus == 'totalAmountWei' and NUMBER.fullmatch(answer) and answer_unit else terms['total']
    total = value_of(total_quote, sources, old_amounts, unit=total_unit)
    if not payment_message and old.get('totalAmountWei'):
        total = old['totalAmountWei']
    if total is None and repeats_stored_total(total_quote, old.get('totalAmountWei'), total_unit):
        total = old['totalAmountWei']
    if total_quote is None and old.get('totalAmountWei'):
        total = old['totalAmountWei']
    if total_quote is not None and total is None:
        ask('totalAmountWei', 'Please state the exact total in ETH or wei.')
    unit = established_unit(payload, total, total_quote)
    if unit is None and converted(total_quote):
        unit = currency.parse(total_quote)[0]  # "$2,400 total, 800 now": the 800 is dollars too.
    rows = terms['milestones']
    if not isinstance(rows, list):
        raise ValueError('Expected a list of milestones.')
    rows = [dict(row) for row in rows]
    if len(rows) > 5:
        unsupported.append(FIVE_LIMIT)
        rows = []
    milestones = []
    row_units = []
    old_rows = {m['id']: m for m in old.get('milestones', [])}
    titles = [title_key(shorten(row['title']) or '') for row in rows]
    same_schedule = (titles == [title_key(m['title']) for m in old.get('milestones', [])]
                     and len(titles) == len(set(titles)))
    for index, row in enumerate(rows, 1):
        row_unit = unit
        if focus == f'milestones.{index}.amountWei' and NUMBER.fullmatch(answer):
            row_unit = answer_unit
            if row_unit:
                row['amount'] = answer
        row_units.append(row_unit)
        amount = value_of(row['amount'], sources, old_amounts, total, row_unit)
        field = f'milestones.{index}.amountWei'
        stored = old_rows.get(index, {}).get('amountWei')
        if stored and same_schedule and not payment_message:
            # The verified amount stands: this message has no payment terms to change it.
            amount = stored
        elif (amount is None and stored and same_schedule and changed_fields is not None
                and field not in changed_fields and field not in protected_fields
                and (row['amount'] is None or repeats_stored_total(row['amount'], stored, row_unit))):
            # The old accepted value remains the evidence. A renamed/reordered stage or any
            # current price change/conflict cannot use this retention path.
            amount = stored
        if not row['title']:
            ask(f'milestones.{index}.title', f'What deliverable must be accepted for milestone {index}?')
        milestones.append(dict(id=index, title=shorten(row['title']) or f'Milestone {index}', amountWei=amount))
    # "支付至合同价的97%": a running total, so this payment is what it adds to the earlier ones.
    cumulative = fill_cumulative_amounts(rows, milestones, total, sources)
    # "Half now and the rest on delivery": shares of the agreed total need no exact figure from the user.
    natural = fill_natural_amounts(rows, milestones, total, sources) | cumulative
    # Figures the model worked out ("whatever is left", "30% of", a sum): kept only after the
    # program redoes the arithmetic from the user's own figures.
    had_total = total
    total, derived = derive_stated_arithmetic(rows, milestones, total, total_quote, sources, protected_fields)
    natural |= derived
    if total and not had_total:
        questions = [q for q in questions if q['field'] != 'totalAmountWei']
    for milestone in milestones:
        if not milestone['amountWei']:
            ask(f'milestones.{milestone["id"]}.amountWei', f'What exact amount is payable for milestone {milestone["id"]}?')
    if not rows:
        ask('milestones', 'What deliverables should the client accept, in payment order?')
    if milestones and all(m['amountWei'] for m in milestones):
        calculated = sum(int(m['amountWei']) for m in milestones)
        if calculated > MAX_UINT:
            raise ValueError('Milestone sum exceeds uint256.')
        rounded = natural or converted(total_quote) or any(converted(row['amount']) for row in rows)
        if total and rounded and abs(int(total) - calculated) <= currency.STEP * len(milestones):
            # Converted or shared amounts are rounded to 6 decimals; the contract holds their exact sum.
            total = str(calculated)
        if total and int(total) != calculated:
            ask('totalAmountWei', 'The milestone amounts and stated total differ. Which should change?')
            total = None
        elif total_quote is None:
            total = str(calculated)
    # Only a single, direct answer to the previous primary question may bypass missing model
    # resolution metadata. A candidate mentioned in a longer message is not a resolution.
    deterministic = set()
    current_sources = [payload['message']]
    def direct_answer(field, quote):
        return focus == field and isinstance(quote, str) and answer == quote.strip()
    conflicts = {canonical_field(q['field']) for q in terms['questions'] if q.get('kind') == 'conflict'}
    named = {w.lower() for w in WALLET.findall(payload['message'])}
    only_draft_wallets = bool(named) and named <= {(draft[f] or '').lower() for f in ('clientWallet', 'developerWallet')}
    for field in ('clientWallet', 'developerWallet'):
        # A new wallet written verbatim answers its question when the message names no other
        # address (no competing candidate) and the model reports no conflict.
        if (old.get(field) is None and draft[field] and wallet_in(draft[field], current_sources)
                and (direct_answer(field, draft[field]) or (only_draft_wallets and field not in conflicts))):
            deterministic.add(field)
    if (old.get('totalAmountWei') is None and total and direct_answer('totalAmountWei', total_quote)
            and value_of(total_quote, current_sources, set(), unit=answer_unit) == total):
        deterministic.add('totalAmountWei')
    for index, (row, milestone) in enumerate(zip(rows, milestones), 1):
        if (old_rows.get(index, {}).get('amountWei') is None and milestone['amountWei']
                and direct_answer(f'milestones.{index}.amountWei', row['amount'])
                and value_of(row['amount'], current_sources, set(), total, row_units[index - 1]) == milestone['amountWei']):
            deterministic.add(f'milestones.{index}.amountWei')
    disputed = {canonical_field(q['field']) for q in terms['questions'] if q.get('kind') != 'missing'}
    restated = complete_schedule(payload['message'], rows, milestones, row_units, total, disputed, total_quote)
    if restated:
        # The newest message states the whole schedule itself, so it answers every open amount
        # question, including a total the model could only quote in another currency.
        deterministic |= restated
        if 'totalAmountWei' in restated:
            total = str(sum(int(m['amountWei']) for m in milestones))
    if old.get('milestones') and len(rows) != len(old['milestones']):
        # Numbered questions about the previous schedule no longer point at the same stage.
        # Missing amounts are asked again below; the model re-raises any doubt that still applies.
        pending = [q for q in pending if not re.match(r'milestones\.\d+\.', q['field'])]
    questions = [q for q in questions if q['field'] not in deterministic]
    pending = [q for q in pending if q['field'] not in deterministic]
    for question in pending:
        if question['field'] in missing_fields and not missing_question(question['field'], question['question']):
            # Reclassifying an unanswered conflict as missing must not erase its evidence or
            # turn it into an automatically removable missing-value prompt on the next turn.
            questions = [q for q in questions if q['field'] != question['field']]
        ask(question['field'], question['question'])
    supported_values = {f'milestones.{m["id"]}.amountWei' for m in milestones if m['amountWei']}
    if total:
        supported_values.add('totalAmountWei')
    if rows and all(row['title'] and any(title_key(row['title']) in title_key(source) for source in sources) for row in rows):
        supported_values.add('milestones')
    previous_missing = {q['field'] for q in prior_questions if missing_question(q['field'], q['question'])}
    previous_protected = {q['field'] for q in prior_questions if not missing_question(q['field'], q['question'])}
    previous_protected -= resolved | deterministic
    questions = [q for q in questions if not (q['field'] in supported_values and q['field'] not in protected_fields | previous_protected
        and (q['field'] in missing_fields or (q['field'] in previous_missing | resolved
                                             and missing_question(q['field'], q['question']))))]
    deterministic |= {f'milestones.{mid}.amountWei' for mid in natural}
    questions = [q for q in questions if q['field'] not in deterministic]
    if not payment_message:
        # New amount doubts raised on a message without payment terms are not evidence;
        # questions still open from earlier turns remain.
        open_fields = {q['field'] for q in pending}
        questions = [q for q in questions if q['field'] in open_fields or q['field'] not in supported_values
                     or not (q['field'] == 'totalAmountWei' or re.fullmatch(r'milestones\.\d+\.amountWei', q['field']))]
    if any(q['field'] == 'totalAmountWei' for q in questions):
        total = None
    if not total:
        ask('totalAmountWei', 'What is the total escrow amount in ETH or wei?')
    # A follow-up about a wallet must not accidentally discard a refund condition.
    # The caller supplies the previous result in the assistant history (as chat does).
    withdrawals = terms['withdrawals']
    for condition in previous.get('unsupportedTerms', []):
        removal = next((item['userQuote'] for item in withdrawals
                        if item['condition'] == condition), None)
        if not isinstance(removal, str) or not removal.strip() or removal not in payload['message']:
            if condition not in unsupported:
                unsupported.append(condition)
    # Conditions the contract cannot enforce do not stop the user: they stay in the written
    # agreement and the review page lists them. Only a schedule the contract cannot hold at all
    # (too many payments, or money to anyone but one provider) still needs an answer.
    blocking = [t for t in (terms.get('blockingTerms') or []) if isinstance(t, str)]
    still_blocking = [t for t in unsupported if t == FIVE_LIMIT or any(same_term(t, b) for b in blocking)]
    removed = {item.get('condition') for item in withdrawals if isinstance(item, dict)
               and isinstance(item.get('userQuote'), str) and item['userQuote'].strip()
               and item['userQuote'] in payload['message']}
    not_enforced = [t for t in previous.get('notEnforced', []) if isinstance(t, str) and t not in removed]
    for term in unsupported:
        if term not in still_blocking and not any(same_term(term, kept) for kept in not_enforced):
            not_enforced.append(term)
    unsupported = still_blocking
    questions = [q for q in questions if q['field'] not in REVISION_FIELDS]
    note, settled = revision_note(payload['message'], previous, terms)
    if settled:
        not_enforced = [t for t in not_enforced if not t.startswith(REVISION_NOTE)]
    elif note and not any(t.startswith(REVISION_NOTE) for t in not_enforced):
        not_enforced.append(note)
    # v2: a deemed acceptance with a stated time becomes the contract's review period.
    period, limit, unread = review_terms(terms, payload['message'], sources, old)
    if period:
        draft.update(reviewPeriodSeconds=period, changeRequestLimit=limit)
        not_enforced = [t for t in not_enforced if not DEEMED.search(t)]
    elif unread and not any(same_term(unread, t) for t in not_enforced):
        not_enforced.append(unread)
    draft.update(milestones=milestones, totalAmountWei=total)
    if old and draft != old:
        draft['specVersion'] += 1
    status = 'unsupported' if unsupported else ('needsClarification' if questions else 'readyForConfirmation')
    notes = terms['separateTerms'] if isinstance(terms['separateTerms'], list) else []
    # Only exact quotes of the parties are kept; paraphrases are not evidence and are dropped.
    notes = [note for note in notes if isinstance(note, str) and note.strip() and any(note in s for s in sources)]
    result = dict(status=status, draftSpec=draft, questions=questions, unsupportedTerms=unsupported)
    if not_enforced:
        result['notEnforced'] = not_enforced
    return validate('ClarifyResult', result), notes


def clarify(payload, extractor=extract):
    result, notes = draft_agreement(payload, extractor)
    return validate('ClarifyResult', dict(result, separateTerms=notes))
