// Sepolia, the public Ethereum test network. Two test wallets come from .env and are never
// printed. Every transaction is signed and written to a journal before it is broadcast, and the
// escrow is read again before each step, so a crash or a rerun never sends a payment twice.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { JsonRpcProvider, Wallet, Contract, ContractFactory, Transaction, getCreateAddress, formatEther,
  parseEther } = require('ethers');

const ROOT = path.resolve(__dirname, '..');
const SEPOLIA_CHAIN_ID = 11155111n;
const EXPLORER = 'https://sepolia.etherscan.io';
const KEY = /^0x[0-9a-fA-F]{64}$/;
const KEY_NAMES = { clientKey: 'SEPOLIA_CLIENT_KEY', providerKey: 'SEPOLIA_PROVIDER_KEY' };

// KEY=value lines only; no interpolation. Values are returned, never logged.
function readEnvFile(file) {
  const values = {};
  if (!fs.existsSync(file)) return values;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    let value = match[2];
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '');
    values[match[1]] = value;
  }
  return values;
}

function readSettings({ env = process.env, envFile = path.join(ROOT, '.env') } = {}) {
  const file = readEnvFile(envFile);
  const get = name => String(env[name] || file[name] || '').trim();
  let maxTotalWei;
  try { maxTotalWei = parseEther(get('SEPOLIA_MAX_TOTAL_ETH') || '0.02'); }
  catch { throw new Error('SEPOLIA_MAX_TOTAL_ETH must be an amount of ETH, for example 0.02.'); }
  return { rpcUrl: get('SEPOLIA_RPC_URL') || get('TESTNET_RPC_URL'), clientKey: get('SEPOLIA_CLIENT_KEY'),
    providerKey: get('SEPOLIA_PROVIDER_KEY'), maxTotalWei, envFile };
}

// Adds any missing test wallet to .env. Returns the names added; the keys are never printed.
function createWallets(settings) {
  const lines = [];
  for (const [field, name] of Object.entries(KEY_NAMES)) {
    if (KEY.test(settings[field])) continue;
    if (settings[field]) throw new Error(`${name} in .env is not a 32-byte hex key. Fix or remove it; nothing was changed.`);
    lines.push(`${name}=${Wallet.createRandom().privateKey}`);
  }
  if (!lines.length) return [];
  const existing = fs.existsSync(settings.envFile) ? fs.readFileSync(settings.envFile, 'utf8') : '';
  const gap = existing && !existing.endsWith('\n') ? '\n' : '';
  fs.appendFileSync(settings.envFile, `${gap}# Sepolia test wallets, created by "npm run sepolia -- setup". `
    + 'Test funds only; never use these keys on mainnet.\n' + lines.join('\n') + '\n', { mode: 0o600 });
  return lines.map(line => line.split('=')[0]);
}

// Error text without the endpoint (it often carries an API key) or any private key.
function redactor(settings) {
  const secrets = [settings.rpcUrl, settings.clientKey, settings.providerKey].filter(value => value && value.length > 8);
  return text => secrets.reduce((out, secret) => out.split(secret).join('[hidden]'), String(text ?? ''));
}

// Asks the endpoint for its chain id. A failure says what the endpoint answered (HTTP status and
// the provider's own message), so a wrong key or a network not enabled for the key is visible.
async function chainIdAt(url) {
  let response;
  try {
    response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }), signal: AbortSignal.timeout(15000) });
  } catch (error) {
    throw new Error(`no answer: ${error.cause?.code || error.cause?.message || error.message || 'network error'}`);
  }
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not JSON; the start of the body is reported */ }
  if (response.ok && typeof data?.result === 'string') return BigInt(data.result);
  const message = data?.error?.message || data?.message || text.trim().slice(0, 200);
  throw new Error(`the endpoint answered HTTP ${response.status}${message ? `: ${message}` : ''}`);
}

