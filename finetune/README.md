# Agent 2 fine-tuning

This folder contains the data and the tools to fine-tune an open code model for
Agent 2. Agent 2 writes Solidity source from a confirmed specification.

Owner: Xiangyi Zhu. Branch: `feature/agent2-finetune`.

## 1. Purpose

The team wants to replace the hosted model of Agent 2 with a local fine-tuned
model. `docs/LOCAL_MODELS.md` gives the server settings.

This work answers one question: does fine-tuning make a small open model write
contracts that pass the independent validator?

The course does not require fine-tuning. The course requires a test set that is
fixed before the work starts, a baseline, and a failure analysis. This work
obeys these rules.

## 2. Terms

- **Specification**: the confirmed payment rules (`ConfirmedSpec`).
- **v1 specification**: the client approves each milestone.
- **v2 specification**: v1 plus a review period after each delivery.
- **Teacher**: the hosted model `gpt-5.6-luna`. It writes the example contracts.
- **Validator**: the independent checks of the project (compilation, Slither,
  clause tests). Only the validator decides that a contract is correct.
- **LoRA**: Low-Rank Adaptation. It trains a small set of added weights and
  keeps the base model unchanged.
- **Adapter**: the file set that LoRA training writes.

## 3. Status (2026-11-28)

| Item | Status |
| --- | --- |
| Specification generator and fixed splits (`specs.py`) | Complete |
| Teacher data (`data/teacher/`, 90 records) | Complete |
| Training files (`data/train.jsonl`, `data/valid.jsonl`) | Complete |
| Evaluation tool (`evaluate.py`) | Complete. Tested with the hosted model on 1 specification. |
| Offline tests (`tests/finetune_test.py`, 7 tests) | Pass |
| Training script (`train.py`) | Written. **Not run.** |
| Local model server (`serve.py`) | Written. **Not run.** |
| Evaluation of the base model and the fine-tuned model | Not started |

`train.py` and `serve.py` were written on a computer without an NVIDIA GPU.
Only a syntax check was done. Expect to correct them on the first run.

## 4. Data

`specs.py` makes 120 synthetic specifications from fixed random seeds.

| Split | v1 | v2 | Use |
| --- | --- | --- | --- |
| train | 40 | 40 | Teacher examples for training |
| valid | 5 | 5 | Validation loss during training |
| test | 15 | 15 | Evaluation only |

Rules:

- The splits do not share a specification.
- `collect.py` refuses the test split. Do not put test specifications in
  training data or in a prompt.
- The specifications are synthetic. They are not real agreements. Say this in
  the report.

Teacher results: 89 of 90 specifications gave a validated contract (59 on the
first attempt). One training specification did not pass after 3 repairs and is
not used. The teacher used approximately 465,000 tokens.

Each model call of a validated record gives one example. The prompt is the exact
prompt that Agent 2 sent (first generation or repair). The answer is the
validated final source in the format `{"source": "<Solidity>"}`.

| File | Examples | Repair examples |
| --- | --- | --- |
| `data/train.jsonl` | 109 | 30 |
| `data/valid.jsonl` | 13 | 3 |

## 5. Procedure on a computer with an NVIDIA GPU

### 5.1 Prerequisites

- An NVIDIA GPU. 12 GB of GPU memory or more is sufficient for the 7B model in
  4-bit mode. With less memory, use `Qwen/Qwen2.5-Coder-3B-Instruct` or
  `Qwen/Qwen2.5-Coder-1.5B-Instruct`.
- The project environment from the main `README.md` (Node.js, Python, Slither).
  The evaluation needs the validator. On Windows, WSL2 with Ubuntu is the
  recommended environment.
- For the hosted baseline only: `OPENAI_API_KEY` in `.env`. Do not commit it.

### 5.2 Prepare

1. Clone the repository and check out `feature/agent2-finetune`.
2. Do the setup steps of the main `README.md`.
3. Run `npm run test:agent2` and
   `python -m unittest discover -s tests -p 'finetune_test.py'`. All tests must pass.
4. Install the PyTorch build for your CUDA version (https://pytorch.org/get-started/locally/).
5. Run `pip install -r finetune/requirements-train.txt`.

### 5.3 Evaluate the base model (baseline)

1. Start the server:
   `python -m finetune.serve --base Qwen/Qwen2.5-Coder-7B-Instruct --name coder-base --port 8001`
2. In a second terminal, set the Agent 2 server:
   `export AGENT2_BASE_URL=http://127.0.0.1:8001/v1 AGENT2_MODEL=coder-base`
3. Run `python -m finetune.evaluate --label base-7b --max-repairs 3`.
4. Stop the server.

### 5.4 Train

1. Run `python -m finetune.train --base Qwen/Qwen2.5-Coder-7B-Instruct --out checkpoints/agent2-7b`.
2. Make sure that the validation loss decreases. The script keeps the epoch
   with the lowest validation loss. `checkpoints/` is ignored by Git.

### 5.5 Evaluate the fine-tuned model

1. Start the server with the adapter:
   `python -m finetune.serve --base Qwen/Qwen2.5-Coder-7B-Instruct --adapter checkpoints/agent2-7b --name coder-ft --port 8001`
2. Set `AGENT2_MODEL=coder-ft` and keep `AGENT2_BASE_URL`.
3. Run `python -m finetune.evaluate --label ft-7b --max-repairs 3`.

### 5.6 Evaluate the hosted teacher (reference)

1. Remove `AGENT2_BASE_URL` and `AGENT2_MODEL` from the environment.
2. Run `python -m finetune.evaluate --label teacher-luna --hosted gpt-5.6-luna --max-repairs 3`.

### 5.7 Results

Each run writes `artifacts/finetune/eval/<label>.json`. The summary gives, for
all specifications and for v1 and v2 separately:

- the share of first attempts that pass each check, and that pass all checks;
- the share of specifications that are validated after repair;
- the number of Slither findings before and after repair;
- the mean number of model calls and the mean time.

Each attempt also has its failure codes. Use them for the failure analysis.

Copy the three result files into `finetune/results/` and commit them. Do not
commit `checkpoints/`.

## 6. Limits

- A correct v1 contract is almost the same for each specification, because the
  parties and the amounts are constructor arguments. The model learns a
  template and learns when to add the review-period rules. Do not report this
  as general Solidity skill.
- `serve.py` does not enforce the JSON schema. A reply that is not
  `{"source": ...}` fails in the parser of Agent 2. This is the same for the
  base model and the fine-tuned model. A server with guided decoding (for
  example vLLM) can give different numbers.
- The teacher and the training data come from one model. The fine-tuned model
  can copy the faults of the teacher that the validator does not find.
- The test set is small (30 specifications). Run each configuration more than
  one time if the results are near each other.
- The team test set from real agreements is not complete. When it is complete,
  run the fine-tuned model on it too.
