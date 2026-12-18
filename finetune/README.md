# Agent 2 fine-tuning

This folder contains the data and the tools to fine-tune an open code model for
Agent 2. Agent 2 writes Solidity source from a confirmed specification.

Owner: Xiangyi Zhu.

## 1. Purpose

The fine-tuned model replaces the hosted model of Agent 2 (the hosted app serves
it on Modal). `docs/LOCAL_MODELS.md` gives the server settings.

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

## 3. Status

| Item | Status |
| --- | --- |
| Specification generator and fixed splits (`specs.py`) | Complete |
| Teacher data (`data/teacher/`, 90 records) | Complete |
| Training files (`data/train.jsonl`, `data/valid.jsonl`) | Complete |
| Offline tests (`tests/finetune_test.py`, 8 tests) | Pass |
| Training (`train.py`) | Complete. One run on an RTX 5080 (16 GB), 3 epochs, approximately 19 minutes. |
| Evaluation of the base model and the fine-tuned model | Complete on the 30 synthetic test specifications. See section 6. |
| Base model with the code fence removed (section 5.3, step 5) | Complete in the cloud run. See section 6.2. |
| Cloud run of the full procedure (section 5.9) | Complete. See section 6.2. |
| Published adapter | https://huggingface.co/nickzhu52/agent2-escrow-qwen2.5-coder-7b-lora (from the cloud run) |
| Merged model (`docs/LOCAL_MODELS.md`) | Public at [Agentic-AI-Group-8/accord-agent2](https://huggingface.co/Agentic-AI-Group-8/accord-agent2) (from the cloud run) |
| Hosted model gpt-5.4-mini on the same test set | Complete (report, Table 2) |
| Evaluation on the team agreements in `data/cases` (section 5.8) | Development split: complete, 1 run per case and setting (section 6.4). Final split, frozen as eval-v1 (`data/cases/FROZEN.json`): complete, 3 runs per case and setting (report, Table 3). |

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
- The specifications are synthetic. They are not real agreements; the real
  agreements are kept for evaluation.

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

1. Clone the repository.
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
5. Do steps 1 to 4 again with `--strip-fence` on the server and the label
   `base-7b-nofence`. The base model puts its JSON in a Markdown code fence, and
   the parser of Agent 2 refuses that. This run shows the quality of its
   Solidity apart from the format fault. Report the two runs.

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

Copy the result files into `finetune/results/` and commit them. Do not
commit `checkpoints/`.

### 5.8 Evaluate on the team agreements

`docs/EVALUATION.md` gives the team experiment. It uses the agreements in
`data/cases` and the final scoring tests. The agreements have two splits:
development and final. Use the development split for a trial. Use the final
split for the report, and only when the team has frozen it.

1. Start the server with the adapter (section 5.5, step 1).
2. Set `AGENT2_BASE_URL` and `AGENT2_MODEL=coder-ft`.
3. Run `npm run experiment -- run --name ft-7b-final --split final --model-label qwen2.5-coder-7b-ft`.
4. Run `npm run experiment -- report --name ft-7b-final`.
5. Do steps 1 to 4 for the base model with a different name and label.

For a trial, use `--split development` and a different name (for example
`ft-7b-dev`). The results go to `experiments/<name>/`. Commit that folder.

### 5.9 Run the procedure in the cloud (Modal)

Use this procedure when no local NVIDIA GPU is available. Modal
(https://modal.com) rents a GPU for each run. `modal_run.py` runs the commands
of sections 5.3 to 5.5 there.

Prerequisites:

- A Modal account with a payment method, and the Modal client logged in.
- For step 5 only: a Modal secret with the name `huggingface` that contains
  `HF_TOKEN` (a Hugging Face token with write access).

Steps, from the repository root:

1. Run `modal run finetune/modal_run.py::check`. The offline tests must pass.
2. Run `modal run --detach finetune/modal_run.py::base_evals`.
3. Run `modal run --detach finetune/modal_run.py::train_and_eval`. Steps 2 and 3
   can run at the same time.
4. When the two runs stop, run
   `modal volume get agent2-finetune eval/ finetune/results/modal/`.
5. To publish the adapter, run
   `modal run finetune/modal_publish.py --repo USER/NAME`. `MODEL_CARD.md`
   becomes the README of the model repository.

The image does not contain `.env`, keys, `data/private` or Git data.
`modal run finetune/modal_run.py::sample_replies` prints raw replies of the
base model for the failure analysis.

To do section 5.8 in the cloud:

1. Run `modal run --detach finetune/modal_run.py::team_experiment`. This runs
   the fine-tuned model and then the base model on the development split, one
   run for each agreement and setting. The names are `ft-7b-dev` and
   `base-7b-dev`.
2. When the run stops, run
   `modal volume get agent2-finetune experiments/ft-7b-dev/ experiments/` and
   the same command for `base-7b-dev`.
3. For the final split, add `--split final --runs 3 --tag final` to the
   command of step 1. The names are then `ft-7b-final` and `base-7b-final`.

To upload the merged model for the Mac demo (`docs/LOCAL_MODELS.md`, step 1),
run `modal run --detach finetune/modal_publish.py::merged --repo ORG/NAME`.
The token in the Modal secret must have write access to that organization.
The repository is created private; `Agentic-AI-Group-8/accord-agent2` was made public afterwards.

## 6. Results

### 6.1 Local run (2026-11-28, RTX 5080)

Base model: `Qwen/Qwen2.5-Coder-7B-Instruct`, 4-bit. Test set: 30 synthetic
specifications (15 v1, 15 v2). Maximum 3 repairs. One run for each model.
The result files are in `finetune/results/`.

| Measure | Base model | Fine-tuned model |
| --- | --- | --- |
| Reply accepted by the parser | 0 of 30 | 30 of 30 |
| First attempt compiles | 0 of 30 | 29 of 30 |
| First attempt has no blocking Slither finding | 0 of 30 | 29 of 30 |
| First attempt passes all clause tests | 0 of 30 | 26 of 30 |
| Validated on the first attempt | 0 of 30 | 26 of 30 (v1 15 of 15, v2 11 of 15) |
| Validated after repair | 0 of 30 | 26 of 30 |
| Blocking Slither findings, first and last attempt | no source | 0 and 0 |
| Mean model calls | 1.0 | 1.4 |
| Mean time for each specification | 24 s | 102 s |

Training: validation loss 0.0439, 0.0393, 0.0366 after epochs 1, 2 and 3.
Peak GPU memory 10.1 GB.

Failure analysis:

- **Base model.** All 30 replies had the JSON in a Markdown code fence. The
  parser of Agent 2 refused them (`MODEL_FORMAT`), and no repair ran. Thus 0 of
  30 is a format result. It does not show the quality of the Solidity. Section
  5.3, step 5 measures that.
- **Fine-tuned model, v2.** 4 of 15 v2 specifications failed. Three sources
  compiled but failed the same four clause tests (deposit and access rules).
  One source did not compile (`SOLC_9582`, a member that does not exist). The
  failed specifications have 2 or 3 milestones and change-request limits 0, 1
  and 3. Specifications with the same values passed. The cause is not one
  specification type.
- **Repair.** The 4 failed specifications used all 3 repairs. Each repair gave
  the same failure codes. The fine-tuned model did not use the validator
  report. The training data has only 30 repair examples, and each repair answer
  is the final correct source, not a small change to the failed source.

### 6.2 Cloud run (2026-12-02, Modal, L40S)

This run did the full procedure again with the same data and settings. It made
a new adapter. The published adapter is from this run. The result files are in
`finetune/results/modal/`.

| Measure | Base model | Base model, code fence removed | Fine-tuned model |
| --- | --- | --- | --- |
| Reply accepted by the parser | 0 of 30 | 2 of 30 | 30 of 30 |
| First attempt compiles | 0 of 30 | 0 of 30 | 25 of 30 |
| Validated on the first attempt | 0 of 30 | 0 of 30 | 25 of 30 (v1 15 of 15, v2 10 of 15) |
| Validated after repair | 0 of 30 | 0 of 30 | 25 of 30 |
| Blocking Slither findings, first and last attempt | no source | 0 and 0 | 0 and 0 |
| Mean model calls | 1.0 | 1.13 | 1.5 |
| Mean time for each specification | 26 s | 30 s | 123 s |

Training: validation loss 0.0440, 0.0392, 0.0367. Approximately 10 minutes.
Peak GPU memory 10.1 GB.

Failure analysis:

- **Two training runs, two results.** The local run gave 26 of 30 and the cloud
  run gave 25 of 30. The validation loss is the same to three decimal places.
  The difference of one specification is in the range of run-to-run change.
  Specifications `v2-005`, `v2-009`, `v2-010` and `v2-013` failed in the two
  runs. `v2-002` failed in the cloud run only.
- **Fine-tuned model.** All 5 failures are v2 specifications, and all 5 have
  the compiler error `SOLC_9582` (a member that does not exist). In the local
  run, 3 of the 4 failures were clause test failures. The repairs changed
  nothing in the two runs.
- **Base model with the code fence removed.** 28 of 30 replies were still not
  JSON. In a sample of three raw replies, one was Solidity without JSON and
  one was JSON with quotation marks that were not escaped. The 2 replies that
  the parser accepted did not compile. Thus the format fault of the base model
  is more than the code fence. A server with guided decoding can remove the
  format fault; that result is not measured.

### 6.3 Examination of the training data (2026-11-30)


- No test specification, wallet address or milestone amount list is in the
  training specifications.
- The 109 training examples have 79 different answers (40 v1, 39 v2). The
  teacher does not write one fixed text: with addresses and numbers masked,
  two answers are 39% the same on average (v1) and 24% (v2).
- All agreements in the training data and the test data are synthetic. The
  contracts come from one teacher model. None of the data is from a real
  agreement or from public Solidity code.

### 6.4 Team agreements, development split (2026-12-03, Modal, L40S)

This is the team experiment of section 5.8 with the adapter of section 6.2.
The split has 16 real agreements: 2 from CUAD and 14 from SEC EDGAR. 14
agreements are v1 and 2 are v2. Each agreement has one run for each setting
(A, B, C), thus 48 runs for each model. The experiment starts from the gold
rules of each agreement. It does not use the agreement text or Agent 1. The
result files are in `experiments/ft-7b-dev/` and `experiments/base-7b-dev/`.

| Measure | Base model | Fine-tuned model |
| --- | --- | --- |
| Runs that pass all final scoring tests | 0 of 48 | 48 of 48 |
| Runs that compile | 0 of 48 | 48 of 48 |
| Runs that deploy on the local chain | 0 of 48 | 48 of 48 |
| Runs with a critical payment error | 48 | 0 |
| Blocking Slither findings, first and last attempt | no source | 0 and 0 |
| Repair rounds for each run | 0 | 0 |
| Mean time for each run | 34 s | 91 s |

Analysis:

- **Fine-tuned model.** Each first attempt passed the validator and all final
  scoring tests (8, 9 or 14 tests for each run). No run used a repair. Thus
  settings A, B and C give the same result, and this experiment does not show
  the effect of the repair feedback.
- **Base model.** Each run stopped with a model error: the reply was not in
  the JSON format (the same fault as in sections 6.1 and 6.2). No source went
  to the compiler. The summary counts each of these runs as a critical
  payment error.
- **Compared with the synthetic test set.** The fine-tuned model failed 5 of
  15 synthetic v2 specifications (section 6.2) and passed the 2 real v2
  agreements (6 runs). Six runs are too few to compare the two rates.

Limits of this result:

- It is the development split, with one run for each agreement and setting.
  The final split was run afterwards (report, Table 3).
- 14 of the 16 agreements are v1. Section 7 gives the limit of a v1 result.
- The input is the gold rules. The result is for Agent 2 only, not for the
  full flow from the agreement text.

## 7. Limits

- The parties and the amounts of a v1 contract are constructor arguments. A
  correct v1 contract thus does not depend much on the specification. The
  model learns the interface and when to add the review-period rules. Do not
  report this as general Solidity skill.
- `serve.py` does not enforce the JSON schema. A reply that is not
  `{"source": ...}` fails in the parser of Agent 2. This is the same for the
  base model and the fine-tuned model. A server with guided decoding (for
  example vLLM) can give different numbers.
- The teacher and the training data come from one model. The fine-tuned model
  can copy the faults of the teacher that the validator does not find.
- The test set is small (30 specifications). Run each configuration more than
  one time if the results are near each other.
- Section 6.4 covers the development split only; the final-split results are
  in the report (Table 3).