// Opens the network and both wallets. Anything but Sepolia is refused; tests may allow one
// local chain id explicitly.
async function connect(settings, { allowChainId = null } = {}) {
  if (!settings.rpcUrl) throw new Error('Add SEPOLIA_RPC_URL (a Sepolia endpoint, for example from Alchemy or Infura) to .env. Nothing was sent.');
  for (const [field, name] of Object.entries(KEY_NAMES))
    if (!KEY.test(settings[field])) throw new Error(`${name} is missing or malformed in .env. Run: npm run sepolia -- setup`);
  let chainId;
  try { chainId = await chainIdAt(settings.rpcUrl); }
  catch (error) {
    throw new Error(`Could not use the endpoint in SEPOLIA_RPC_URL (${redactor(settings)(error.message)}). `
      + 'Check that it is a Sepolia URL with your key and that Sepolia is enabled for that key. Nothing was sent.');
  }
  if (chainId !== SEPOLIA_CHAIN_ID && (allowChainId === null || chainId !== BigInt(allowChainId)))
    throw new Error(`SEPOLIA_RPC_URL points to chain ${chainId}, not Sepolia (11155111). Nothing was sent.`);
  // No response cache: a receipt or nonce read a moment ago may already be out of date.
  const provider = new JsonRpcProvider(settings.rpcUrl, Number(chainId), { staticNetwork: true, cacheTimeout: -1 });
  provider.pollingInterval = settings.pollingMs ?? 4000;
  const client = new Wallet(settings.clientKey, provider), developer = new Wallet(settings.providerKey, provider);
  if (client.address === developer.address) throw new Error('The client and provider test wallets must be different.');
  const explorer = chainId === SEPOLIA_CHAIN_ID ? EXPLORER : null;
  return { provider, chainId: Number(chainId), client, developer, explorer,
    txLink: hash => explorer ? `${explorer}/tx/${hash}` : hash,
    addressLink: address => explorer ? `${explorer}/address/${address}` : address,
    close: () => provider.destroy() };
}

// One journal per run: the signed bytes of every transaction are saved before broadcast.
function openJournal(file, identity) {
  let data;
  if (fs.existsSync(file)) {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.version !== 1) throw new Error(`Unrecognized journal ${file}. It has been left as it is.`);
    for (const [key, value] of Object.entries(identity))
      if (data[key] !== value) throw new Error(`The journal ${file} belongs to a different ${key}. Choose another --label.`);
  } else data = { version: 1, ...identity, createdAt: new Date().toISOString(), steps: {}, replaced: [] };
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  };
  save();
  return { file, data, save, get: key => data.steps[key],
    set(key, values) { data.steps[key] = { ...data.steps[key], ...values }; save(); return data.steps[key]; },
    retire(key, reason) { data.replaced.push({ key, reason, ...data.steps[key] }); delete data.steps[key]; save(); } };
}

// Polls for the receipt itself rather than waiting for block events, which a quiet chain may never send.
async function waitForReceipt(provider, hash, timeoutMs) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const receipt = await provider.getTransactionReceipt(hash);
    if (receipt || Date.now() >= end) return receipt;
    await new Promise(resolve => setTimeout(resolve, provider.pollingInterval));
  }
}

// The next nonce from the endpoint itself (not a cache), never below one this process already used:
// a public endpoint can lag a block behind a transaction it has just mined.
const usedNonces = new Map();
async function nextNonce(provider, address) {
  const reported = Number(await provider.send('eth_getTransactionCount', [address, 'pending']));
  return Math.max(reported, (usedNonces.get(address) ?? -1) + 1);
}
const noteNonce = (address, nonce) => usedNonces.set(address, Math.max(nonce, usedNonces.get(address) ?? -1));

async function broadcast(provider, raw) {
  try { await provider.broadcastTransaction(raw); }
  catch (error) {
    // The same signed bytes may already be in the pool or mined: that is the same transaction.
    if (/already known|known transaction|already imported/i.test(String(error?.message))) return;
    throw error;
  }
}

// Sends one step at most once. A step with a saved hash is waited for (and its exact signed
// bytes re-broadcast if the network lost them); it is never signed again.
async function sendStep(net, journal, key, signer, request, { timeoutMs = 10 * 60 * 1000, log = () => {} } = {}) {
  let entry = journal.get(key);
  if (entry?.status !== undefined) return entry;
  if (entry?.raw) {
    const known = await net.provider.getTransaction(entry.hash);
    if (!known) {
      const used = await net.provider.getTransactionCount(entry.from, 'latest');
      if (used > entry.nonce) {
        journal.retire(key, 'Another transaction used this nonce; the step was checked again against the contract.');
        return null;
      }
      await broadcast(net.provider, entry.raw);
    }
  } else {
    const tx = await signer.populateTransaction({ ...request, nonce: await nextNonce(net.provider, signer.address) });
    const cost = BigInt(tx.gasLimit) * BigInt(tx.maxFeePerGas ?? tx.gasPrice) + BigInt(tx.value ?? 0);
    const balance = await net.provider.getBalance(signer.address);
    if (balance < cost)
      throw Object.assign(new Error(`The wallet ${signer.address} has ${formatEther(balance)} test ETH and needs about `
        + `${formatEther(cost)} for this step. Add Sepolia ETH from a faucet, then run the same command again. Nothing was sent.`),
      { code: 'NEEDS_FUNDS' });
    const raw = await signer.signTransaction(tx);
    const parsed = Transaction.from(raw);
    entry = journal.set(key, { hash: parsed.hash, nonce: parsed.nonce, from: signer.address, raw,
      signedAt: new Date().toISOString(),
      ...(parsed.to === null ? { expectedAddress: getCreateAddress({ from: signer.address, nonce: parsed.nonce }) } : {}) });
    noteNonce(signer.address, parsed.nonce);
    try { await broadcast(net.provider, raw); }
    catch (error) {
      if (!await net.provider.getTransaction(parsed.hash).catch(() => null)) journal.retire(key, 'The network refused the transaction.');
      throw error;
    }
  }
  log(`  waiting for the network: ${net.txLink(entry.hash)}`);
  const receipt = await waitForReceipt(net.provider, entry.hash, timeoutMs);
  if (!receipt) throw Object.assign(new Error(`Still waiting for ${net.txLink(entry.hash)}. Run the same command again later; `
    + 'it continues from here and does not send anything twice.'), { code: 'PENDING' });
  return journal.set(key, { status: receipt.status, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed.toString(),
    ...(receipt.contractAddress ? { contractAddress: receipt.contractAddress } : {}), minedAt: new Date().toISOString() });
}

