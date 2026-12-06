# Validator

An independent check of every contract Agent 2 writes. It returns the `ValidationReport` defined in
[shared/INTERFACES.md](../shared/INTERFACES.md). Every result comes from tools this module runs
itself; it never trusts a model's output or Agent 2's own compile result.

## Use

```python
from validation import validate_development
report = validate_development(spec, source_bundle)   # confirmed rules + source -> report
```

From the repository root:

```sh
.venv/bin/python -m validation --run-dir artifacts/agent2/<run>
.venv/bin/python -m validation --spec spec.json --bundle source-bundle.json --out <folder>
```

The report and the full evidence (every test, every Slither finding, tool versions) are written
to the folder. An existing report is never overwritten. Exit code: 0 passed, 1 failed,
2 tool error.

## Setup

```sh
npm ci
.venv/bin/python -m pip install -r requirements.lock.txt
.venv/bin/python -m pip install -r validation/requirements.txt   # slither-analyzer 0.11.3
```

Slither uses the same pinned npm solc 0.8.28 as the compile check, so no separate solc install is
needed. macOS or Linux only.

## The three checks

1. **Compilation.** The source hash must match. The source is compiled with solc 0.8.28 without
   outside imports. The constructor must be `(address client, address provider, uint256[] amounts)`
   and the ABI must contain every function and event of the fixed interface
   `contracts/IMilestoneEscrow.sol`, which must not be modified.
2. **Static analysis.** Slither 0.11.3. Any High or Medium finding fails the contract; Low and
   informational findings are only recorded. A different Slither version is a tool error.
3. **Clause tests.** The contract compiled by this module is deployed on a local Hardhat chain and
   24 tests are run:

| Tests | What they check |
| --- | --- |
| `flow-1/2/3/5`, `flow-spec` | 1, 2, 3 and 5 milestones and the confirmed amounts: views, deposit, payments in order, amount received, balances, events |
| `access-deposit`, `access-accept` | Only the client can deposit and approve |
| `deposit-exact`, `deposit-once` | Wrong amounts are refused; the deposit happens only once |
| `unfunded-accept`, `unfunded-forced-eth` | No payment before the deposit, even if ETH is forced into the contract |
| `order-skip`, `order-repeat` | No skipping a milestone; each milestone is paid once |
| `recipient-reject-rollback` | If the provider rejects the payment, nothing changes |
| `recipient-reentry` | A provider that re-enters gets no extra payment |
| `recipient-contract-receives` | A provider that is a contract can still receive every payment |
| `constructor-*` (7 tests) | Zero or six milestones, a zero amount, a zero address, or the same address for both sides are refused |
| `id-out-of-range` | Milestone 0 and count + 1 cannot be approved |

Every refused transaction must revert on chain and leave no log, no state change and no balance
change. The tests do not depend on custom error names, so differently written contracts are
judged the same way.

Contracts with a review period use the same approach with their own tests in
[tests/v2/](../tests/v2/).

## Result

- All three checks pass: `passed`, with the ABI and bytecode compiled here.
- Any check fails: `failed` (after a compile failure the other two are skipped).
- Otherwise, a tool error or a skipped check: `toolError`. It is never reported as a pass.

## Self-tests

```sh
.venv/bin/python -m unittest discover -s validation/tests -t .
```

`test_mutants.py` breaks a known-good contract in 16 ways (no access check, skipping a milestone,
paying twice, paying the wrong amount or the wrong person, `transfer` instead of `call`, and more)
and requires a specific clause test to catch each one. `test_pipeline.py` checks that a correct
contract passes, that unchecked transfers are blocked by the Slither rule, and that a changed
source hash, a compile error, a modified interface or a missing Slither is reported correctly.

## Scope

These are development tests: in setting C their failures are shown to Agent 2 as feedback. The
final scoring tests in [scoring/](../scoring/) are separate and never reach Agent 2. No public
chain, real funds or model calls are involved.
