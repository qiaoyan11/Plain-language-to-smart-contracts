# Agent 1: draft the payment rules

Agent 1 reads an agreement, written in a few sentences or uploaded as a full contract, and turns
it into payment rules that a contract can enforce: who pays whom, the milestones in order, the
amount of each, and an optional review period. When something that affects the money is missing
or contradictory, it asks one question at a time.

## Input and output

The backend sends `{message, history, draftSpec}`: the newest message, the conversation so far,
and the previous draft. Agent 1 returns:

| Field | Meaning |
| --- | --- |
| `status` | `needsClarification`, `unsupported` or `readyForConfirmation` |
| `draftSpec` | The current payment rules (format in [shared/INTERFACES.md](../shared/INTERFACES.md)) |
| `questions` | What is still missing, with the field it concerns |
| `unsupportedTerms` | Payment arrangements the system cannot represent at all |
| `notEnforced` | Terms the contract will not enforce, shown to the user before confirmation |
| `exchangeRates` | The rate used to convert other currencies to test ETH |
| `separateTerms` | Obligations quoted from the agreement that stay off chain, for example confidentiality |

- `unsupported`: more than five milestones, several payees, or the provider paying the client.
  The draft is kept and the reason is shown.
- `notEnforced` does not block: refunds, deadlines, payments on a date, bonuses and similar terms
  stay in the written agreement, and the confirmation page lists them.
- `readyForConfirmation`: every payment term is clear and supported, and the draft passes the
  schema check. The user still has to confirm it.

## How amounts and review periods are read

The model only quotes the words of the agreement. Code turns the quotes into exact numbers, so a
model never rounds or invents an amount:

- Percentages become exact wei, and the milestones must add up to the total.
- Other currencies (`$500`, `€1,200`, `8.98万元`) are converted to test ETH (`currency.py`): a rate
  the parties state wins; otherwise the rate used earlier in the same draft; otherwise the live
  ETH price from CoinGecko or Coinbase.
- A clause such as "deemed accepted if the client raises no objection within ten (10) days"
  becomes a review period in seconds and, if stated, a limit on change requests (`review.py`).

## Run

From the repository root, with the Python environment from the main README:

```sh
.venv/bin/python -m unittest agent1.test_service -v       # offline, no model
AGENT1_MODE=live .venv/bin/python -m agent1.chat          # interactive, needs OPENAI_API_KEY
.venv/bin/python -m agent1 shared/examples/clarify.request.json --template
```

In the chat, type the agreement, then `/end` on its own line; `/quit` exits. The examples in
`examples/` (complete, missing amount, open-ended revisions, refund) each contain a request, a
scripted model reply and the expected result.

The default model is gpt-5.4-mini. To use another OpenAI-compatible server, such as our fine-tuned
Qwen3-4B, set `AGENT1_BASE_URL` and `AGENT1_MODEL` (see
[docs/LOCAL_MODELS.md](../docs/LOCAL_MODELS.md)). The default timeout is 45 seconds
(`AGENT1_TIMEOUT_SECONDS`).

## Files

| File | Role |
| --- | --- |
| `service.py` | `clarify(payload)`: calls the model, checks every quote and amount, builds the result |
| `prompts.py` | The prompt (frozen for evaluation) |
| `model.py` | One chat request to the configured server |
| `currency.py`, `review.py` | Currency conversion and review periods |
| `template.py` | A readable worksheet of the draft |
| `chat.py` | The interactive command line |
| `stub.py` | Fixed replies for offline tests |
| `cases/everyday.json` | Everyday requests used to evaluate the fine-tuned model |

Fine-tuning: [finetune/agent1/README.md](../finetune/agent1/README.md).
