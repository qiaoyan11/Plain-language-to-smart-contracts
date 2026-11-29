#!/usr/bin/env node
// Runs the escrow on Sepolia, the public Ethereum test network. See docs/SEPOLIA.md.
//   npm run sepolia -- setup     add two test wallets to .env (if missing) and show their balances
//   npm run sepolia -- status    show the test wallets and their balances
//   npm run sepolia -- run [--run <Agent 2 run> | --reference [--review]] [--agent3] [--yes] [--label <name>]
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline/promises');
const { randomUUID } = require('node:crypto');
const { Wallet, formatEther, parseEther } = require('ethers');
const S = require('../backend/sepolia.cjs');

const ROOT = path.resolve(__dirname, '..');
const PROVIDER_ACTIONS = new Set(['submitDelivery', 'claimMilestone']);
const PROVIDER_MIN_WEI = parseEther('0.002'), PROVIDER_GAS_WEI = parseEther('0.004');
const FAUCET = 'https://cloud.google.com/application/web3/faucet/ethereum/sepolia';
const USAGE = `Usage:
  npm run sepolia -- setup     add two test wallets to .env and show their balances
  npm run sepolia -- status    show the test wallets and their balances
  npm run sepolia -- fund-provider   send 0.005 test ETH from the client wallet to the provider wallet for gas
  npm run sepolia -- run       deploy the newest Agent 2 contract that passed its checks, deposit, and pay
      --run <name>             a saved run under artifacts/agent2 instead of the newest
      --reference [--review]   the hand-written reference contract instead (v1, or v2 with --review)
      --agent3                 let Agent 3 plan each step from a plain-English request (paid model calls)
      --scale <factor>         multiply every milestone amount by this factor (0 < factor <= 1) to fit test funds
      --yes                    do not ask before each transaction
      --label <name>           journal name under artifacts/sepolia (default: the run name)`;

function parseArgs(argv) {
  const [command = 'help', ...rest] = argv, flags = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (['--agent3', '--yes', '--reference', '--review'].includes(arg)) flags[arg.slice(2)] = true;
    else if (arg === '--scale') {
      const value = rest[++i];
      if (!/^(?:0?\.\d{1,18}|1(?:\.0+)?)$/.test(value ?? '') || Number(value) <= 0) throw new Error('--scale needs a factor above 0 and at most 1, for example 0.001.');
      flags.scale = value;
    } else if (arg === '--run' || arg === '--label') {
      const value = rest[++i];
      if (!value || !/^[A-Za-z0-9._-]{1,80}$/.test(value)) throw new Error(`${arg} needs a name (letters, digits, . _ -).`);
      flags[arg.slice(2)] = value;
    } else throw new Error(`Unknown option ${arg}.\n${USAGE}`);
  }
  return { command, flags };
}

function referenceArtifact(review) {
  const { compile } = require('./compile.cjs');
  const files = review ? ['IMilestoneEscrow.sol', 'IMilestoneReviewEscrow.sol', 'MilestoneReviewEscrow.sol']
    : ['IMilestoneEscrow.sol', 'MilestoneEscrow.sol'];
  const sources = Object.fromEntries(files.map(name => [name, { content: fs.readFileSync(path.join(ROOT, 'contracts', name), 'utf8') }]));
  const main = files.at(-1), contractName = main.replace('.sol', '');
  const built = compile(sources)[main][contractName];
  return { contractName, abi: built.abi, bytecode: '0x' + built.evm.bytecode.object };
}

