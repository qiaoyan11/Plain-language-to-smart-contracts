// The Sepolia runner against a local JSON-RPC node (Hardhat, chain 31337, allowed only here) and a
// fake OpenAI-compatible Agent 3 model on loopback, so no paid call and no public network is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { JsonRpcProvider, Wallet, Transaction, parseEther } = require('ethers');
const S = require('../backend/sepolia.cjs');
const { runEscrow, loadContract } = require('../scripts/sepolia.cjs');

const ROOT = path.resolve(__dirname, '..');
const quiet = () => {};
let node, url, keys, provider, model, journalDir;

function startNode() {
  const port = 18600 + Math.floor(Math.random() * 300);
  const child = spawn(process.execPath, [path.join(ROOT, 'node_modules/hardhat/internal/cli/bootstrap.js'), 'node',
    '--port', String(port), '--hostname', '127.0.0.1'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`Hardhat node did not start:\n${out}`)), 60000);
    child.stdout.on('data', chunk => {
      out += chunk;
      const found = [...out.matchAll(/Private Key: (0x[0-9a-fA-F]{64})/g)].map(m => m[1]);
      if (out.includes('Started HTTP') && found.length >= 3) {
        clearTimeout(timer);
        resolve({ child, url: `http://127.0.0.1:${port}`, keys: found });
      }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`Hardhat node exited (${code}):\n${out}`)); });
  });
}

// Classifies the step sentences the runner sends; stands in for a served fine-tuned model.
function startModel() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const text = JSON.parse(body).messages.at(-1).content;
      seen.push(text);
      const number = Number((text.match(/[Mm]ilestone (\d+)/) ?? [])[1]) || null;
      const kind = /deposit the full amount/i.test(text) ? 'deposit' : /is delivered/i.test(text) ? 'submitDelivery'
        : /I approve milestone/i.test(text) ? 'acceptMilestone' : 'unclear';
      const content = JSON.stringify({ kind, milestoneId: kind === 'deposit' ? null : number, language: 'en' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'fake', model: 'fake-agent3', choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }));
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port })));
}

const settings = (overrides = {}) => ({ rpcUrl: url, clientKey: keys[0], providerKey: keys[1], maxTotalWei: parseEther('0.02'), pollingMs: 50,
  envFile: path.join(journalDir, 'no.env'), ...overrides });
const run = (options = {}) => runEscrow({ settings: settings(options.settings), contract: options.contract ?? loadContract({ reference: true }),
  yes: true, journalDir, allowChainId: 31337, log: quiet, ...options, ...(options.settings ? { settings: settings(options.settings) } : {}) });

test.before(async () => {
  ({ child: node, url, keys } = await startNode());
  provider = new JsonRpcProvider(url, 31337, { staticNetwork: true });
  model = await startModel();
  journalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sepolia-test-'));
});
test.after(() => { provider?.destroy(); model?.server.close(); node?.kill(); fs.rmSync(journalDir, { recursive: true, force: true }); });

test('refuses any network that is not Sepolia', async () => {
  await assert.rejects(S.connect(settings()), /not Sepolia \(11155111\)\. Nothing was sent/);
});

test('refuses a missing endpoint or key before anything is sent', async () => {
  await assert.rejects(S.connect(settings({ rpcUrl: '' })), /Add SEPOLIA_RPC_URL/);
  await assert.rejects(S.connect(settings({ clientKey: '0x1234' })), /SEPOLIA_CLIENT_KEY is missing or malformed/);
});

