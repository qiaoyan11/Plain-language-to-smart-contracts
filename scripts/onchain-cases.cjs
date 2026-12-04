#!/usr/bin/env node
// Builds the on-chain evaluation cases: milestone escrows that were deployed with Smart Invoice
// (https://github.com/SmartInvoiceXYZ/smart-invoice) on Gnosis Chain. The payment amounts are read
// from each escrow contract (getAmounts), never from a model. Each escrow gives two final cases:
// the escrow as deployed (origin.kind "real") and the same payments with one fixed rule added,
// a 7-day review period and at most 2 change requests ("adapted", id ends in -review).
//   node scripts/onchain-cases.cjs            write data/cases/onchain-si-* and the case texts
//   node scripts/onchain-cases.cjs --check    compare the chain with the files; write nothing
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { ethers } = require('ethers');

const ROOT = path.resolve(__dirname, '..');
const RPC = process.env.GNOSIS_RPC_URL || 'https://rpc.gnosischain.com';
const REVIEW_DAYS = 7, CHANGE_LIMIT = 2;   // fixed before any model ran; the same for every escrow
// name and titles: the invoice's public details record on IPFS (details() of the escrow, read 2026-12-04).
// Escrows 5 and 6 have no project name there, and only escrow 4 describes its milestones.
const ESCROWS = [
  { id: 'onchain-si-business-development', address: '0x55c2E22356A3fcc0a36891F736282b91DAFA55B4', name: 'Business Development Initiative: RG' },
  { id: 'onchain-si-nouns-proposal-builder', address: '0x4E966B685D73f7321d8F3748Ce74bd1b72aA693f', name: 'Feature Built Nouns Proposal Builder' },
  { id: 'onchain-si-road-to-l2', address: '0x6d86C9F51e4C5fD7775C6EfC47FF441285181f08', name: 'Road to L2: Phase 1 - Allowing Raids on Optimism Chain' },
  { id: 'onchain-si-nouns-builder-escrow', address: '0xD66bd9FFF4C678F53D455BbEa011f674932BC9dF', name: 'NounsBuilder',
    titles: ['Milestone 0: build of the feature set described in the proposal',
      'Milestone 1: documentation, milestone release integration with propdates.wtf, extended network support',
      'Milestone 2: one-year support contract', 'Milestone 3: one-year support contract'] },
  { id: 'onchain-si-escrow-0x7e37', address: '0x7E373cB968a41810E82577f7eB5BA1c23B92096a', name: 'Smart Invoice escrow 0x7E37 (no project name recorded)' },
  { id: 'onchain-si-escrow-0x3f40', address: '0x3f40a415e6E9b5F84F03095808882381c050E713', name: 'Smart Invoice escrow 0x3f40 (no project name recorded)' },
];
const ABI = ['function getAmounts() view returns (uint256[])', 'function token() view returns (address)', 'function total() view returns (uint256)',
  'function terminationTime() view returns (uint256)', 'function resolver() view returns (address)', 'function details() view returns (bytes32)'];
const TOKEN = ['function symbol() view returns (string)', 'function decimals() view returns (uint8)'];
const CURRENCY = { WXDAI: 'USD', WETH: 'ETH' };   // WXDAI is pegged 1:1 to USD; WETH is wrapped ETH
const plain = value => value.replace(/\.0$/, '');
const plural = n => `${n} payment${n === 1 ? '' : 's'}`;

async function read(provider, e) {
  const c = new ethers.Contract(e.address, ABI, provider);
  const [amounts, token, total, termination, resolver, details] = await Promise.all([c.getAmounts(), c.token(), c.total(), c.terminationTime(), c.resolver(), c.details()]);
  const t = new ethers.Contract(token, TOKEN, provider);
  const [symbol, decimals] = await Promise.all([t.symbol(), t.decimals()]);
  if (!CURRENCY[symbol]) throw new Error(`${e.id}: token ${symbol} has no currency`);
  const list = amounts.map(a => plain(ethers.formatUnits(a, decimals)));
  if (amounts.reduce((s, a) => s + a, 0n) !== total) throw new Error(`${e.id}: the amounts do not add up to total()`);
  return { ...e, symbol, currency: CURRENCY[symbol], amounts: list, total: plain(ethers.formatUnits(total, decimals)),
    safetyValve: new Date(Number(termination) * 1000).toISOString().slice(0, 10), resolver,
    detailsCid: ethers.encodeBase58('0x1220' + details.slice(2)) };
}

