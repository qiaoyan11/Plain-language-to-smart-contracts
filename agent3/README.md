# Agent 3: plan an action on a deployed contract

Agent 3 reads one message, such as "the logo looks good, pay for it", and proposes one action on
the deployed escrow. The user must confirm the action before anything is sent. Agent 3 never
signs or sends a transaction.

The payment buttons on the project page do the same actions without a model. Both paths end at
the same confirmation step in the backend.

## How it decides

1. **The model only classifies.** It returns `{kind, milestoneId, language}`. `kind` is one of
   `query`, `deposit`, `acceptMilestone`, `submitDelivery`, `requestChanges`, `claimMilestone`,
   `unsupported` or `unclear`. `milestoneId` is set only when the message names a milestone by
   number, by title or as "next".
2. **Fixed rules decide** (`rules.py`), using the contract's current state. For example:
   - a deposit is possible only once, before any payment;
   - milestones are paid in order, so "pay it" means the next unpaid milestone, and a milestone
     that is already paid or out of order is refused;
   - asking to pay before the escrow is funded gets a question: deposit first?
   - delivery, change requests and claims exist only in contracts with a review period, and
     follow its timing;
   - refunds, a new payee, payments on a later date and payments made outside the escrow are
     refused, because the contract cannot do them.
3. **The result** has one of three statuses:

| Status | Meaning |
| --- | --- |
| `readyForConfirmation` | An action with its amount, sender and recipient, waiting for the user |
| `needsClarification` | One question; a short reply is read together with it |
| `blocked` | A refusal with the reason |

Replies are in English; requests can be in any language. A model error or a message over 2,000
characters is refused with a plain explanation.

After a confirmed transaction, `report.py` writes the result from the transaction receipt and the
contract state read afterwards, without a model: `confirmed`, `failed` (the transaction reverted)
or `unverified` (no matching receipt).

## Run

```sh
.venv/bin/python -m agent3 shared/examples/planAction.request.json                    # fixed reply
AGENT3_MODE=live .venv/bin/python -m agent3 shared/examples/planAction.request.json   # one model call
```

The model is gpt-5.6-luna; it needs `OPENAI_API_KEY`. Our fine-tuned Qwen3-4B, or any other
OpenAI-compatible server, is used by setting `AGENT3_BASE_URL` and `AGENT3_MODEL`
([on Modal for the hosted app](../docs/LOCAL_MODELS.md), or
[on a rented GPU](../finetune/agent3/VAST_DEPLOYMENT.md)). The model call times out after
25 seconds (`AGENT3_TIMEOUT_SECONDS`).

In the web app (`npm run demo:live`), open a deployed project and use **Ask in plain language**.
The endpoints are `POST /api/projects/:id/plans` with `{message}`, then
`POST /api/projects/:id/plans/:planId/confirmation` with `{approved: true}`.

## Evaluation

```sh
npm run test:agent3                                                   # offline
.venv/bin/python -m agent3.evaluate --runs 3 --name agent3-final      # real model, paid
```

- `cases/cases.json`: 32 requests with the expected status, action and milestone, in three escrow
  states (not funded, funded, first milestone paid). Requests 17 to 32 cover the same kinds of
  request as 1 to 16, in different words.
- `cases/receipts.json`: 20 receipt reports. These use no model, so they give the same result in
  every run.
- Measures: accuracy per run, critical errors, plans made when the right answer was to ask or
  refuse, reports that claim success for a failed or missing transaction, and response time.
- A critical error is a ready action when the right answer was to ask or refuse, or a ready action
  with the wrong action or milestone.
- With `--name`, the reports and a summary are written to `experiments/<name>/`.

The fine-tuned model was also compared with gpt-5.6-luna and the untuned Qwen3-4B on these 32
requests, on 80 synthetic requests and on 40 independently written blind requests, all frozen
before training: [experiments/agent3-formal-v1/summary.md](../experiments/agent3-formal-v1/summary.md).
Training data and procedure: [finetune/agent3/README.md](../finetune/agent3/README.md).

## Limits

- Each message is handled on its own; only the last open question is remembered, for 10 minutes.
- Agent 3 does not know whether the client or the provider wrote the message. A provider writing
  "the handoff for stage 2 is complete" could be read as an approval of stage 2; the user's
  Confirm step is the remaining safeguard.

## Files

| File | Role |
| --- | --- |
| `service.py` | `plan_action(payload)`: checks the input, calls the model, applies the rules |
| `prompts.py` | The classification prompt (frozen for evaluation) |
| `model.py` | One model call with a strict output schema |
| `rules.py` | The decisions and the wording of every reply |
| `report.py` | The report after a transaction |
| `evaluate.py` | The evaluation runner |
| `stub.py` | Fixed replies for offline use |
