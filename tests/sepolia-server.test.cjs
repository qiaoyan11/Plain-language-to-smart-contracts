// The web API in Sepolia mode, against a local JSON-RPC node (chain 31337, allowed only in tests):
// public receipts, a transaction left pending, a restart while pending, and a transaction the
// network lost, which is sent again as the same signed bytes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { JsonRpcProvider, parseEther } = require('ethers');
const { createServer } = require('../backend/server.cjs');

const ROOT = path.resolve(__dirname, '..');
let node, url, keys, rpc;

function startNode() {
  const port = 19000 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, [path.join(ROOT, 'node_modules/hardhat/internal/cli/bootstrap.js'), 'node',
    '--port', String(port), '--hostname', '127.0.0.1'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', chunk => {
      out += chunk;
      const found = [...out.matchAll(/Private Key: (0x[0-9a-fA-F]{64})/g)].map(m => m[1]);
      if (out.includes('Started HTTP') && found.length >= 2) resolve({ child, url: `http://127.0.0.1:${port}`, keys: found });
    });
    child.on('exit', code => reject(new Error(`Hardhat node exited (${code})`)));
  });
}

async function withAPI(dir, options, run) {
  // importLegacy as in `npm run demo:sepolia`: on Sepolia it must be skipped, not fail.
  const server = await createServer({ stateDirectory: dir, chainMode: 'sepolia', importLegacy: true, ...options.server,
    publicChain: { allowChainId: 31337, waitMs: 4000,
    settings: { rpcUrl: url, clientKey: keys[0], providerKey: keys[1], maxTotalWei: parseEther('1'), pollingMs: 50, ...options.settings },
    ...options.publicChain } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (route, data) => {
    const r = await fetch(base + route, data === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    return { status: r.status, body: await r.json() };
  };
  try { return await run(call); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
const project = async (call, total = ['0.001', '0.002']) => {
  const accounts = (await call('/local-accounts')).body;
  const created = await call('/projects', { name: 'Sepolia API test', clientWallet: accounts.clientWallet, developerWallet: accounts.developerWallet,
    milestones: total.map((eth, i) => ({ title: `Part ${i + 1}`, amountWei: parseEther(eth).toString() })) });
  return { accounts, created };
};
const act = (call, id, action, milestoneId) => call(`/projects/${id}/actions`, { action, ...(milestoneId ? { milestoneId } : {}) });

test.before(async () => { ({ child: node, url, keys } = await startNode()); rpc = new JsonRpcProvider(url, 31337, { staticNetwork: true }); });
test.after(() => { rpc?.destroy(); node?.kill(); });

test('Sepolia mode: deploy, deposit and pay with public receipts; a restart verifies them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sepolia-api-'));
  const id = await withAPI(dir, {}, async call => {
    const { accounts, created } = await project(call);
    assert.equal(accounts.mode, 'sepolia');
    assert.equal(created.status, 201);
    const pid = created.body.id;
    for (const [action, m] of [['deploy'], ['deposit'], ['acceptMilestone', 1], ['acceptMilestone', 2]])
      assert.equal((await act(call, pid, action, m)).status, 200, action);
    const view = (await call(`/projects/${pid}`)).body;
    assert.deepEqual(view.network, { chainId: 31337, name: 'sepolia', explorer: null });
    assert.equal(view.transactions.length, 4);
    assert.equal(view.escrowBalanceWei, '0');
    assert.equal(view.pendingTransaction, undefined);
    assert.equal((await call(`/projects/${pid}/clock`, { advanceSeconds: 60 })).status, 409);
    return pid;
  });
  await withAPI(dir, {}, async call => {
    const view = (await call(`/projects/${id}`)).body;
    assert.deepEqual(view.milestones.map(m => m.paid), [true, true]);
  });
});

test('Sepolia mode: starts on a chain with history; recovering a saved local generation is refused', async () => {
  const chain = new JsonRpcProvider(url);
  await chain.send('evm_mine', []);
  chain.destroy();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sepolia-api-'));
  await withAPI(dir, {}, async call => {
    assert.equal((await call('/local-accounts')).body.mode, 'sepolia');
    assert.deepEqual((await call('/projects')).body.projects, []);
  });
  await assert.rejects(withAPI(fs.mkdtempSync(path.join(os.tmpdir(), 'sepolia-api-')), { server: { savedGeneration: {} } }, async () => {}),
    /works only on the local test chain/);
});

test('Sepolia mode: amounts above the limit are refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sepolia-api-'));
  await withAPI(dir, { settings: { maxTotalWei: parseEther('0.002') } }, async call => {
    const { created } = await project(call);
    assert.equal(created.status, 400);
    assert.match(created.body.error, /on Sepolia the limit is 0\.002/);
  });
});

test('Sepolia mode: a slow transaction stays pending, blocks others, and is recorded once mined; also across a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sepolia-api-'));
  let pid;
  await withAPI(dir, { publicChain: { waitMs: 300 } }, async call => {
    ({ created: { body: { id: pid } } } = await project(call));
    assert.equal((await act(call, pid, 'deploy')).status, 200);
    await rpc.send('evm_setAutomine', [false]);
    const slow = await act(call, pid, 'deposit');
    assert.equal(slow.status, 409);
    assert.match(slow.body.error, /has not confirmed the transaction yet/);
    const waiting = (await call(`/projects/${pid}`)).body;
    assert.equal(waiting.pendingTransaction.action, 'deposit');
    assert.match(waiting.pendingTransaction.hash, /^0x[0-9a-f]{64}$/);
    assert.equal((await act(call, pid, 'acceptMilestone', 1)).status, 409); // one transaction at a time
    await rpc.send('evm_mine', []);
    const mined = (await call(`/projects/${pid}`)).body;
    assert.equal(mined.pendingTransaction, undefined);
    assert.equal(mined.funded, true);
    assert.equal(mined.transactions.at(-1).hash, waiting.pendingTransaction.hash);

    assert.equal((await act(call, pid, 'acceptMilestone', 1)).status, 409); // automine is off: pending again
  });
  await rpc.send('evm_mine', []); // mined while the server is stopped
  await withAPI(dir, {}, async call => {
    const view = (await call(`/projects/${pid}`)).body;
    assert.equal(view.pendingTransaction, undefined);
    assert.deepEqual(view.milestones.map(m => m.paid), [true, false]);
  });
  await rpc.send('evm_setAutomine', [true]);
});

test('Sepolia mode: a transaction the network lost is sent again as the same transaction after a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sepolia-api-'));
  let pid, hash;
  await withAPI(dir, { publicChain: { waitMs: 300 } }, async call => {
    ({ created: { body: { id: pid } } } = await project(call));
    assert.equal((await act(call, pid, 'deploy')).status, 200);
    await rpc.send('evm_setAutomine', [false]);
    assert.equal((await act(call, pid, 'deposit')).status, 409);
    hash = (await call(`/projects/${pid}`)).body.pendingTransaction.hash;
  });
  assert.equal(await rpc.send('hardhat_dropTransaction', [hash]), true);
  await rpc.send('evm_setAutomine', [true]);
  await withAPI(dir, {}, async call => {
    await rpc.send('evm_mine', []);
    const view = (await call(`/projects/${pid}`)).body;
    assert.equal(view.funded, true);
    assert.equal(view.transactions.filter(t => t.action === 'deposit').length, 1);
    assert.equal(view.transactions.at(-1).hash, hash);
  });
});
