# Backend

A Node server (`npm run backend`, port 3001) between the web app, the Python agents and the
chain. It saves every draft and project, checks every action before it runs, and holds the two
test wallets that sign transactions. Agents only propose.

## Files

| File | Role |
| --- | --- |
| `server.cjs` | HTTP API, projects, deployment, deposits and payments, reading the contract state |
| `drafting.cjs` | Conversations with Agent 1: messages, draft versions, explicit confirmation |
| `generation.cjs` | Confirmed rule versions, starting Agent 2 runs (setting C, up to 3 repairs), polling |
| `operations.cjs` | Agent 3 plans: keeps each plan, checks the state again, then executes after confirmation |
| `python-bridge.cjs` | Runs `flows/worker.py` and checks every reply against the shared schema |
| `local-chain.cjs` | The private chain: Hardhat running inside this process, saved to disk |
| `sepolia.cjs` | Sepolia: two wallets from `.env`, a journal of signed transactions, Etherscan links |
| `state-store.cjs` | Saves projects and drafts to disk, with a lock so two processes cannot write at once |
| `saved-generation.cjs` | Reuses a saved Agent 2 result after a restart, only if it recompiles to the same bytecode |
| `gateway.cjs` | Hosted mode: access-key cover page, one workspace per key, a daily limit of model calls |
| `warm-models.cjs` | Wakes the model servers on Modal when someone opens the app |

## Modes

- `npm run backend`: no model calls. The hand-written reference demo works.
- `AGENT1_MODE=live AGENT2_MODE=live AGENT3_MODE=live npm run backend`: the three agents call
  their models. `npm run demo:live` sets this and also starts the web app.
- `npm run demo:sepolia`: the same, on Sepolia ([docs/SEPOLIA.md](../docs/SEPOLIA.md)).
- `npm run serve`: hosted mode behind the access-key gateway ([docs/DEPLOY.md](../docs/DEPLOY.md)).

Local data goes to `data/private/local-demo/` (not committed); a restart reloads the projects and
the chain.

## How a transaction is sent

After the user confirms an action, from a button or from Agent 3, the server reads the contract
again and refuses the action if the state has changed. It then signs with the client's wallet
(deposit, approval, change request) or the provider's wallet (delivery, claim). On Sepolia every signed
transaction is saved before it is broadcast, so a restart waits for the same transaction and
never signs it twice. A deployment uses only bytecode that passed every check.

API formats: [shared/PROJECT_API_V2.md](../shared/PROJECT_API_V2.md) and
[shared/GENERATION_API_V1.md](../shared/GENERATION_API_V1.md). Tests: `npm run test:api`.
