# Data formats between modules

The Node backend and the Python agents exchange JSON. Every format below has an executable
definition in [schemas/handoff.schema.json](schemas/handoff.schema.json) (under `$defs`), and both
sides check every message: Node with `handoff.cjs`, Python with `handoff.py`. Cross-field rules
(totals, IDs, versions, source hashes) are checked in code as well.

```text
Web app -> Node backend -> one JSON bridge -> Python (flows/worker.py)
                                               Agent 1: draft rules and questions
                                               Agent 2: contract -> validator -> repair
                                               Agent 3: plan an action, report the receipt
Node backend -> local chain or Sepolia
```

Node owns all records: drafts, confirmations, projects, deployments and transactions. Python only
does the work of one request; it keeps no project database and holds no signing keys.

## 1. The bridge

Node starts `python -m flows.worker`, writes one request to stdin and reads one response from
stdout. Logs go to stderr.

- Request: `{interfaceVersion: 1, requestId, operation, payload}`, where `operation` is
  `clarify`, `generate`, `planAction` or `reportAction`.
- Response: `{interfaceVersion: 1, requestId, status, result, errors}`. `status` is `ok` or
  `error`; `ok` only means the operation finished, not that a contract passed.
  `errors` is a list of `{code, message, field}`.

Each request has a time limit, a size limit and at most one active process per project. A crash,
invalid JSON or a timeout is a tool error, never a success. Each agent returns fixed replies
unless its `AGENTn_MODE` is `live`.

## 2. ConfirmedSpec: the agreed payment rules

| Field | Meaning |
| --- | --- |
| `schemaVersion` | `1` |
| `projectId`, `specVersion` | Project ID and rule version; any change creates a new version |
| `name` | Project name, 1 to 120 characters |
| `clientWallet`, `developerWallet` | Two different, nonzero addresses |
| `milestones` | 1 to 5 `{id, title, amountWei}` in order, IDs starting at 1 |
| `totalAmountWei` | Sum of the milestones, recomputed by code |
| `approvalRole` | `client` |
| `refundPolicy`, `deadline` | `none` and `null`: refunds and deadlines are not supported |
| `reviewPeriodSeconds`, `changeRequestLimit` | Optional: a review period after each delivery ([docs/REVIEW_PERIOD_V2.md](../docs/REVIEW_PERIOD_V2.md)) |

Amounts are integer wei strings, never floating-point numbers. `DraftSpec` has the same fields
but allows missing values while Agent 1 is still asking questions; it can never be sent to
generation.

A spec is only treated as approved together with a `ConfirmationRecord`
`{projectId, specVersion, confirmationId, confirmedAt}`, which only Node creates after the user
confirms. A confirmed agreement is sealed: changed terms need a new agreement.

## 3. Agent 1: `clarify`

- Input: `{message, history, draftSpec}`.
- Output: `{status, draftSpec, questions, unsupportedTerms}` plus optional `notEnforced`,
  `exchangeRates` and `separateTerms`.
- `status` is `needsClarification`, `unsupported` or `readyForConfirmation`. Only
  `unsupportedTerms` (more than five payments, several payees) block confirmation; `notEnforced`
  terms are listed on the confirmation page instead.
- `exchangeRates` records `{currency, unitsPerEth, source, asOf, provider}` for amounts written
  in another currency. `separateTerms` keeps quoted off-chain obligations; they never become
  payment rules.

The web app talks to Node, not to Agent 1:

| Endpoint | Purpose |
| --- | --- |
| `POST /api/drafts` | Start a conversation |
| `GET /api/drafts/:id` | Read it (also after a reload or restart) |
| `POST /api/drafts/:id/messages` | `{message, expectedRevision, requestKey}`; a retry with the same key never calls the model twice |
| `POST /api/drafts/:id/confirmation` | `{approved: true, expectedRevision}`, only when nothing is open; returns the new project |

## 4. Agent 2: `generate`

- Input: `{spec, confirmation, runConfig}`, where
  `runConfig = {validationMode, maxRepairs, feedbackSetting, model}`.
- Output: `{status, sourceBundle, validationReport, attempts}`. `status` is `generated`,
  `validated`, `failed` or `toolError`. Only `validated` can be deployed.
- `SourceBundle`: the Solidity sources, entry file and contract, compiler `0.8.28`, build
  settings (`evmVersion: paris`, optimizer on, 200 runs) and a `sourceHash`: the SHA-256 of a
  canonical JSON of all of these. The validator recomputes the hash.
- Generated contracts implement the fixed interface in `contracts/` with the constructor
  `(address client, address payable provider, uint256[] amounts)`. A repair may change the code,
  never the rules or the tests.

## 5. Validation report

`validate_development(spec, sourceBundle) -> ValidationReport` is called by trusted code in
`flows/generation.py`; the model never supplies or edits it.

- `status`: `passed`, `failed` or `toolError`, from three checks: `compilation`,
  `staticAnalysis`, `clauseTests`, each with findings `{code, severity, message, file, line}`.
- `suiteVersion` names the exact tools and the blocking rule.
- `artifact` (ABI, bytecode, compiler settings, source hash) is present only when the report
  passed. Deployment uses exactly this artifact.

A missing tool or a skipped check can never produce a pass. Settings A, B and C only decide which
findings the repair model sees; the full report is always kept.

## 6. Agent 3: `planAction` and `reportAction`

- Input: `{message, projectId, deployment, snapshot}`. `deployment` is
  `{chainId, contractAddress, abi, sourceHash, specVersion}` from Node; `snapshot` is the project
  state read from the chain.
- Output: `{status, question, intent, summary}`. `status` is `needsClarification`,
  `readyForConfirmation` or `blocked`. `intent` is set only when ready:
  `{projectId, chainId, contractAddress, action, milestoneId}`, with `action` one of `query`,
  `deposit`, `acceptMilestone`, `submitDelivery`, `requestChanges`, `claimMilestone`. The model
  cannot choose a function or an address.
- After a confirmed transaction, `reportAction` receives `{projectId, intent, receipt, snapshot}`
  and returns `{outcome, summary}`: `confirmed` only if the receipt matches a recorded
  successful transaction and the new state; `failed` for a reverted transaction; otherwise
  `unverified`.

HTTP:

| Endpoint | Purpose |
| --- | --- |
| `POST /api/projects/:id/plans` | `{message}`: ask Agent 3 for a plan |
| `POST /api/projects/:id/action-plans` | `{action, milestoneId}`: a plan from a button, without a model |
| `POST /api/projects/:id/plans/:planId/confirmation` | `{approved: true}`: execute the plan once |

Both plan routes return a `payment` preview `{amountWei, from, to, milestoneTitle}` for actions
that move money. Node keeps the plan, so the browser cannot change it, and checks the contract
state again before executing.

## 7. Fixtures

`examples/` holds synthetic requests and responses for each operation. `npm run e2e` checks the
wiring between Node and Python with them; it does not call a model.
