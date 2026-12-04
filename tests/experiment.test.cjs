// The A/B/C runner end to end with a fake OpenAI-compatible Agent 2 model on loopback: its first
// answer pays a milestone twice, and its repair answer is correct. The real validator and a small
// scoring suite run, so A, B and C take their real paths without a paid model call.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'experiment-test-'));
const good = fs.readFileSync(path.join(ROOT, 'contracts/MilestoneEscrow.sol'), 'utf8').replace('contract MilestoneEscrow ', 'contract GeneratedMilestoneEscrow ');
const broken = good.replace('if (!funded || id != nextMilestone) revert InvalidState();', 'if (!funded || id > nextMilestone) revert InvalidState();');
let server, calls = [];

test.before(async () => {
  server = http.createServer((req, res) => {
    // Agent 2 first asks an OpenAI-compatible server for its models (and context length).
    if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"data":[]}'); }
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const user = JSON.parse(body).messages.at(-1).content, repair = user.includes('Repair the previous source');
      calls.push(repair ? 'repair' : 'first');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'fake', model: 'fake-coder', usage: { prompt_tokens: 100, completion_tokens: 200 },
        choices: [{ message: { content: JSON.stringify({ source: repair ? good : broken }) }, finish_reason: 'stop' }] }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const cases = path.join(tmp, 'cases'), suite = path.join(tmp, 'suite');
  fs.mkdirSync(path.join(cases, 'bakery-site'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cases/rates.json'), path.join(cases, 'rates.json'));
  const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cases/_example/case.json'), 'utf8'));
  fs.writeFileSync(path.join(cases, 'bakery-site/case.json'), JSON.stringify({ ...example, id: 'bakery-site' }));
  fs.copyFileSync(path.join(ROOT, 'data/cases/_example/agreement.md'), path.join(cases, 'bakery-site/agreement.md'));
  fs.mkdirSync(suite);
  fs.copyFileSync(path.join(ROOT, 'scoring/suite/_example.cjs'), path.join(suite, 'basic.cjs'));
  fs.writeFileSync(path.join(suite, 'order.cjs'), `module.exports = [{ id: 'no-second-payment', priority: 'critical', async run(t) {
    const escrow = await t.deploy(); await t.send(escrow.deposit({ value: t.total }));
    await t.send(t.as(escrow, t.client).acceptMilestone(1));
    await t.expectReject(() => t.as(escrow, t.client).acceptMilestone(1)); } }];`);
  Object.assign(process.env, { ACCORD_CASES_DIR: cases, ACCORD_SCORING_DIR: suite, ACCORD_EXPERIMENTS_DIR: path.join(tmp, 'experiments'),
    AGENT2_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, AGENT2_MODEL: 'fake-coder' });
});
test.after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('A, B and C run from the same gold rules and only C repairs from failed clause tests', { timeout: 600000 }, async () => {
  const { run } = require('../scripts/experiment.cjs');
  await run({ name: 'trial', split: 'development', settings: 'A,B,C', runs: '1', 'max-repairs': '3', jobs: '1' });
  const dir = path.join(tmp, 'experiments/trial');
  const rows = fs.readFileSync(path.join(dir, 'results.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const by = Object.fromEntries(rows.map(r => [r.setting, r]));
  assert.equal(rows.length, 3);
  assert.equal(by.A.status, 'failed'); assert.equal(by.A.repairs, 0);
  assert.equal(by.B.status, 'failed'); assert.equal(by.B.repairs, 0); // compiler and Slither had nothing to fix
  assert.equal(by.C.status, 'validated'); assert.equal(by.C.repairs, 1);
  for (const r of rows) { assert.equal(r.compiled, true); assert.equal(r.deployed, true); assert.equal(r.model, 'fake-coder'); }
  assert.equal(by.A.scoring.passed, by.A.scoring.total - 1); // the broken contract pays twice
  assert.equal(by.A.scoring.criticalFailed, 1);
  assert.equal(by.C.scoring.passed, by.C.scoring.total);
  assert.ok(by.A.first.devClauses.passed < by.A.first.devClauses.total);
  const summary = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8'));
  assert.equal(summary.settings.C.scorePassRate, 1);
  assert.ok(summary.settings.A.scorePassRate < 1);
  assert.equal(summary.comparisons['C vs A'].wins, 1);
  assert.match(fs.readFileSync(path.join(dir, 'summary.md'), 'utf8'), /Final scoring pass rate/);
  assert.deepEqual(calls, ['first', 'first', 'first', 'repair']);

  // A second run records nothing new; a different model under the same name is refused.
  await run({ name: 'trial', split: 'development', settings: 'A,B,C', runs: '1', 'max-repairs': '3', jobs: '1' });
  assert.equal(fs.readFileSync(path.join(dir, 'results.jsonl'), 'utf8').trim().split('\n').length, 3);
  process.env.AGENT2_MODEL = 'other';
  await assert.rejects(run({ name: 'trial', split: 'development', settings: 'A,B,C', runs: '1', 'max-repairs': '3', jobs: '1' }), /different model/);
  process.env.AGENT2_MODEL = 'fake-coder';
});

test('the final split is refused until it is frozen', async () => {
  const { run } = require('../scripts/experiment.cjs');
  await assert.rejects(run({ name: 'final-try', split: 'final', settings: 'A', runs: '1', 'max-repairs': '3', jobs: '1' }), /No final cases|not frozen/);
});
