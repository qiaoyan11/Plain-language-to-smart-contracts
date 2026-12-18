# Accord: plain-language agreements to smart contracts

Accord turns a service agreement written in everyday language into an escrow smart contract. The
client deposits the money once, and the contract pays the provider one milestone at a time,
following the rules both sides confirmed.

This is Team 8's final project for IEOR 4011 (Agentic AI for Finance and OR) at Columbia.

Live site: https://plain-language-to-smart-contracts-production.up.railway.app/ (ask the team for
an access key). It runs on Sepolia, Ethereum's public test network, so all amounts are test ETH.

## How it works

Say a client writes: *"I'm paying a design student $25 to make a logo for my bakery. $10 when I
approve the first sketch, $15 when she sends the final files."*

1. **Agent 1** turns this into payment rules: who pays whom, each milestone and its amount, and an
   optional review period. It asks about anything that's missing, code checks every amount, and
   the user confirms.
2. **Agent 2** writes the Solidity contract from the confirmed rules. A validator compiles it,
   runs Slither and 24 clause tests, and sends any failure back for up to 3 repairs. The contract
   is deployed only if everything passes.
3. **Agent 3** lets the user run the contract in plain words, like "the sketch looks good, pay
   her". It only proposes an action. Fixed rules check it, the user confirms, and then the server
   signs and sends the transaction.

No model ever decides an amount or moves money. Each agent runs on a small fine-tuned model
(Qwen3-4B for Agents 1 and 3, Qwen2.5-Coder-7B for Agent 2) served on Modal, and can switch to a
hosted OpenAI model with one setting.

## Run it

You need macOS or Linux (on Windows, use WSL2), Node.js 22.12 or newer, Python 3.11 or newer
(not 3.12.0) and git.

```sh
git clone https://github.com/qiaoyan11/Plain-language-to-smart-contracts.git
cd Plain-language-to-smart-contracts
npm ci
(cd frontend && npm ci)
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.lock.txt
cp .env.example .env        # then add your OPENAI_API_KEY
npm run demo:live
```

Open http://127.0.0.1:5173. Contracts run on a private chain inside the server, so you don't need
a wallet. If you don't have an API key, `npm run demo:web` starts the same app with fixed agent
replies.

More options: Sepolia ([docs/SEPOLIA.md](docs/SEPOLIA.md)), our fine-tuned models
([docs/LOCAL_MODELS.md](docs/LOCAL_MODELS.md)) and hosting ([docs/DEPLOY.md](docs/DEPLOY.md)).
Keys go in `.env` only; nothing secret is committed.

## Tests

None of these call a paid model.

```sh
npm test && npm run test:api && npm run e2e
npm run test:agent1 && npm run test:agent2 && npm run test:agent3
npm run test:validation && npm run test:v2 && npm run test:sepolia && npm run test:eval
(cd frontend && npm test)
```

## Data

- **Evaluation:** 48 cases in [data/cases/](data/cases/). 22 are real service contracts from CUAD
  and SEC EDGAR, filed between 2013 and 2026. The other 26 come from Smart Invoice escrows on
  Gnosis Chain and Base. 16 are for development and 32 were frozen as the final set on 5 December
  2026. We commit the correct answers but not the contract texts; `npm run cases:restore`
  downloads them again. More in [data/README.md](data/README.md).
- **Training data** for all three agents is in [finetune/](finetune/).

All of it is about 10 MB.

## Models and results

All weights and datasets are public at
[huggingface.co/Agentic-AI-Group-8](https://huggingface.co/Agentic-AI-Group-8).

[docs/EVALUATION.md](docs/EVALUATION.md) explains how we evaluated and gives the commands. The
results are in:

- Agent 1: [finetune/agent1/results/](finetune/agent1/results/)
- Agent 2: [finetune/results/modal/](finetune/results/modal/) and
  [experiments/ft-7b-dev/](experiments/ft-7b-dev/)
- Agent 3: [experiments/agent3-formal-v1/](experiments/agent3-formal-v1/)
- End to end: [experiments/e2e-final-real/](experiments/e2e-final-real/)

## Where things are

- `agent1/`, `agent2/`, `agent3/`: the three agents
- `flows/`: the Python entry point and Agent 2's generate, check and repair loop
- `validation/`: the validator (compiler, Slither, clause tests)
- `backend/`, `frontend/`: the Node server and the web app
- `contracts/`: reference contracts and the interfaces generated contracts must follow
- `data/`, `scoring/`: evaluation cases and the final scoring tests
- `finetune/`, `experiments/`: fine-tuning and results
- `docs/`: deployment, Sepolia, evaluation, local models

## Limits

- Test networks only, and the server holds the two test wallets.
- One kind of deal: money goes from client to provider, milestone by milestone, with an optional
  review period. Refunds, partial payments and disputes aren't supported.
- The contracts pass automated checks but haven't been audited by a person.

## Team

- **Jiahao Zhang**: project lead. Designed the pipeline, built the web app, backend, generation
  loop, Sepolia execution and deployment, and built the evaluation cases.
- **Jiahao Wang**: fine-tuned and evaluated Agent 1.
- **Xiangyi Zhu**: fine-tuned Agent 2, ran the A/B/C experiment and froze the final set.
- **Luyuan Xu**: built Agent 3's training data, fine-tuned and evaluated Agent 3.

Code under the [MIT License](LICENSE). Data licences: [data/ATTRIBUTION.md](data/ATTRIBUTION.md).