// What to deploy: a saved Agent 2 run whose bytes are rebuilt and matched to its validated source,
// or the hand-written reference contract.
function loadContract({ run, reference, review } = {}) {
  if (reference) {
    const artifact = referenceArtifact(review);
    return { label: review ? 'reference-review' : 'reference', name: 'Reference milestone escrow', artifact,
      sourceHash: S.bytecodeHash(artifact.bytecode), specVersion: 1,
      milestones: [{ id: 1, title: 'Homepage', amountWei: parseEther('0.0003').toString() },
        { id: 2, title: 'Full site', amountWei: parseEther('0.0007').toString() }],
      origin: { kind: 'reference', contract: artifact.contractName } };
  }
  const { readSavedGeneration, verifySavedGeneration } = require('../backend/saved-generation.cjs');
  const archive = path.join(ROOT, 'artifacts', 'agent2');
  const names = run ? [run] : (fs.existsSync(archive) ? fs.readdirSync(archive) : [])
    .filter(name => /^\d{8}T\d{6}Z-[0-9a-f]{8}$/.test(name)).sort().reverse();
  for (const name of names) {
    let saved;
    try { saved = readSavedGeneration(name); verifySavedGeneration(saved); }
    catch (error) {
      if (run) throw new Error(`The run ${name} cannot be deployed: ${error.message}`);
      continue;
    }
    const spec = saved.request.payload.spec, artifact = saved.response.result.validationReport.artifact;
    return { label: name, name: spec.name, artifact, sourceHash: artifact.sourceHash, specVersion: spec.specVersion,
      milestones: spec.milestones.map((m, index) => ({ id: index + 1, title: m.title, amountWei: m.amountWei })),
      ...(spec.reviewPeriodSeconds ? { reviewPeriodSeconds: spec.reviewPeriodSeconds, changeRequestLimit: spec.changeRequestLimit ?? 0 } : {}),
      origin: { kind: 'generated', run: name, projectId: spec.projectId,
        confirmedWallets: { client: spec.clientWallet, provider: spec.developerWallet } } };
  }
  throw new Error('No saved Agent 2 run with passed checks was found under artifacts/agent2. Use --run <name> or --reference.');
}

function plannedSteps(contract) {
  const review = contract.artifact.abi.some(item => item.type === 'function' && item.name === 'claimMilestone');
  const steps = [{ key: 'deposit', action: 'deposit', message: 'Please deposit the full amount into the escrow now.' }];
  for (const m of contract.milestones) {
    if (review) steps.push({ key: `deliver-${m.id}`, action: 'submitDelivery', milestoneId: m.id,
      message: `I am the provider. Milestone ${m.id} is delivered.` });
    steps.push({ key: `accept-${m.id}`, action: 'acceptMilestone', milestoneId: m.id,
      message: `I approve milestone ${m.id}. Please release its payment.` });
  }
  return { review, steps };
}

// Same contract, smaller constructor amounts: the code under test does not change, only the funds.
function scaleContract(contract, factor) {
  const unit = parseEther(factor), one = parseEther('1');
  const milestones = contract.milestones.map(m => {
    const amountWei = BigInt(m.amountWei) * unit / one;
    if (amountWei < 1n) throw new Error(`--scale ${factor} makes milestone ${m.id} zero. Use a larger factor.`);
    return { ...m, amountWei: amountWei.toString() };
  });
  return { ...contract, milestones, scale: factor, label: `${contract.label}-x${factor}`,
    origin: { ...contract.origin, scaledFrom: contract.milestones.map(m => m.amountWei) } };
}

const describe = step => step.action === 'deposit' ? 'deposit' : `${step.action} #${step.milestoneId}`;
function alreadyDone(step, snapshot) {
  if (step.action === 'deposit') return snapshot.funded;
  const m = snapshot.milestones.find(x => x.id === step.milestoneId);
  return step.action === 'acceptMilestone' ? m.paid : m.paid || m.deliveredAt > 0;
}

async function askYesNo(question) {
  if (!process.stdin.isTTY) throw new Error('Run this in a terminal to confirm each transaction, or add --yes.');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try { return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim()); } finally { rl.close(); }
}

function writeEvidence(journal, net, contract, project, snapshot) {
  const steps = Object.entries(journal.data.steps).filter(([, s]) => s.status !== undefined);
  const lines = [`# Sepolia run: ${path.basename(path.dirname(journal.file))}`, '',
    `- Network: ${net.chainId === 11155111 ? 'Sepolia' : 'local test chain'} (chain ${net.chainId})`,
    `- Contract: ${contract.name} (${contract.origin.kind === 'generated' ? `Agent 2 run ${contract.origin.run}` : contract.origin.contract})`,
    ...(contract.scale ? [`- Amounts: the confirmed amounts times ${contract.scale}, to fit test funds; the contract code is unchanged`] : []),
    `- Address: ${project.contractAddress ? net.addressLink(project.contractAddress) : 'not deployed'}`,
    `- Client test wallet: ${net.addressLink(net.client.address)}`,
    `- Provider test wallet: ${net.addressLink(net.developer.address)}`, '', '## Transactions', '',
    ...steps.map(([key, s]) => `- ${key}: ${s.status === 1 ? 'confirmed' : 'rejected'}, block ${s.blockNumber}, gas ${s.gasUsed}, ${net.txLink(s.hash)}`),
    ...(journal.data.replaced.length ? ['', `Replaced or rejected attempts: ${journal.data.replaced.length} (see journal.json).`] : []),
    '', '## State read from the contract', '',
    `- Funded: ${snapshot.funded ? 'yes' : 'no'}`,
    ...snapshot.milestones.map(m => `- Milestone ${m.id} (${formatEther(m.amountWei)} test ETH): ${m.paid ? 'paid' : 'not paid'}`),
    `- Escrow balance: ${formatEther(snapshot.escrowBalanceWei ?? '0')} test ETH`, ''];
  const file = path.join(path.dirname(journal.file), 'evidence.md');
  fs.writeFileSync(file, lines.join('\n'));
  return file;
}

