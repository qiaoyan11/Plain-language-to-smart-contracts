// Runs the final scoring tests (scoring/suite) against one compiled contract on a private
// in-process Hardhat chain. Agent 2 never sees these tests or their results. See scoring/README.md.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const SUITE = process.env.ACCORD_SCORING_DIR ? path.resolve(process.env.ACCORD_SCORING_DIR) : path.join(__dirname, 'suite');
const PRIORITIES = ['critical', 'condition', 'reporting'];
let chain = null;

async function openChain() {
  if (chain) return chain;
  const hre = require('hardhat');
  const { BrowserProvider } = require('ethers');
  const provider = new BrowserProvider(hre.network.provider, undefined, { cacheTimeout: -1 });
  const [client, developer, stranger] = await Promise.all([0, 1, 2].map(i => provider.getSigner(i)));
  chain = { provider, client, developer, stranger };
  return chain;
}

function suiteFiles(caseId = null) {
  const pick = dir => fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.cjs') && !f.startsWith('_'))
    .sort().map(f => path.join(dir, f)) : [];
  const general = pick(SUITE);
  const own = caseId && fs.existsSync(path.join(SUITE, 'cases', `${caseId}.cjs`)) ? [path.join(SUITE, 'cases', `${caseId}.cjs`)] : [];
  return [...general, ...own];
}

// A short fingerprint of every suite file, so results name the exact tests they came from.
function suiteVersion() {
  const hash = createHash('sha256');
  const all = [...suiteFiles(), ...(fs.existsSync(path.join(SUITE, 'cases'))
    ? fs.readdirSync(path.join(SUITE, 'cases')).filter(f => f.endsWith('.cjs')).sort().map(f => path.join(SUITE, 'cases', f)) : [])];
  for (const file of all) hash.update(path.relative(SUITE, file)).update('\0').update(fs.readFileSync(file)).update('\0');
  return all.length ? 'score-' + hash.digest('hex').slice(0, 12) : null;
}

function loadTests(caseId) {
  const tests = [];
  for (const file of suiteFiles(caseId)) {
    delete require.cache[require.resolve(file)];
    const exported = require(file);
    for (const test of Array.isArray(exported) ? exported : [exported]) {
      if (!test || typeof test.id !== 'string' || typeof test.run !== 'function' || !PRIORITIES.includes(test.priority))
        throw new Error(`${path.relative(SUITE, file)}: every test needs an id, a priority (${PRIORITIES.join(', ')}) and run(t)`);
      tests.push({ ...test, file: path.relative(SUITE, file) });
    }
  }
  const ids = tests.map(t => t.id);
  const repeated = ids.find((id, i) => ids.indexOf(id) !== i);
  if (repeated) throw new Error(`Two scoring tests share the id "${repeated}"`);
  return tests;
}

function available() { return suiteFiles().length > 0 || fs.existsSync(path.join(SUITE, 'cases')); }

// The helpers every test receives.
function context(c, artifact, spec, caseData) {
  const { ContractFactory } = require('ethers');
  return {
    spec, gold: caseData?.gold ?? null, caseData: caseData ?? null, assert,
    client: c.client, provider: c.developer, stranger: c.stranger,
    amounts: spec.milestones.map(m => BigInt(m.amountWei)), total: BigInt(spec.totalAmountWei),
    async deploy({ client = c.client, provider = c.developer, amounts = spec.milestones.map(m => BigInt(m.amountWei)) } = {}) {
      const factory = new ContractFactory(artifact.abi, artifact.bytecode, c.client);
      const contract = await factory.deploy(await client.getAddress(), await provider.getAddress(), amounts);
      await contract.waitForDeployment();
      return contract;
    },
    as: (contract, signer) => contract.connect(signer),
    // Sends a transaction and waits for it; a revert throws.
    async send(promise) { const tx = await promise; const receipt = await tx.wait(); assert.equal(receipt.status, 1); return receipt; },
    // Passes only if the call is rejected, before or after mining.
    async expectReject(makeCall, message = 'expected the contract to reject this call') {
      let rejected = false;
      try { const tx = await makeCall(); const receipt = await tx.wait(); rejected = receipt.status === 0; }
      catch { rejected = true; }
      assert.ok(rejected, message);
    },
    balance: address => c.provider.getBalance(address),
    // Puts ether in a contract without a deposit (as a forced transfer could), to test that only a deposit funds it.
    async setBalance(address, wei) { await c.provider.send('hardhat_setBalance', [address, '0x' + BigInt(wei).toString(16)]); },
    async increaseTime(seconds) { await c.provider.send('evm_increaseTime', [Number(seconds)]); await c.provider.send('evm_mine', []); },
  };
}

// Scores one contract. Each test runs on a fresh snapshot of the chain; a thrown error is a failure.
async function score({ artifact, spec, caseData = null, caseId = caseData?.id ?? null }) {
  const tests = loadTests(caseId).filter(t => !t.appliesTo || t.appliesTo({ spec, caseData }));
  const c = await openChain();
  const results = [];
  for (const test of tests) {
    const snapshot = await c.provider.send('evm_snapshot', []);
    try {
      await test.run(context(c, artifact, spec, caseData));
      results.push({ id: test.id, priority: test.priority, passed: true });
    } catch (error) {
      results.push({ id: test.id, priority: test.priority, passed: false, message: String(error?.shortMessage ?? error?.message ?? error).slice(0, 300) });
    } finally { await c.provider.send('evm_revert', [snapshot]); }
  }
  const failed = results.filter(r => !r.passed);
  return { suiteVersion: suiteVersion(), total: results.length, passed: results.length - failed.length,
    criticalFailed: failed.filter(r => r.priority === 'critical').length, results };
}

module.exports = { score, available, suiteVersion, loadTests, PRIORITIES };
