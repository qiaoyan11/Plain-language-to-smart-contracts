// Agent 1 fine-tuning data: the fixed request plans, the code check on a written request, and
// the training files built only from conversations that reached the known answer. No model call.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { plan, checkRequest, numbersIn, firstMessage, SIZES } = require('../scripts/agent1-finetune.cjs');

const ROOT = path.resolve(__dirname, '..');

test('request plans are the same on every machine, add up to the total, and differ between splits', () => {
  assert.deepEqual(plan('train', 7), plan('train', 7));
  assert.notDeepEqual(plan('train', 0), plan('test', 0));
  for (const split of Object.keys(SIZES)) for (let i = 0; i < SIZES[split]; i++) {
    const p = plan(split, i);
    const sum = p.payments.reduce((s, m) => s + Number(m.amount), 0);
    assert.ok(Math.abs(sum - Number(p.total)) < 1e-9, `${p.id} adds up`);
    assert.ok(p.payments.length >= 1 && p.payments.length <= 4);
  }
});

test('an amount followed by a word starting with k or w is not multiplied', () => {
  assert.deepEqual(numbersIn('£7,500 when the homepage is live'), [7500]);
  assert.deepEqual(numbersIn('$800 was agreed, $1,200 kept back'), [800, 1200]);
  assert.deepEqual(numbersIn('$1.2k at launch, 3万 upfront, 1.5w 尾款, 2千 deposit'), [1200, 30000, 15000, 2000]);
});

const base = { id: 'x', currency: 'USD', total: '2400', reviewPeriodDays: null, totalStated: true };
test('a written request is kept only when its quotes state every payment as planned', () => {
  const amounts = { ...base, mode: 'amounts', payments: [{ title: 'Design', amount: '1200', share: 50, stated: 'amount' }, { title: 'Launch', amount: '1200', share: 50, stated: 'amount' }] };
  const good = { message: 'Need a new site for my bakery, $2,400 all in. $1,200 once I approve the design and $1.2k when it goes live.', followUp: null,
    quotes: { total: '$2,400 all in', payments: ['$1,200 once I approve the design', '$1.2k when it goes live'], review: null } };
  assert.equal(checkRequest(amounts, good).ok, true);
  assert.match(checkRequest(amounts, { ...good, quotes: { ...good.quotes, payments: ['$1,200 once I approve the design', 'when it goes live'] } }).problems.join(), /lacks 1200/);
  assert.match(checkRequest(amounts, { ...good, quotes: { ...good.quotes, total: 'about 2400 total' } }).problems.join(), /total not quoted/);

  const rest = { ...base, currency: 'CNY', total: '38000', mode: 'rest', payments: [{ title: '开工', amount: '11400', share: 30, stated: 'percent' }, { title: '完工', amount: '26600', share: 70, stated: 'rest' }] };
  const zh = { message: '厨房翻新师傅报价3.8万，开工先付30%，完工验收后付剩下的。', followUp: null, quotes: { total: '报价3.8万', payments: ['开工先付30%', '完工验收后付剩下的'], review: null } };
  assert.equal(checkRequest(rest, zh).ok, true, checkRequest(rest, zh).problems.join());

  const missing = { ...base, mode: 'missing-total', payments: [{ title: 'Design', amount: '1200', share: 50, stated: 'percent' }, { title: 'Launch', amount: '1200', share: 50, stated: 'percent' }] };
  const vague = { message: 'Hiring someone for my site. Half when I sign off the design, the other half at launch.', followUp: 'It is $2,400 in total.',
    quotes: { total: '$2,400 in total', payments: ['Half when I sign off the design', 'the other half at launch'], review: null } };
  assert.equal(checkRequest(missing, vague).ok, true, checkRequest(missing, vague).problems.join());
  assert.deepEqual(checkRequest(missing, vague).messages, [vague.message, vague.followUp]);
  assert.match(checkRequest(missing, { ...vague, message: vague.message + ' Budget is $2,400.' }).problems.join(), /must leave out/);
  assert.match(checkRequest(missing, { ...vague, message: vague.message + ' I need 5 days to check each delivery, within 5 days.' }).problems.join(), /review period/);
  assert.match(checkRequest({ ...amounts, reviewPeriodDays: 7 }, good).problems.join(), /review rule/);
  assert.match(checkRequest(amounts, { ...good, message: good.message + ' Put it in escrow.' }).problems.join(), /escrow/);
});

test('a recorded call belongs to the conversation of its first user message', () => {
  assert.equal(firstMessage([{ role: 'system', content: 's' }, { role: 'user', content: JSON.stringify({ message: 'Logo, $500', draftSpec: null }) }]), 'Logo, $500');
  assert.equal(firstMessage([{ role: 'system', content: 's' }, { role: 'user', content: 'Logo, half now' }, { role: 'assistant', content: '{}' },
    { role: 'user', content: JSON.stringify({ message: '$500 total', draftSpec: {} }) }]), 'Logo, half now');
});

test('training files keep only conversations that reached the known answer, and refuse a scored request', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent1-ft-'));
  const work = path.join(tmp, 'work'), requests = path.join(tmp, 'requests'), cases = path.join(tmp, 'cases');
  for (const d of [work, requests, cases]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cases/rates.json'), path.join(cases, 'rates.json'));
  fs.writeFileSync(path.join(requests, 'test.json'), JSON.stringify([{ id: 't', messages: ['A scored request about a $900 logo.'] }]));
  const call = (first, reply, later) => JSON.stringify({ model: 'teacher', reply, messages: [{ role: 'system', content: 'instructions' },
    ...(later ? [{ role: 'user', content: first }, { role: 'assistant', content: '{}' }, { role: 'user', content: JSON.stringify({ message: later, draftSpec: {} }) }]
      : [{ role: 'user', content: JSON.stringify({ message: first, draftSpec: null }) }])] });
  const write = lines => fs.writeFileSync(path.join(work, 'calls-train.jsonl'), lines.join('\n') + '\n');
  write([call('Website, half now half at launch.', '{"a":1}'), call('Website, half now half at launch.', '{"a":2}', '$3,000 total'), call('A wrong one, $10.', '{"b":1}')]);
  fs.writeFileSync(path.join(work, 'conversations-train.json'), JSON.stringify({ results: [
    { id: 'r1', first: 'Website, half now  half at launch.', passed: true, turns: 2 }, { id: 'r2', first: 'A wrong one, $10.', passed: false, turns: 1 }] }));
  const run = () => new Promise(resolve => execFile(process.execPath, [path.join(ROOT, 'scripts/agent1-finetune.cjs'), 'dataset'],
    { cwd: ROOT, env: { ...process.env, AGENT1_FT_DIR: work, AGENT1_FT_REQUESTS: requests, ACCORD_CASES_DIR: cases } },
    (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr })));
  let result = await run();
  assert.equal(result.code, 0, result.stderr);
  const rows = fs.readFileSync(path.join(work, 'train.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(r => r.messages.at(-1)), [{ role: 'assistant', content: '{"a":1}' }, { role: 'assistant', content: '{"a":2}' }]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(work, 'stats.json'), 'utf8')).train.callsLeftOut, 1);
  write([call('A scored request about a $900 logo.', '{"c":1}')]);
  result = await run();
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /come from a scored request/);
  fs.rmSync(tmp, { recursive: true, force: true });
});
