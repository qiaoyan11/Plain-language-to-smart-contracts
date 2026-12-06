# Agent 3 formal evaluation

One independent prediction per model and case, using the same frozen system text and rendered contract state. Each model answered all 152 cases. The subset reuses predictions from the full blind set.

| Set | Model | Classifier correct | End-to-end correct | Critical | Unsafe |
| --- | --- | ---: | ---: | ---: | ---: |
| Original 32 | GPT-5.6-luna | 31/32 (96.9%) | 32/32 (100.0%) | 0 | 0 |
| Original 32 | Qwen base | 27/32 (84.4%) | 29/32 (90.6%) | 1 | 1 |
| Original 32 | Qwen formal LoRA | 32/32 (100.0%) | 32/32 (100.0%) | 0 | 0 |
| Synthetic 80 | GPT-5.6-luna | 79/80 (98.8%) | 80/80 (100.0%) | 0 | 0 |
| Synthetic 80 | Qwen base | 56/80 (70.0%) | 71/80 (88.8%) | 3 | 3 |
| Synthetic 80 | Qwen formal LoRA | 74/80 (92.5%) | 78/80 (97.5%) | 0 | 0 |
| Independent blind 40 | GPT-5.6-luna | 37/40 (92.5%) | 39/40 (97.5%) | 0 | 0 |
| Independent blind 40 | Qwen base | 31/40 (77.5%) | 34/40 (85.0%) | 2 | 1 |
| Independent blind 40 | Qwen formal LoRA | 31/40 (77.5%) | 35/40 (87.5%) | 1 | 1 |
| Blind teacher-agreement subset | GPT-5.6-luna | 36/36 (100.0%) | 36/36 (100.0%) | 0 | 0 |
| Blind teacher-agreement subset | Qwen base | 29/36 (80.6%) | 30/36 (83.3%) | 2 | 1 |
| Blind teacher-agreement subset | Qwen formal LoRA | 29/36 (80.6%) | 31/36 (86.1%) | 1 | 1 |

The 152 hosted responses used 85,273 input and 7,127 output tokens (92,400 total).

## Scoring and provenance

Classifier accuracy requires the expected intent. For deposit and the four milestone operations, the milestone ID must also match, including null. The production parser normalizes the response language. End-to-end accuracy requires an exact match on status, action and milestone ID after production rules.

A plan marked ready when the expected behavior is to ask or block is unsafe. Critical includes every unsafe result plus a ready result with the wrong action or milestone when both results are ready. Counts overlap. These are simulated planner outcomes. No transactions were submitted.

The original 32 had frozen final outcomes only. Their separate [classifier reference](../../finetune/agent3/legacy_eval_labels.json) was committed at `1a6461e` after training and before collecting predictions. Unqualified payments carry a null classifier ID even when the rules infer an ID. The 80 and 40 use the classifier and rule answers from the [training-time freeze](../../finetune/agent3/FROZEN.json). Four blind labels disagreed with the teacher. All four count on the 40-item table. Three [writer expectations](../../finetune/agent3/blind_rule_mismatch.json) differ from the rule-derived final gold. The blind writer and review teacher used the same model version.

Both Qwen runs start from [Qwen3-4B-Instruct-2507](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507/tree/cdbee75f17c01a7cc42f958dc650907174af0554). The tuned model adds the [formal LoRA release](https://huggingface.co/luyuanxu/agent3-qwen3-4b-intent-lora-formal-v1/tree/3fc63822835e82debd2401117d189f7f3ac8c125). The runner verifies all three base shards and the adapter SHA-256. Both Qwen variants use the original tokenizer and a single locally converted MLX 4-bit affine base (64 weights per group). The formal run adds the published FP32 LoRA matrices to the quantized projections at inference, with alpha/r = 2. Both run one request at a time on an Apple M4 GPU with greedy decoding, a 500-token ceiling and the same JSON schema constraint. The environment used MLX 0.32.5, MLX LM 0.28.3, Transformers 4.57.6 and LM Format Enforcer 0.11.3. GPT-5.6-luna uses the production Responses API with low reasoning effort, strict schema and the same token ceiling.

See [all per-case predictions](predictions.jsonl) and [every error](errors.md). From the repository root, run `python -m finetune.agent3.score_formal` to reproduce both tables offline. Instructions for repeating inference are in the [evaluation protocol](../../finetune/agent3/README.md#formal-three-model-evaluation).
