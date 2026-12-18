# Agent 3 intent data and fine-tuning

Published models and data (all public):

- Adapter: [Agentic-AI-Group-8/agent3-qwen3-4b-intent-lora-formal-v1](https://huggingface.co/Agentic-AI-Group-8/agent3-qwen3-4b-intent-lora-formal-v1)
  (the same weights as `luyuanxu/agent3-qwen3-4b-intent-lora-formal-v1`, SHA-256 `41e7e512…`)
- Merged model, served on Modal for the hosted app: [Agentic-AI-Group-8/agent3-qwen3-4b-intent-merged-formal-v1](https://huggingface.co/Agentic-AI-Group-8/agent3-qwen3-4b-intent-merged-formal-v1)
- Training and validation data: [Agentic-AI-Group-8/agent3-milestone-intent-formal-v1](https://huggingface.co/datasets/Agentic-AI-Group-8/agent3-milestone-intent-formal-v1), also in `requests/` and `data/` here

Training: Qwen/Qwen3-4B-Instruct-2507 with 4-bit QLoRA (rank 16, alpha 32, dropout 0.05),
learning rate 1e-4, 3 epochs (`finetune/train.py`), on one RTX 3090 rented on Vast.ai. The
[Vast.ai deployment](VAST_DEPLOYMENT.md) documents the pinned model, the Agent 3 connection and a
live HTTP smoke test.

## Training and validation corpus

The 2026-12-06 release contains **500 training and 50 validation records**.
Both splits cover all eight intents, all 12 eligible development contracts
and agreements with one to five milestones.

| Split | English | Spanish | Chinese | Without review | With review | Distinct seeds represented |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Train | 447 | 27 | 26 | 296 | 204 | 196 |
| Validation | 44 | 2 | 4 | 29 | 21 | 25 |

The collection opened 95 public pages. Of 224 evidence-matched candidate
seeds, a separate grounding check retained 179 and normalized deduplication
removed one. The **244 seeds** include 84 from forums, 94 from platform help
and 66 generated scenarios. The 178 source-derived seeds come from 85
pages across Reddit, Upwork, Freelancer, Fiverr, Escrow.com, Guru and
PeoplePerHour. No source-backed claim scenario survived the grounding check.
All 14 provider-claim seeds are generated adaptations of the escrow's manual
claim operation. Platform examples of automatic disbursement were excluded
from that class.

Across both passes, 1,336 rewrites yielded 1,328 teacher calls. Eight rewrites
lacked a scheduled-payment cue recognized by the rules. The teacher agreed
with the code on 1,283 of 1,328 labels (96.61%). The 45 disagreements were
intent mismatches. Before publication, the semantic check excluded 327
candidates matching frozen questions and 199 matching selected validation
questions. The wording check removed 14 more, and 193 eligible surplus items
were omitted when selecting the final 550. The API reported 1,855,923 tokens
across extraction, grounding, rewriting, teacher checks, embedding and
paraphrase audits, including the initial audit before replenishment. The
per-stage counts and full breakdowns by class, source, style, state and
reference are in `stats.json` under `corpus`.

Training contains 67 typo-style, 68 indirect and 63 amount-bearing messages.
There are 136 title references, 80 “next” references, nine nonexistent
milestone numbers, three harmless prompt-injection messages, and 23 chat
messages. The 50-item validation split includes all seven rewrite styles.
The injection and nonexistent-number scenarios occur in training only.

`seeds.json` is the seed inventory. Each source-derived seed records its URL,
access date, speaker, situation and an original first-person request. Source
passages and API receipts stay in `data/private/agent3-finetune/corpus/`.
Supplemental scenarios are marked `generated`. Each source page and each seed
belongs to one split, assigned before any rewrites. Source situations are
adapted to the development agreements. The original platforms have different
escrow features and payment policies.

`requests/train.json` and `requests/valid.json` contain the complete records.
`data/train.jsonl` and `data/valid.jsonl` contain the corresponding
system/user/assistant messages for fine-tuning. The assistant message is a
serialized intent label. The separate `expect` field in each request comes
from the production rules. The earlier 24/5 pilot files are available at
commit `f0e6ef8`.

For each candidate, code sets the contract, synthetic state, intent, milestone
reference, input language and style first. The writer receives the seed and
these constraints. A separate gpt-6.1-sol call sees only the frozen classifier
prompt and its normal rendered input. A disagreement drops the candidate.
This selection can remove genuinely difficult cases when the teacher is wrong.
All classifier outputs use `language: en` irrespective of the input language.
The recorded style describes the requested rewrite. References, amounts,
sentence breaks and input language receive additional programmatic checks.

Leakage checks use normalized text with a bidirectional SequenceMatcher cutoff
of 0.88. The semantic audit separately retrieves multilingual embedding
neighbors and asks a fresh comparison call about translations and paraphrases.
For each candidate it checks the nearest two messages, plus neighbors through
rank six with cosine similarity of at least 0.80. Each legacy question also
retrieves four candidate neighbors per input language. It checks candidates against
the 32 legacy, 80 synthetic and 40 blind questions, then checks training
candidates against selected validation messages. Retrieved questions are only
passed to the comparison call. This is a near-duplicate screen with limited
retrieval depth and can miss more distant paraphrases.

With the project dependencies, NumPy and lingua-language-detector 2.2.0
installed, run the offline data check from the repository root:

    python -m finetune.agent3.check_corpus

To regenerate from the published seeds with API access, run
`python -m finetune.agent3.corpus_candidates --wave 0`, then
`python -m finetune.agent3.build_corpus`. Additional candidate waves, if
needed, use the missing class counts. Writing and independent labeling use
gpt-6.1-sol. Retrieval uses text-embedding-3-small. The generator uses the
project test-chain fixture and deterministic per-candidate random seeds.
Amounts in wei and review windows are synthetic. Model wording can vary on a
fresh run. The published files have SHA-256 hashes in `stats.json`.

## Frozen evaluation sets

`requests/test.json` has 80 synthetic items and `requests/blind.json` has 40
independently authored items. Each of the four agreements in
`heldout_contracts.json` contributes 20 test items and 10 blind items. All eight
intents occur in both files. The existing 32 cases remain a separate benchmark.
`FROZEN.json` pins the exact bytes of all three files after the pilot and before
formal retraining. Run the checks from the repository root:

    python -m finetune.agent3.verify_holdouts

Snapshots use milestone titles and ordering from development case records.
Fixture amounts are one trillion wei per unit of the source amount. A fixed
seed (20261206 plus the contract identifier) sets a synthetic chain time and
review window for each agreement. All addresses, receipts and review states
are fixtures. The change count is visible to the rules; the classifier sees
only the output of the production `build_user`. One synthetic pair deliberately
has the same classifier input and label but different remaining change allowances.
Each record includes the contract ID, seed, snapshot, message, input and label;
`expect` is the result of applying the production rules to that label.

Synthetic labels are computed from a scenario and a milestone reference before
scoring. The blind writer was a fresh, history-free gpt-6.1-sol session. It saw
only a compact account of the four projects and their possible states,
plain-language intent descriptions and the escrow's capabilities. It made no
tool calls. The writer and the designated teacher use the same model family and
version. The 40 messages, labels and `writerExpect` judgments were retained
as written, including the out-of-range number in bt-030. Three differences
between the writer's expected behavior and the rules are recorded in
`blind_rule_mismatch.json`. No deployed model predictions were used to select
either set. During preparation both sets were also checked against the 40
previously saved local pilot blind questions using the pilot similarity cutoff.

### Teacher agreement

On 2026-12-06, gpt-6.1-sol independently classified all 120 frozen items,
one Responses API call per item. Each call received the production SYSTEM and
the rendered user input. The comparison used intent and milestone ID for the
five action classes and intent alone for query, unsupported and unclear.

| Frozen set | Agree / reviewed | Agreement | Disagree | Input tokens | Output tokens | Total tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Synthetic test | 78 / 80 | 97.5% | 2 | 45,447 | 2,837 | 48,284 |
| Independent blind | 36 / 40 | 90.0% | 4 | 22,543 | 1,931 | 24,474 |
| Combined | 114 / 120 | 95.0% | 6 | 67,990 | 4,768 | 72,758 |

Three disagreements were solely about the milestone ID. The other three
involved the intent, including two requests for scheduled payments. In
bt-030 the blind writer kept the requested installment number 6 and the
teacher returned a null ID because the agreement had only three installments.
All original questions and labels are retained.

`teacher_review.json` records both labels and the API-reported token usage
for each item. The two split-specific lists are `test_disagree.json` and
`blind_disagree.json`. For the later model comparison, report both the
full 40-item blind set and the 36 IDs in
`stats.json` under `holdouts.blind.teacherReview.agreementSubsetIds`.
The table measures agreement with frozen labels. Student model evaluation
is a separate run.

Run `python -m finetune.agent3.review_holdouts` with project API access
to reproduce the review procedure. It verifies the frozen files and prompt,
and resumes completed calls from the private local cache.

## Earlier pilot

From the repository root with project Python dependencies installed:

    python -m finetune.agent3.pilot preview
    python -m finetune.agent3.pilot calibrate

Preview verifies the frozen prompt file and renders eleven illustrative records across
all eight classes. Milestone titles come from a development agreement. Amounts and
review windows are synthetic. Four records adapt situations from three opened
Upwork Help pages. The other seven are generated examples. See
`PILOT_TRAINING.md` for the 24 training and 5 validation rewrites.

Calibration requires authorized Responses API access to gpt-6.1-sol. It sends
30 v1 provider-delivery messages, collects labels and token usage, and writes
calibration.json. The recorded calibration and adopted convention are in
`calibration.json` and `LABELING.md`.

Run cross-split checks again when adding any new training requests.

## Formal three-model evaluation

The [comparison table](../../experiments/agent3-formal-v1/summary.md) links the
predictions and all errors. Every model gets the same 152 production prompts.
The 36 teacher-agreed blind items are a slice of the original 40 predictions.

Run `python -m finetune.agent3.score_formal` from the repository root to
validate the published predictions against the frozen cases and regenerate the
tables without model access. To repeat inference, use a fresh checkout, the
project Python dependencies, Python 3.11, PyTorch 2.8.0 (used by the token
enforcer integration), and the inference package versions listed in
`experiments/agent3-formal-v1/summary.md`.
On an Apple Silicon Mac, set `BASE_DIR` to the original Hugging Face weights,
`MLX_DIR` to the local conversion output, and `ADAPTER_DIR` to the formal
adapter. The conversion uses the [MLX LM CLI](https://github.com/ml-explore/mlx-lm).

```bash
hf download Qwen/Qwen3-4B-Instruct-2507 --revision cdbee75f17c01a7cc42f958dc650907174af0554 --local-dir "$BASE_DIR"
hf download luyuanxu/agent3-qwen3-4b-intent-lora-formal-v1 --revision 3fc63822835e82debd2401117d189f7f3ac8c125 --local-dir "$ADAPTER_DIR"
python -m mlx_lm convert --hf-path "$BASE_DIR" --mlx-path "$MLX_DIR" --quantize --q-bits 4 --q-group-size 64 --q-mode affine
python -m finetune.agent3.verify_holdouts
python -m finetune.agent3.formal_eval hosted
python -m finetune.agent3.formal_eval base --base-dir "$BASE_DIR" --mlx-dir "$MLX_DIR"
python -m finetune.agent3.formal_eval formal --base-dir "$BASE_DIR" --mlx-dir "$MLX_DIR" --adapter-dir "$ADAPTER_DIR"
python -m finetune.agent3.score_formal --from-cache
```

The hosted run uses the production OpenAI settings and needs `OPENAI_API_KEY`.
The adapter is public, so downloading it needs no token. Completed predictions
are checkpointed per item under `data/private/agent3-finetune/formal-eval-v1/`.
Use a fresh cache for a new experiment.