// The escrow as Agent 3 and the operation checks see it, read at one block.
// A public endpoint spreads requests over several nodes, and one of them may not have the newest
// block yet ("Unknown block number", "header not found"). Such a read is repeated briefly; any
// other error is thrown at once.
const LAGGING_NODE = /unknown block|header not found|block not found|missing trie node/i;
async function retryLagging(read, { tries = 20, waitMs = 1000 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try { return await read(); }
    catch (error) {
      const text = `${error?.error?.message ?? ''} ${error?.message ?? ''}`;
      if (attempt >= tries || !LAGGING_NODE.test(text)) throw error;
      await new Promise(resolve => setTimeout(resolve, waitMs));
    }
  }
}

async function readSnapshot(net, project, abi) {
  if (!project.contractAddress) return structuredClone(project);
  return retryLagging(async () => {
    const contract = new Contract(project.contractAddress, abi, net.provider);
    const call = (name, ...args) => contract.getFunction(name)(...args);
    // Read at a block that includes every transaction already recorded; an endpoint may lag a moment.
    const floor = Math.max(0, ...project.transactions.map(tx => tx.blockNumber));
    let blockTag = Number(await net.provider.send('eth_blockNumber', []));
    for (let tries = 0; blockTag < floor && tries < 60; tries++) {
      await new Promise(resolve => setTimeout(resolve, net.provider.pollingInterval));
      blockTag = Number(await net.provider.send('eth_blockNumber', []));
    }
    if (blockTag < floor) throw new Error('The network endpoint is behind the transactions already sent. Try again shortly.');
    const review = abi.some(item => item.type === 'function' && item.name === 'claimMilestone');
    const milestones = await Promise.all(project.milestones.map(async m => ({ id: m.id, title: m.title,
      amountWei: (await call('milestoneAmount', m.id, { blockTag })).toString(),
      paid: await call('isPaid', m.id, { blockTag }),
      ...(review ? { deliveredAt: Number(await call('deliveredAt', m.id, { blockTag })),
        changeRequests: Number(await call('changeRequests', m.id, { blockTag })) } : {}) })));
    return { ...structuredClone(project), milestones,
      clientWallet: await call('client', { blockTag }), developerWallet: await call('provider', { blockTag }),
      totalAmountWei: (await call('totalAmount', { blockTag })).toString(),
      funded: await call('funded', { blockTag }),
      escrowBalanceWei: (await net.provider.getBalance(project.contractAddress, blockTag)).toString(),
      ...(review ? { review: { periodSeconds: Number(await call('reviewPeriod', { blockTag })),
        changeRequestLimit: Number(await call('changeRequestLimit', { blockTag })),
        chainTime: Number((await net.provider.getBlock(blockTag)).timestamp) } } : {}) };
  });
}

function deployRequest(artifact, net, milestones) {
  const factory = new ContractFactory(artifact.abi, artifact.bytecode, net.client);
  return factory.getDeployTransaction(net.client.address, net.developer.address, milestones.map(m => BigInt(m.amountWei)));
}

function actionRequest(net, address, abi, action, milestoneId, valueWei) {
  const contract = new Contract(address, abi, net.provider);
  return action === 'deposit' ? contract.getFunction('deposit').populateTransaction({ value: BigInt(valueWei) })
    : contract.getFunction(action).populateTransaction(milestoneId);
}

const bytecodeHash = bytecode => 'sha256:' + createHash('sha256').update(bytecode).digest('hex');

module.exports = { SEPOLIA_CHAIN_ID, EXPLORER, readEnvFile, readSettings, createWallets, redactor, connect, openJournal,
  sendStep, broadcast, waitForReceipt, nextNonce, noteNonce, retryLagging, readSnapshot, deployRequest, actionRequest, bytecodeHash };
