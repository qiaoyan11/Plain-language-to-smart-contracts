#!/usr/bin/env node
// Checks the scoring tests themselves: the hand-written reference contracts must pass every test,
// and each deliberately broken copy must fail at least one.   npm run scoring:check
const fs = require('node:fs');
const path = require('node:path');
const { parseEther } = require('ethers');
const { score, available, suiteVersion } = require('./harness.cjs');
const { compile } = require('../scripts/compile.cjs');

const ROOT = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(ROOT, 'contracts', name), 'utf8');
const V1_MUTANTS = {
  'anyone-can-approve': ['    modifier onlyClient() {\n        if (msg.sender != client) revert Unauthorized();', '    modifier onlyClient() {'],
  'anyone-can-deposit': ['function deposit() external payable override onlyClient {', 'function deposit() external payable override {'],
  'pays-twice': ['if (!funded || id != nextMilestone) revert InvalidState();', 'if (!funded || id > nextMilestone) revert InvalidState();'],
  'skips-ahead': ['if (!funded || id != nextMilestone) revert InvalidState();', 'if (!funded || id < nextMilestone) revert InvalidState();'],
  'pays-unfunded': ['if (!funded || id != nextMilestone) revert InvalidState();', 'if (id != nextMilestone) revert InvalidState();'],
  'wrong-amount': ['uint256 amount = amounts[id - 1];', 'uint256 amount = totalAmount / amounts.length;'],
  'pays-client': ['payable(provider).call{value: amount}', 'payable(client).call{value: amount}'],
  'any-deposit-amount': ['if (msg.value != totalAmount) revert IncorrectDeposit();', ''],
  'deposits-twice': ['        if (funded) revert InvalidState();\n        if (msg.value', '        if (msg.value'],
};
const V2_MUTANTS = {
  'claims-early': ['if (at == 0 || block.timestamp < at + reviewPeriod) revert InvalidState();', 'if (at == 0) revert InvalidState();'],
  'changes-after-review': ['if (at == 0 || block.timestamp >= at + reviewPeriod) revert InvalidState();', 'if (at == 0) revert InvalidState();'],
  'client-claims': ['function claimMilestone(uint256 id) external override onlyProvider {', 'function claimMilestone(uint256 id) external override {'],
  'stranger-delivers': ['function submitDelivery(uint256 id) external override onlyProvider {', 'function submitDelivery(uint256 id) external override {'],
  'provider-approves': ['function acceptMilestone(uint256 id) external override onlyClient {', 'function acceptMilestone(uint256 id) external override {'],
};

function build(files, main, replace = null) {
  const sources = Object.fromEntries(files.map(name => [name, { content: read(name) }]));
  if (replace) {
    const text = sources[main].content;
    if (!text.includes(replace[0])) throw new Error(`Mutation target not found in ${main}: ${replace[0].slice(0, 60)}`);
    sources[main] = { content: text.replace(replace[0], replace[1]) };
  }
  const name = main.replace('.sol', ''), built = compile(sources)[main][name];
  return { abi: built.abi, bytecode: '0x' + built.evm.bytecode.object };
}

const SPEC = { schemaVersion: 1, projectId: 'scoring-check', specVersion: 1, name: 'Scoring check',
  milestones: [['Design', '0.1'], ['Build', '0.25'], ['Launch', '0.65']].map(([title, eth], i) => ({ id: i + 1, title, amountWei: parseEther(eth).toString() })),
  totalAmountWei: parseEther('1').toString(), approvalRole: 'client', refundPolicy: 'none', deadline: null };

async function main() {
  if (!available()) { console.log('No scoring tests yet. Add files to scoring/suite (see scoring/README.md).'); return; }
  console.log(`Suite ${suiteVersion()}`);
  let failed = false;
  for (const [label, files, main, spec, mutants] of [
    ['v1', ['IMilestoneEscrow.sol', 'MilestoneEscrow.sol'], 'MilestoneEscrow.sol', SPEC, V1_MUTANTS],
    ['v2', ['IMilestoneEscrow.sol', 'IMilestoneReviewEscrow.sol', 'MilestoneReviewEscrow.sol'], 'MilestoneReviewEscrow.sol',
      { ...SPEC, reviewPeriodSeconds: 10 * 86400, changeRequestLimit: 0 }, { ...V1_MUTANTS, ...V2_MUTANTS }]]) {
    const good = await score({ artifact: build(files, main), spec });
    const bad = good.results.filter(r => !r.passed);
    console.log(`\n${label} reference: ${good.passed}/${good.total} passed`);
    for (const r of bad) { failed = true; console.log(`  FAIL ${r.id}: ${r.message}`); }
    if (!good.total) continue;
    for (const [name, replace] of Object.entries(mutants)) {
      if (!read(main).includes(replace[0])) continue; // v1-only text that the v2 contract writes differently
      const result = await score({ artifact: build(files, main, replace), spec });
      const caught = result.results.filter(r => !r.passed).map(r => r.id);
      console.log(`  ${caught.length ? 'caught ' : 'MISSED '} ${name.padEnd(22)} ${caught.slice(0, 4).join(', ')}${caught.length > 4 ? ', …' : ''}`);
    }
  }
  console.log('\nEvery test should pass on the references; a MISSED line is a mistake no test catches yet.');
  process.exitCode = failed ? 1 : 0;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