async function topUpProvider(net, journal, { yes, confirm, log }) {
  const pending = journal.get('fund-provider');
  if (pending?.status === 1) return;
  if (!pending?.raw) {
    if (await net.provider.getBalance(net.developer.address) >= PROVIDER_MIN_WEI) return;
    log(`The provider test wallet needs test ETH for gas. Plan: send ${formatEther(PROVIDER_GAS_WEI)} test ETH from the client test wallet.`);
    if (!yes && !(await confirm('Send it?'))) throw new Error('The provider test wallet has no test ETH for gas. Fund it from a faucet and run again.');
  }
  const entry = await S.sendStep(net, journal, 'fund-provider', net.client, { to: net.developer.address, value: PROVIDER_GAS_WEI }, { log });
  if (entry?.status !== 1) throw new Error('The gas transfer to the provider test wallet did not go through. Run the same command again.');
}

// Deploys, deposits and pays each milestone, one confirmed transaction at a time. Safe to rerun.
async function runEscrow({ settings, contract, agent3 = false, yes = false, label = contract.label,
  journalDir = path.join(ROOT, 'artifacts', 'sepolia'), allowChainId = null, operations = null,
  log = console.log, confirm = askYesNo }) {
  const net = await S.connect(settings, { allowChainId });
  try {
    const abi = contract.artifact.abi, { steps } = plannedSteps(contract);
    const total = contract.milestones.reduce((sum, m) => sum + BigInt(m.amountWei), 0n);
    if (total > settings.maxTotalWei) throw new Error(`This agreement escrows ${formatEther(total)} test ETH, above `
      + `SEPOLIA_MAX_TOTAL_ETH (${formatEther(settings.maxTotalWei)}). Use --scale (for example --scale 0.001) or raise the limit in .env. Nothing was sent.`);
    const journal = S.openJournal(path.join(journalDir, label, 'journal.json'), { chainId: net.chainId,
      bytecodeHash: S.bytecodeHash(contract.artifact.bytecode), client: net.client.address, provider: net.developer.address });
    journal.data.projectId ??= randomUUID();
    journal.data.origin ??= contract.origin;
    journal.data.amountsWei ??= contract.milestones.map(m => m.amountWei);
    if (journal.data.amountsWei.join() !== contract.milestones.map(m => m.amountWei).join())
      throw new Error(`The journal ${journal.file} was made with other amounts. Choose another --label.`);
    journal.save();
    const project = { schemaVersion: 2, id: journal.data.projectId, name: contract.name.slice(0, 120),
      clientWallet: net.client.address, developerWallet: net.developer.address, createdAt: journal.data.createdAt,
      contractAddress: null, totalAmountWei: total.toString(), escrowBalanceWei: '0', funded: false,
      milestones: contract.milestones.map(m => ({ id: m.id, title: m.title, amountWei: m.amountWei, paid: false })),
      transactions: [], ...(contract.reviewPeriodSeconds ? { reviewPeriodSeconds: contract.reviewPeriodSeconds,
        changeRequestLimit: contract.changeRequestLimit } : {}) };
    log(`Network: chain ${net.chainId}. Journal: ${path.relative(ROOT, journal.file)}`);

    let deploy = journal.get('deploy');
    if (deploy?.status === 0) { journal.retire('deploy', 'The deployment was rejected.'); deploy = null; }
    if (deploy?.status !== 1) {
      if (!deploy?.raw) {
        log(`Deploy "${contract.name}" with ${contract.milestones.length} milestone(s), ${formatEther(total)} test ETH in total.`);
        log(`  client ${net.client.address}, provider ${net.developer.address}`);
        if (!yes && !(await confirm('Deploy it?'))) { log('Stopped. Nothing was sent.'); return { stopped: true, journalFile: journal.file }; }
      }
      deploy = await S.sendStep(net, journal, 'deploy', net.client, await S.deployRequest(contract.artifact, net, contract.milestones), { log });
      if (!deploy) throw new Error('The deployment was replaced by another transaction. Run the same command again.');
      if (deploy.status !== 1) throw new Error(`The deployment was rejected: ${net.txLink(deploy.hash)}`);
    }
    if (deploy.contractAddress !== deploy.expectedAddress) throw new Error('The deployed address does not match the signed deployment.');
    project.contractAddress = deploy.contractAddress;
    project.transactions.push({ action: 'deploy', hash: deploy.hash, blockNumber: deploy.blockNumber, status: 1 });
    let snapshot = await S.readSnapshot(net, project, abi);
    if (snapshot.clientWallet !== net.client.address || snapshot.developerWallet !== net.developer.address
        || snapshot.totalAmountWei !== project.totalAmountWei
        || snapshot.milestones.some((m, i) => m.amountWei !== project.milestones[i].amountWei))
      throw new Error('The contract on chain does not hold the agreed wallets and amounts. Nothing else was sent.');
    log(`Contract: ${net.addressLink(project.contractAddress)}`);

    const { createOperations } = require('../backend/operations.cjs');
    const ops = operations ?? createOperations({ enabled: agent3 });
    const deployment = { chainId: net.chainId, contractAddress: project.contractAddress, abi,
      sourceHash: contract.sourceHash, specVersion: contract.specVersion };
    for (const step of steps) {
      let entry = journal.get(step.key), stored = null;
      if (entry?.status === 0) { journal.retire(step.key, 'The contract rejected this transaction.'); entry = null; }
      if (entry?.status === 1) {
        project.transactions.push({ action: step.action, ...(step.milestoneId ? { milestoneId: step.milestoneId } : {}),
          hash: entry.hash, blockNumber: entry.blockNumber, status: 1 });
        log(`Done earlier: ${describe(step)}`);
        continue;
      }
      if (!entry?.raw) {
        snapshot = await S.readSnapshot(net, project, abi);
        if (alreadyDone(step, snapshot)) { log(`Already on chain: ${describe(step)}`); continue; }
        if (PROVIDER_ACTIONS.has(step.action)) await topUpProvider(net, journal, { yes, confirm, log });
        const plan = agent3 ? await ops.plan(project, { message: step.message }, deployment, snapshot)
          : ops.planKnown(project, { action: step.action, ...(step.milestoneId ? { milestoneId: step.milestoneId } : {}) }, deployment, snapshot);
        if (plan.status !== 'readyForConfirmation' || plan.intent?.action !== step.action
            || (plan.intent.milestoneId ?? null) !== (step.milestoneId ?? null)) {
          (journal.data.agentMismatches ??= []).push({ key: step.key, message: step.message, status: plan.status,
            intent: plan.intent, question: plan.question ?? null, at: new Date().toISOString() });
          journal.save();
          throw new Error(`Agent 3 did not plan ${describe(step)} for "${step.message}" (it answered ${plan.status}`
            + `${plan.intent ? `: ${plan.intent.action}` : ''}). Nothing was sent.`);
        }
        log(`${agent3 ? 'Agent 3' : 'Plan'}: ${plan.summary}`);
        if (plan.payment) log(`  ${formatEther(plan.payment.amountWei)} test ETH from ${plan.payment.from} to ${plan.payment.to}`);
        if (!yes && !(await confirm('Send this transaction?'))) { log('Stopped. Nothing was sent.'); return { stopped: true, journalFile: journal.file }; }
        stored = ops.take(project, plan.planId, { approved: true });
        ops.recheck(project, stored, net.chainId, await S.readSnapshot(net, project, abi));
      }
      const signer = PROVIDER_ACTIONS.has(step.action) ? net.developer : net.client;
      let request;
      try { request = await S.actionRequest(net, project.contractAddress, abi, step.action, step.milestoneId, project.totalAmountWei); }
      catch { throw new Error(`Could not prepare ${describe(step)}. Nothing was sent.`); }
      try { entry = await S.sendStep(net, journal, step.key, signer, request, { log }); }
      catch (error) {
        if (error.code === 'CALL_EXCEPTION') throw new Error(`The contract would reject ${describe(step)}. Nothing was sent.`);
        throw error;
      }
      if (!entry) throw new Error(`A pending ${describe(step)} was replaced. Run the same command again; it checks the contract first.`);
      const receipt = { hash: entry.hash, blockNumber: entry.blockNumber, status: entry.status };
      snapshot = await S.readSnapshot(net, project, abi);
      if (entry.status === 1) project.transactions.push({ action: step.action, ...(step.milestoneId ? { milestoneId: step.milestoneId } : {}), ...receipt });
      const report = agent3 && stored ? await ops.report(project, stored, receipt, snapshot)
        : { outcome: entry.status === 1 ? 'confirmed' : 'failed', summary: `${describe(step)} ${entry.status === 1 ? 'confirmed' : 'rejected'} in block ${entry.blockNumber}.` };
      log(`${report.outcome === 'confirmed' ? 'Confirmed' : 'Not confirmed'}: ${report.summary} ${net.txLink(entry.hash)}`);
      if (entry.status !== 1) throw new Error(`The contract rejected ${describe(step)}: ${net.txLink(entry.hash)}`);
    }
    snapshot = await S.readSnapshot(net, project, abi);
    const evidenceFile = writeEvidence(journal, net, contract, project, snapshot);
    log(`All steps are done. Evidence: ${path.relative(ROOT, evidenceFile)}`);
    return { contractAddress: project.contractAddress, journalFile: journal.file, evidenceFile, snapshot };
  } finally { net.close(); }
}