test('an endpoint that refuses the request is reported with its own message and the key hidden', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'ETH_SEPOLIA is not enabled for this app' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/v2/secretkey123456`;
  try {
    await assert.rejects(S.connect(settings({ rpcUrl: endpoint })), error => {
      assert.match(error.message, /HTTP 403: ETH_SEPOLIA is not enabled for this app/);
      assert.doesNotMatch(error.message, /secretkey123456/);
      return true;
    });
  } finally { await new Promise(resolve => server.close(resolve)); }
  await assert.rejects(S.connect(settings({ rpcUrl: endpoint })), /no answer: ECONNREFUSED/);
});

test('refuses an agreement above the spending limit', async () => {
  await assert.rejects(run({ label: 'too-much', settings: { maxTotalWei: parseEther('0.0005') } }), /above SEPOLIA_MAX_TOTAL_ETH/);
});

test('deploys, deposits and pays each milestone once; a rerun sends nothing', async () => {
  const developer = new Wallet(keys[1]).address, client = new Wallet(keys[0]).address;
  const before = await provider.getBalance(developer);
  const first = await run({ label: 'v1' });
  assert.equal(first.snapshot.funded, true);
  assert.deepEqual(first.snapshot.milestones.map(m => m.paid), [true, true]);
  assert.equal(first.snapshot.escrowBalanceWei, '0');
  assert.equal(await provider.getBalance(developer) - before, parseEther('0.001'));
  const journal = JSON.parse(fs.readFileSync(first.journalFile, 'utf8'));
  assert.deepEqual(Object.keys(journal.steps), ['deploy', 'deposit', 'accept-1', 'accept-2']);
  assert.ok(Object.values(journal.steps).every(step => step.status === 1 && /^0x[0-9a-f]{64}$/.test(step.hash)));
  assert.match(fs.readFileSync(first.evidenceFile, 'utf8'), /Milestone 2 \(0\.0007 test ETH\): paid/);

  const nonce = await provider.getTransactionCount(client);
  const again = await run({ label: 'v1' });
  assert.equal(again.contractAddress, first.contractAddress);
  assert.equal(await provider.getTransactionCount(client), nonce);
});

test('a signed transaction that never reached the network is sent as the same transaction', async () => {
  let asked = 0;
  const stopped = await run({ label: 'resume', yes: false, confirm: async () => ++asked === 1 });
  assert.equal(stopped.stopped, true); // deployed, then the user declined the deposit
  const journal = JSON.parse(fs.readFileSync(stopped.journalFile, 'utf8'));
  const contract = loadContract({ reference: true });
  const signer = new Wallet(keys[0], provider);
  const request = await signer.populateTransaction(await S.actionRequest({ provider }, journal.steps.deploy.contractAddress,
    contract.artifact.abi, 'deposit', null, parseEther('0.001')));
  const raw = await signer.signTransaction(request), hash = Transaction.from(raw).hash;
  const open = S.openJournal(stopped.journalFile, { chainId: 31337, bytecodeHash: S.bytecodeHash(contract.artifact.bytecode),
    client: signer.address, provider: new Wallet(keys[1]).address });
  open.set('deposit', { hash, nonce: request.nonce, from: signer.address, raw, signedAt: new Date().toISOString() });

  const done = await run({ label: 'resume' });
  const after = JSON.parse(fs.readFileSync(done.journalFile, 'utf8'));
  assert.equal(after.steps.deposit.hash, hash);
  assert.equal(after.steps.deposit.status, 1);
  assert.equal(done.snapshot.escrowBalanceWei, '0');
});

test('a nonce used by another transaction retires the step; the next run checks the contract and continues', async () => {
  let asked = 0;
  const stopped = await run({ label: 'replaced', yes: false, confirm: async () => ++asked === 1 });
  const contract = loadContract({ reference: true });
  const signer = new Wallet(keys[0], provider);
  const request = await signer.populateTransaction(await S.actionRequest({ provider }, JSON.parse(fs.readFileSync(stopped.journalFile, 'utf8'))
    .steps.deploy.contractAddress, contract.artifact.abi, 'deposit', null, parseEther('0.001')));
  const raw = await signer.signTransaction(request);
  S.openJournal(stopped.journalFile, { chainId: 31337, bytecodeHash: S.bytecodeHash(contract.artifact.bytecode),
    client: signer.address, provider: new Wallet(keys[1]).address })
    .set('deposit', { hash: Transaction.from(raw).hash, nonce: request.nonce, from: signer.address, raw, signedAt: new Date().toISOString() });
  await (await signer.sendTransaction({ to: signer.address, value: 1n, nonce: request.nonce })).wait(); // takes the nonce

  await assert.rejects(run({ label: 'replaced' }), /was replaced\. Run the same command again/);
  const done = await run({ label: 'replaced' });
  const journal = JSON.parse(fs.readFileSync(done.journalFile, 'utf8'));
  assert.equal(journal.replaced.length, 1);
  assert.equal(done.snapshot.funded, true);
  assert.deepEqual(done.snapshot.milestones.map(m => m.paid), [true, true]);
});

test('v2: Agent 3 plans each step, the provider delivers with gas from the client, and the client approves', async () => {
  const fresh = Wallet.createRandom(); // an empty provider wallet: the runner sends it gas first
  const saved = { ...process.env };
  Object.assign(process.env, { AGENT3_MODE: 'live', AGENT3_BASE_URL: `http://127.0.0.1:${model.port}/v1`, AGENT3_MODEL: 'fake-agent3' });
  try {
    const result = await run({ label: 'v2-agent3', agent3: true, contract: loadContract({ reference: true, review: true }),
      settings: { providerKey: fresh.privateKey } });
    assert.deepEqual(result.snapshot.milestones.map(m => m.paid), [true, true]);
    const journal = JSON.parse(fs.readFileSync(result.journalFile, 'utf8'));
    assert.deepEqual(Object.keys(journal.steps), ['deploy', 'deposit', 'fund-provider', 'deliver-1', 'accept-1', 'deliver-2', 'accept-2']);
    assert.equal(model.seen.length, 5);
  } finally { process.env = saved; }
});

