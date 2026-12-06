# Accord: plain-language agreements to smart contracts

Accord turns a service agreement written in everyday language into an escrow smart contract. The
contract holds the client's money and pays the provider one milestone at a time, according to the
rules both sides agreed to.

Final project of Group 8 for IEOR 4011, Agentic AI for Finance and OR, at Columbia University.

Live site: https://plain-language-to-smart-contracts-production.up.railway.app/ (ask the team for
an access key). It runs on Sepolia, Ethereum's public test network, so all amounts are test ETH.

## The problem

In milestone-based service work, one side has to trust the other: either the client pays before
the work is delivered, or the provider works before being paid. An escrow smart contract removes
that trust, but most clients and freelancers cannot write or audit one.

## What it does

A client types: *"I'm paying a design student $25 to make a logo for my bakery. $10 when I approve
the first sketch, $15 when she sends the final files."*

Accord turns this into a payment summary, asks for anything that is missing (for example the
provider's wallet), and waits for the user to confirm. It then writes a Solidity contract, checks
it automatically and deploys it. The client deposits the full amount once and releases each
payment when the work is approved. Every transaction has a receipt, and on Sepolia an Etherscan
link.

## How it works

Agents propose, code checks, and the user confirms every step that moves money.

1. **Describe.** The user writes the deal in their own words or uploads a contract (PDF, Word or
   text).
2. **Agent 1 drafts the payment rules:** who pays whom, the milestones and their amounts, and an
   optional review period. It converts other currencies to test ETH at a live rate, asks only
   for information that is missing, and lists the terms a contract cannot enforce.
3. **The user confirms the rules.** Nothing is built before this step.
4. **Agent 2 writes the contract** in Solidity from the confirmed rules only. An independent
   validator compiles it, scans it with Slither (any high or medium finding fails) and runs tests
   for each payment rule. Failures go back to Agent 2 for up to 3 repairs.
5. **Deploy.** When every check passes, the server deploys the contract automatically.
6. **Fund and pay.** The user presses a button or asks Agent 3 in plain words ("the logo looks
   good, pay for it"). Agent 3 only proposes an action; fixed rules check it against the
   contract's state. After the user presses Confirm, the server reads the contract again, signs
   with a test wallet and sends the transaction. The report is built from the on-chain receipt.

Two kinds of contract are supported:

- **Client approval:** the client approves each milestone in order, and each approval pays it.
- **With a review period:** the provider marks a milestone as delivered; the client approves it or
  asks for changes; if the client does not respond before the period ends, the provider can claim
  the payment. See [docs/REVIEW_PERIOD_V2.md](docs/REVIEW_PERIOD_V2.md).

## Architecture

```text
Browser (React)
   │
Node backend (backend/) ── saves drafts and projects, checks every action, signs transactions
   │                                     │
Python agents through one JSON bridge    Chain: a private local chain, or Sepolia
(flows/worker.py)                        through an Alchemy node (ethers.js)
   ├─ Agent 1: draft the rules
   ├─ Agent 2: write the contract ── validator (validation/): compile, Slither, clause tests
   └─ Agent 3: plan an action
```

Models:

- Agent 1: gpt-5.4-mini, or our fine-tuned Qwen3-4B.
- Agent 2: gpt-5.4-mini, or our fine-tuned Qwen2.5-Coder-7B.
- Agent 3: gpt-5.6-luna, or our fine-tuned Qwen3-4B.

The fine-tuned models run on cloud GPUs at Modal, or on a Mac with MLX
([docs/LOCAL_MODELS.md](docs/LOCAL_MODELS.md)). A model never signs a transaction or decides
whether a contract passed its checks.

## Repository map

| Folder | What it contains |
| --- | --- |
| [agent1/](agent1/) | Agent 1: reads the agreement, asks follow-up questions, outputs payment rules |
| [agent2/](agent2/) | Agent 2: writes and repairs the Solidity contract |
| [agent3/](agent3/) | Agent 3: turns a plain-language request into an action to confirm |
| [flows/](flows/) | The Python entry point and the LangGraph loop of generation, validation and repair |
| [validation/](validation/) | The independent validator used during generation |
| [backend/](backend/) | Node server: API, drafts, projects, chain access, access-key gateway |
| [frontend/](frontend/) | The web app |
| [contracts/](contracts/) | Hand-written reference contracts and the interfaces generated contracts must follow |
| [shared/](shared/) | Data formats exchanged between modules |
| [data/](data/) | Evaluation agreements with their correct answers, and data sources |
| [scoring/](scoring/) | Final scoring tests, kept hidden from Agent 2 |
| [experiments/](experiments/) | Experiment results |
| [finetune/](finetune/) | Fine-tuning of Agent 1 and Agent 2 |
| [scripts/](scripts/), [tests/](tests/) | Command-line tools and automated tests |
| [docs/](docs/) | Deployment, Sepolia, evaluation, local models, review period |

## Run it locally

You need Node 22 (22.12 or newer), Python 3.11 or newer (not 3.12.0) and an OpenAI API key.

```sh
npm ci
(cd frontend && npm ci)
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.lock.txt
cp .env.example .env        # then set OPENAI_API_KEY in .env
npm run demo:live
```

Open http://127.0.0.1:5173. Contracts run on a private chain inside the server, signed by two
built-in test accounts, so no wallet is needed. Model calls are billed to your OpenAI key.

- `npm run demo:web` starts the app without model calls; the hand-written reference demo at
  `/reference-demo` still works.
- `npm run demo:sepolia` uses Sepolia instead of the private chain. Setup:
  [docs/SEPOLIA.md](docs/SEPOLIA.md).
- Hosting with access keys (Railway): [docs/DEPLOY.md](docs/DEPLOY.md).

## Tests

None of these call a paid model.

```sh
npm test                 # reference contracts
npm run test:api         # backend API
npm run e2e              # data formats between Node and Python
npm run test:agent1      # also test:agent2, test:agent3, test:validation
npm run test:v2          # contracts with a review period
npm run test:sepolia     # Sepolia code against a local node
npm run test:eval        # evaluation pipeline
(cd frontend && npm test)
```

## Evaluation

- [docs/EVALUATION.md](docs/EVALUATION.md): what we measure and the command for each measurement.
- [data/cases/](data/cases/): the evaluation agreements. Real contracts come from CUAD and SEC
  EDGAR, and from Smart Invoice escrows deployed on public chains.
- [scoring/](scoring/): final tests, written from the agreements and never shown to Agent 2.
- [finetune/README.md](finetune/README.md) and
  [finetune/agent1/README.md](finetune/agent1/README.md): fine-tuning results for Agent 2 and
  Agent 1.
- [agent3/README.md](agent3/README.md): how Agent 3 is scored on 32 requests.

## Limits

- Test networks only. The two test wallets are held by the server; users do not sign with their
  own wallets yet.
- Two parties, one to five milestones, a full deposit up front, and payments in order, with an
  optional review period. Refunds, deadlines, disputes and partial payments are not supported;
  Agent 1 lists such terms as not enforced by the contract.
- Contracts pass automated checks but have not been audited by a person.
- Agent 3 does not know whether the client or the provider is speaking.

## Team

- **Jiahao Zhang**: project lead. Built the base pipeline and the end-to-end workflow, integrated
  the modules, prepared the data and coordinated the team.
- **Jiahao Wang**: Agent 1 fine-tuning and evaluation.
- **Xiangyi Zhu**: Agent 2 fine-tuning and evaluation.
- **Luyuan Xu**: Agent 3 fine-tuning and evaluation.

## License and data

Code under the [MIT License](LICENSE). Third-party agreements and their licenses:
[data/ATTRIBUTION.md](data/ATTRIBUTION.md).
