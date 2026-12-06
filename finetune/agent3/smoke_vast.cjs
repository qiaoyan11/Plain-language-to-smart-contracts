// Exercise the application's HTTP planning route against the formal model on an SSH tunnel.
const assert = require('node:assert/strict');
const { createServer } = require('../../backend/server.cjs');

async function main() {
  assert.equal(process.env.AGENT3_MODE, 'live');
  assert.equal(process.env.AGENT3_MODEL, 'agent3-qwen3-4b-intent-lora-formal-v1');
  const endpoint = new URL(process.env.AGENT3_BASE_URL);
  assert.equal(endpoint.hostname, '127.0.0.1');
  assert.equal(endpoint.pathname, '/v1');
  const server = await createServer({ chainMode: 'local', hosted: false });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  async function call(path, data, expected = 200) {
    const init = data && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
    const response = await fetch(base + path, init);
    const body = await response.json();
    assert.equal(response.status, expected, JSON.stringify(body));
    return body;
  }
  try {
    const { clientWallet, developerWallet, chainId } = await call('/local-accounts');
    assert.equal(chainId, 31337);
    const project = await call('/projects', { name: 'Agent 3 deployment smoke', clientWallet, developerWallet,
      milestones: [{ title: 'Homepage', amountWei: '3000000000000000' }] }, 201);
    const path = '/projects/' + project.id;
    const before = await call(path + '/actions', { action: 'deploy' });
    assert.deepEqual(before.transactions.map(t => t.action), ['deploy']);
    const message = 'How much is in escrow right now?';
    const startedAt = new Date().toISOString();
    const plan = await call(path + '/plans', { message });
    const finishedAt = new Date().toISOString();
    assert.equal(plan.status, 'readyForConfirmation', plan.summary);
    assert.deepEqual(plan.intent, { action: 'query', milestoneId: null, projectId: project.id,
      chainId, contractAddress: before.contractAddress });
    assert.match(plan.summary, /Escrow balance: 0(?:\.0+)? test ETH/);
    assert.equal(plan.payment, null);
    const after = await call(path);
    assert.deepEqual(after.transactions, before.transactions);
    assert.equal(after.escrowBalanceWei, before.escrowBalanceWei);
    console.log(JSON.stringify({ startedAt, finishedAt, chainId, message, endpoint: endpoint.href,
      model: process.env.AGENT3_MODEL, method: 'POST', path: '/api' + path + '/plans',
      httpStatus: 200, plan, beforeBalanceWei: before.escrowBalanceWei, afterBalanceWei: after.escrowBalanceWei,
      transactionsBefore: before.transactions.length, transactionsAfter: after.transactions.length }, null, 2));
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