// Balances at a given block (default latest). A public endpoint can answer from a node a block
// behind, so a read at a block it does not have yet is retried briefly.
async function balances(net, log, blockTag = 'latest') {
  let client, provider;
  for (let attempt = 0; ; attempt++) {
    try {
      [client, provider] = await Promise.all([net.client, net.developer].map(w => net.provider.getBalance(w.address, blockTag)));
      break;
    } catch (error) {
      if (attempt >= 5) throw error;
      await new Promise(resolve => setTimeout(resolve, net.provider.pollingInterval));
    }
  }
  log(`Client test wallet:   ${net.client.address}  ${formatEther(client)} test ETH`);
  log(`Provider test wallet: ${net.developer.address}  ${formatEther(provider)} test ETH`);
  if (client < parseEther('0.02')) log(`The client wallet needs Sepolia ETH (about 0.02 or more). Faucet: ${FAUCET}`);
}

async function main(argv) {
  let settings = S.readSettings();
  try {
    const { command, flags } = parseArgs(argv);
    if (command === 'setup') {
      const added = S.createWallets(settings);
      if (added.length) console.log(`Added ${added.join(' and ')} to .env (the keys are not shown).`);
      settings = S.readSettings();
      if (!settings.rpcUrl) {
        console.log(`Client test wallet:   ${new Wallet(settings.clientKey).address}`);
        console.log(`Provider test wallet: ${new Wallet(settings.providerKey).address}`);
        console.log('Next: add SEPOLIA_RPC_URL=<your Sepolia endpoint> to .env, then run: npm run sepolia -- status');
        return;
      }
    }
    if (command === 'setup' || command === 'status') {
      const net = await S.connect(settings);
      try { await balances(net, console.log); } finally { net.close(); }
      return;
    }
    if (command === 'fund-provider') {
      const net = await S.connect(settings);
      try {
        const amount = parseEther('0.005');
        console.log(`Send ${formatEther(amount)} test ETH from the client test wallet to the provider test wallet (${net.developer.address}) for gas.`);
        if (!(await askYesNo('Send it?'))) { console.log('Nothing was sent.'); return; }
        const tx = await net.client.sendTransaction({ to: net.developer.address, value: amount });
        console.log(`Sent: ${net.txLink(tx.hash)}`);
        const receipt = await S.waitForReceipt(net.provider, tx.hash, 10 * 60 * 1000);
        if (!receipt) { console.log('Not confirmed yet. Check the link above, then run: npm run sepolia -- status'); return; }
        if (receipt.status !== 1) { console.log('The transfer failed on chain; nothing was moved.'); process.exitCode = 1; return; }
        console.log(`Confirmed in block ${receipt.blockNumber}.`);
        await balances(net, console.log, receipt.blockNumber);
      } finally { net.close(); }
      return;
    }
    if (command === 'run') {
      if (flags.agent3) process.env.AGENT3_MODE = 'live';
      const loaded = loadContract(flags), contract = flags.scale ? scaleContract(loaded, flags.scale) : loaded;
      await runEscrow({ settings, contract, agent3: Boolean(flags.agent3), yes: Boolean(flags.yes), label: flags.label ?? contract.label });
      return;
    }
    console.log(USAGE);
  } catch (error) {
    console.error(S.redactor(settings)(error.shortMessage ?? error.message));
    process.exitCode = 1;
  }
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { runEscrow, loadContract, scaleContract, referenceArtifact, plannedSteps, parseArgs };