test('a plan Agent 3 did not make is recorded and nothing is sent', async () => {
  const saved = { ...process.env };
  Object.assign(process.env, { AGENT3_MODE: 'stub' }); // the stub always answers "blocked"
  try {
    const client = new Wallet(keys[0]).address;
    await run({ label: 'v1-stub' }); // deployed and finished without Agent 3
    const fresh = await run({ label: 'v1-stub-agent3', yes: false, confirm: async () => true, agent3: true })
      .then(() => null, error => error);
    assert.match(fresh?.message ?? '', /Agent 3 did not plan deposit/);
    const journal = JSON.parse(fs.readFileSync(path.join(journalDir, 'v1-stub-agent3', 'journal.json'), 'utf8'));
    assert.equal(journal.agentMismatches.length, 1);
    assert.equal(journal.steps.deposit, undefined);
    assert.ok(await provider.getTransactionCount(client) > 0);
  } finally { process.env = saved; }
});

test('setup adds two different test wallets to .env once and keeps other settings', () => {
  const envFile = path.join(journalDir, 'setup.env');
  fs.writeFileSync(envFile, 'OPENAI_API_KEY=keep-me\nSEPOLIA_RPC_URL="http://127.0.0.1:1"');
  const added = S.createWallets(S.readSettings({ env: {}, envFile }));
  assert.deepEqual(added, ['SEPOLIA_CLIENT_KEY', 'SEPOLIA_PROVIDER_KEY']);
  const values = S.readEnvFile(envFile);
  assert.equal(values.OPENAI_API_KEY, 'keep-me');
  assert.equal(values.SEPOLIA_RPC_URL, 'http://127.0.0.1:1');
  assert.match(values.SEPOLIA_CLIENT_KEY, /^0x[0-9a-f]{64}$/);
  assert.notEqual(values.SEPOLIA_CLIENT_KEY, values.SEPOLIA_PROVIDER_KEY);
  assert.deepEqual(S.createWallets(S.readSettings({ env: {}, envFile })), []);
  fs.appendFileSync(envFile, 'SEPOLIA_CLIENT_KEY=oops\n');
  assert.throws(() => S.createWallets(S.readSettings({ env: {}, envFile })), /not a 32-byte hex key/);
});

test('a read answered by a node a block behind is repeated; other errors are not', async () => {
  let calls = 0;
  const lagging = Object.assign(new Error('could not coalesce error'), { error: { code: -32602, message: 'Unknown block number' } });
  assert.equal(await S.retryLagging(async () => { if (++calls < 3) throw lagging; return 'read'; }, { waitMs: 1 }), 'read');
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(S.retryLagging(async () => { calls++; throw new Error('execution reverted'); }, { waitMs: 1 }), /execution reverted/);
  assert.equal(calls, 1);
  await assert.rejects(S.retryLagging(async () => { throw lagging; }, { tries: 2, waitMs: 1 }), /could not coalesce/);
});

test('error text never shows the endpoint or a key', () => {
  const secret = settings({ rpcUrl: 'https://eth-sepolia.example/v2/abcdef123456' });
  const redact = S.redactor(secret);
  assert.equal(redact(`failed ${secret.rpcUrl} with ${secret.clientKey}`), 'failed [hidden] with [hidden]');
});

test('a saved Agent 2 contract, rebuilt and matched to its source, runs with scaled amounts', async (t) => {
  let contract;
  try { contract = loadContract({}); }
  catch { t.skip('no saved Agent 2 run with passed checks in artifacts/agent2'); return; }
  const scaled = require('../scripts/sepolia.cjs').scaleContract(contract, '0.0001');
  const result = await run({ label: scaled.label, contract: scaled });
  assert.ok(result.snapshot.milestones.every(m => m.paid));
  assert.match(fs.readFileSync(result.evidenceFile, 'utf8'), /times 0\.0001, to fit test funds/);
});
