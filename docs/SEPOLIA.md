# Sepolia

The app can put contracts on Sepolia, Ethereum's public test network, in two ways: the website
itself (`npm run demo:sepolia`), and a command that runs a saved contract end to end
(`npm run sepolia -- run`). Both use the same two test wallets from `.env`. Without them the
website uses its private local chain, as before.

## One-time setup

1. Get a Sepolia endpoint: in the Alchemy or Infura dashboard, create an app on Ethereum Sepolia
   and copy its HTTPS URL. Add it to `.env` as `SEPOLIA_RPC_URL=...`.
2. Run `npm run sepolia -- setup`. It adds two test wallets to `.env` (client and provider; the
   keys are never printed) and shows their addresses and balances.
3. Send Sepolia ETH to the client wallet from a faucet, for example the
   [Google Cloud Web3 faucet](https://cloud.google.com/application/web3/faucet/ethereum/sepolia)
   (Google sign-in). Some faucets, such as Alchemy's, require a mainnet balance. A few hundredths
   of test ETH cover several runs. For v2 contracts the provider wallet needs gas; the runner
   offers to send it a little from the client wallet first.
4. `npm run sepolia -- status` shows both balances.

## The website on Sepolia

```sh
npm run demo:sepolia
```

The same app as `npm run demo:live`, but deployment, deposit and every payment are Sepolia
transactions signed by the two test wallets, with Etherscan links on the project page. Each
transaction is signed and saved before it is broadcast. If Sepolia takes longer than two and a
half minutes, the page says so, keeps the transaction pending and refreshes itself until it is
mined; after a restart the server waits for the same transaction, or re-sends the same signed
bytes, and never signs it twice. One transaction runs at a time.

- Agreements above `SEPOLIA_MAX_TOTAL_ETH` (default 0.02 test ETH) are refused at confirmation;
  write small test amounts (for example "0.003 ETH") or raise the limit.
- The review period runs in real time; the "skip to the end of the review" button only exists on
  the private chain.
- The provider wallet signs deliveries and claims, so it needs a little test ETH for gas:
  `npm run sepolia -- fund-provider` sends it 0.005 from the client wallet.
- Sepolia projects are kept apart from local ones (`data/private/sepolia-demo`). On the hosted
  site, set `ACCORD_CHAIN=sepolia` and the three `SEPOLIA_*` variables; its projects go to
  `<ACCORD_DATA_DIR>/sepolia-state`. All visitors share the two test wallets.

## Run a saved contract from the command line

```sh
npm run sepolia -- run --scale 0.001
```

- Without `--run`, it takes the newest saved Agent 2 run under `artifacts/agent2` whose contract
  rebuilds byte for byte from its validated source. `--run <name>` picks another one;
  `--reference` (add `--review` for v2) uses the hand-written contract.
- `--scale` multiplies every milestone amount so the escrow fits test funds. The contract code is
  the same; the evidence file says the amounts were scaled. Without it, an agreement above
  `SEPOLIA_MAX_TOTAL_ETH` (default 0.02) is refused.
- `--agent3` lets Agent 3 plan each step from a plain-English request, exactly as on the website
  (paid model calls). Without it, each step is the known action, as with the page buttons.
- The runner shows each plan and asks before every transaction; `--yes` skips the questions.
- v1 contracts: deposit, then approve each milestone. v2 contracts: the provider marks each
  milestone delivered and the client approves it. Claims after an unanswered review period need
  the real period to pass, so they are not part of a run.

Each run writes `artifacts/sepolia/<label>/journal.json` and `evidence.md` with Etherscan links
for the contract and every transaction, and the final state read from the contract.

## Interrupted runs

Run the same command again. Every transaction is signed and saved to the journal before it is
broadcast, so a saved transaction is waited for, or re-sent as the same signed bytes, and never
signed twice. Before each step the runner reads the contract: a step that is already on chain is
skipped, and the contract rejects anything out of order.

## Safety

- Only chain 11155111 is accepted; any other endpoint is refused before anything is sent.
- The keys stay in `.env`. Error messages hide the endpoint URL and the keys.
- Test ETH only. Never put a mainnet key in `.env`.

## Tests

`npm run test:sepolia` runs the same code against a local Hardhat node and a fake Agent 3 model
on loopback. The command: a full run, a rerun that sends nothing, a signed transaction that never
reached the network, a nonce taken by another transaction, a v2 run planned by Agent 3, and the
refusals. The website API: public receipts verified after a restart, the spending limit, a slow
transaction that stays pending and blocks others until mined (also across a restart), and a
transaction the network dropped, sent again as the same transaction. No public network and no
paid model call is used.