function build(e, review) {
  const id = review ? `${e.id}-review` : e.id;
  const milestones = e.amounts.map((amount, i) => ({ title: e.titles?.[i] ?? `Milestone ${i + 1}`, amount }));
  const unsupportedTerms = [
    `safety valve: after ${e.safetyValve} the client may withdraw the funds that remain in the escrow`,
    `either party may lock the funds, and a third-party arbitrator (${e.resolver}) then decides the split`,
    `payment in the ERC-20 token ${e.symbol}; the experiment pays test ETH at the fixed rate`,
  ];
  const lines = milestones.map((m, i) => `${i + 1}. ${m.title}: ${m.amount} ${e.currency}`);
  const text = [`Milestone escrow agreement: ${e.name}`, '',
    `Source: a Smart Invoice escrow on Gnosis Chain at ${e.address}. This text restates the payment terms recorded on the chain. It is not the written agreement of the parties.`
      + (review ? ' The review terms below are added for the evaluation; the escrow on the chain has none.' : ''), '',
    `The Client pays the Provider a total of ${e.total} ${e.currency} in ${plural(milestones.length)}, in this order:`, ...lines, '',
    'The Client deposits the total into the escrow before the work starts. The Client approves each milestone in order. Each approval releases that payment to the Provider.',
    ...(review ? ['', `After the Provider delivers a milestone, the Client has ${REVIEW_DAYS} days to review it. If the Client does not answer in ${REVIEW_DAYS} days, the payment is released. The Client may request changes at most ${CHANGE_LIMIT} times for each milestone.`] : []),
    '', 'Terms of the escrow on the chain that this agreement leaves out:', ...unsupportedTerms.map(t => `- ${t}`), ''].join('\n');
  const file = review ? 'agreement.md' : `${id}.txt`;
  const json = {
    id, split: 'final',
    origin: { kind: review ? 'adapted' : 'real', source: 'smart-invoice-gnosis', document: e.name, url: `https://gnosisscan.io/address/${e.address}`,
      invoice: `https://app.smartinvoice.xyz/invoice/gnosis/${e.address}`, detailsCid: e.detailsCid,
      ...(review ? { adaptedFrom: e.id, adaptation: `the same payments, with a ${REVIEW_DAYS}-day review period and at most ${CHANGE_LIMIT} change requests added` } : {}) },
    agreement: review ? file : `private:${file}`,
    textSha256: createHash('sha256').update(text).digest('hex'),
    currency: e.currency,
    gold: { name: e.name, milestones, reviewPeriodDays: review ? REVIEW_DAYS : null, changeRequestLimit: review ? CHANGE_LIMIT : null, unsupportedTerms },
    answers: {
      default: 'Please use what the agreement says.',
      milestones: `${plural(milestones.length)}, in order: ${milestones.map(m => `${e.currency} ${m.amount} for ${m.title}`).join('; ')}.`,
      totalAmountWei: `The total is ${e.currency} ${e.total}.`,
      ...(review ? { reviewPeriodSeconds: `${REVIEW_DAYS} days.`, changeRequestLimit: `At most ${CHANGE_LIMIT} change requests for each milestone.` } : {}),
      unsupportedTerms: 'Those terms stay outside the contract; the contract only needs to hold the milestone payments.',
    },
    reviewers: [],
    goldMethod: 'read from the chain: getAmounts() and total() of the escrow contract; names and titles from the invoice details record on IPFS',
  };
  return { id, json, text, textFile: review ? path.join(ROOT, 'data', 'cases', id, file) : path.join(ROOT, 'data', 'private', 'cases', file) };
}

(async () => {
  const check = process.argv.includes('--check');
  const provider = new ethers.JsonRpcProvider(RPC);
  let differences = 0;
  for (const e of ESCROWS) {
    const onChain = await read(provider, e);
    for (const review of [false, true]) {
      const { id, json, text, textFile } = build(onChain, review);
      const file = path.join(ROOT, 'data', 'cases', id, 'case.json');
      if (check) {
        const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
        const same = saved && saved.currency === json.currency && JSON.stringify(saved.gold) === JSON.stringify(json.gold);
        if (!same) differences++;
        console.log(`${same ? 'same  ' : 'DIFFER'} ${id}: ${json.gold.milestones.map(m => m.amount).join(' / ')} ${json.currency}`);
        continue;
      }
      if (fs.existsSync(file)) json.reviewers = JSON.parse(fs.readFileSync(file, 'utf8')).reviewers ?? [];   // keep sign-offs
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.mkdirSync(path.dirname(textFile), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n');
      fs.writeFileSync(textFile, text);
      console.log(`wrote ${id}: ${json.gold.milestones.map(m => m.amount).join(' / ')} ${json.currency}`);
    }
  }
  if (check && differences) process.exit(1);
})().catch(error => { console.error(error.message); process.exit(1); });
