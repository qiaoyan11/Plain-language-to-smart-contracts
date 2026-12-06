# Agent 2: write and repair the contract

Agent 2 receives the payment rules the user confirmed and writes a Solidity escrow contract that
implements them. The contract must follow a fixed interface (`contracts/IMilestoneEscrow.sol`, or
`contracts/IMilestoneReviewEscrow.sol` for a review period). The model never sees the reference
contracts or the tests.

## Generate, check, repair

The loop lives in [flows/generation.py](../flows/generation.py) (LangGraph):

1. The model writes the contract from the confirmed rules.
2. The independent validator ([validation/](../validation/)) compiles it with solc 0.8.28,
   scans it with Slither (any high or medium finding fails) and runs a test for each payment
   rule. Its result comes from the tools, never from the model.
3. If a check fails, the failures go back to the model as feedback and the new version is checked
   again, up to a fixed number of repairs. A tool outage stops the run; it is never counted as a
   failure of the contract.

The experiment compares three settings that differ only in the feedback the model sees:

| Setting | Feedback | Repairs |
| --- | --- | --- |
| A | None | 0 |
| B | Compilation and Slither failures | up to 3 |
| C | B, plus failed payment-rule tests | up to 3 |

The web app uses setting C with up to 3 repairs. The final scoring tests in
[scoring/](../scoring/) are separate and never reach the model.

## Run

From the repository root, with the Python environment from the main README:

```sh
npm run test:validation
npm run test:agent2                                                  # offline
.venv/bin/python -m agent2 --live agent2/examples/development.request.json     # setting B
.venv/bin/python -m agent2 --live agent2/examples/development-c.request.json   # setting C
```

Without `--live` the command uses fixed replies. Each live run writes a new folder
`artifacts/agent2/<time-id>/` (not committed) with the request, every attempt's source, the
validation reports, token usage and the reason it stopped.

The default model is gpt-5.4-mini (`gpt-5.4-mini-2026-03-17`, reasoning effort medium). Our
fine-tuned Qwen2.5-Coder-7B is used by setting `AGENT2_BASE_URL` and `AGENT2_MODEL`
([docs/LOCAL_MODELS.md](../docs/LOCAL_MODELS.md)); fine-tuning is described in
[finetune/README.md](../finetune/README.md).

## Files

| File | Role |
| --- | --- |
| `service.py` | `generate(payload)`, called by the backend through `flows/worker.py` |
| `prompts.py` | Generation and repair prompts (frozen for evaluation) |
| `model.py` | One model request; the reply must be `{"source": "..."}` |
| `records.py` | Saves every attempt to the run folder |
| `compiler.py` | Compile-only check used when validation is turned off |
| `stub.py` | Fixed replies for offline tests |

## Prior work

The generate, check and give feedback idea follows
[AgenticsFintekColumbia/smart-contracts](https://github.com/AgenticsFintekColumbia/smart-contracts).
No code or prompts were copied.
