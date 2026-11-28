// The Agent 1 case scorer against a stand-in for the app's draft API: it answers the question from
// the answer sheet, compares the rules with the gold rules, and writes the summary.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
test('scores a case that needs one answered question', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-cases-'));
  const cases = path.join(tmp, 'cases');
  fs.mkdirSync(path.join(cases, 'bakery-site'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cases/rates.json'), path.join(cases, 'rates.json'));
  const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cases/_example/case.json'), 'utf8'));
  fs.writeFileSync(path.join(cases, 'bakery-site/case.json'), JSON.stringify({ ...example, id: 'bakery-site',
    answers: { ...example.answers, developerWallet: 'The developer wallet is 0x70997970C51812dc3A010C7d8a1f6c1F4E0F61B2.' } }));
  fs.copyFileSync(path.join(ROOT, 'data/cases/_example/agreement.md'), path.join(cases, 'bakery-site/agreement.md'));
  const heard = [];
  let revision = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const send = data => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
      if (req.url === '/api/drafts/context') return send({ clarificationEnabled: true });
      if (req.url === '/api/drafts') return send({ id: 'd1', revision });
      if (req.url.endsWith('/discard')) return send({ discarded: true });
      heard.push(JSON.parse(body).message);
      revision++;
      const ready = heard.length > 1;
      send({ id: 'd1', revision, settledTerms: ['Refund of prepaid fees on early termination'], result: {
        status: ready ? 'readyForConfirmation' : 'needsClarification', unsupportedTerms: [],
        questions: ready ? [] : [{ field: 'developerWallet', question: 'Which wallet does the developer use?' }],
        exchangeRates: [{ currency: 'USD', unitsPerEth: '3000' }],
        draftSpec: { milestones: [{ amountWei: '240000000000000000' }, { amountWei: '560000000000000000' }], totalAmountWei: '800000000000000000' } } });
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = { ...process.env, ACCORD_CASES_DIR: cases, ACCORD_EXPERIMENTS_DIR: path.join(tmp, 'out'), LOCAL_API_URL: `http://127.0.0.1:${server.address().port}` };
  const out = await new Promise((resolve, reject) => execFile(process.execPath, [path.join(ROOT, 'scripts/eval-cases.cjs'), '--name', 'trial'],
    { env, cwd: ROOT }, (error, stdout, stderr) => error ? reject(new Error(stderr || stdout)) : resolve(stdout)));
  server.close();
  assert.match(heard[0], /bakery/);
  assert.equal(heard[1], 'The developer wallet is 0x70997970C51812dc3A010C7d8a1f6c1F4E0F61B2.');
  assert.match(out, /ok {4}bakery-site\.1 2 turn\(s\)/);
  assert.match(fs.readFileSync(path.join(tmp, 'out/trial/summary.md'), 'utf8'), /Rules fully correct: 100\.0% of 1 run/);
  fs.rmSync(tmp, { recursive: true, force: true });
});
