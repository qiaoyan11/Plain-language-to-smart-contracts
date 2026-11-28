# Final scoring tests

These tests decide the final score of the A/B/C experiment. They are written from the clauses of
the final agreements, by people who do not tune Agent 2, and Agent 2 never sees them or their
results. The development tests in `validation/` are a separate suite that setting C may use.

## Writing tests

Put files in `scoring/suite/` (all agreements) or `scoring/suite/cases/<case id>.cjs` (one
agreement). Files starting with `_` are skipped; `suite/_example.cjs` shows the shape. Each file
exports a list of tests:

```js
module.exports = [{
  id: 'pays-provider-exact-amount',   // unique
  priority: 'critical',               // critical | condition | reporting
  clause: 'Payment terms §4',         // where it comes from (optional)
  appliesTo: ({ spec, caseData }) => true,  // optional filter
  async run(t) { /* throw or fail an assertion to fail the test */ },
}];
```

`priority` follows the agreed order: `critical` is who gets paid, by whom, how much and how
often; `condition` is milestone order and review rules; `reporting` is what the contract reports.

Each test runs on a fresh private chain with a new contract. `t` gives you:
`t.deploy()` (a new contract for these rules), `t.client`, `t.provider`, `t.stranger` (signers),
`t.as(contract, signer)`, `t.send(promise)` (waits; fails on a revert),
`t.expectReject(() => call)`, `t.balance(address)`, `t.increaseTime(seconds)`, `t.spec`
(confirmed rules with `milestones[].amountWei`, `reviewPeriodSeconds`), `t.amounts`, `t.total`,
`t.gold`, `t.caseData` and `t.assert`.

## Checking the tests

`npm run scoring:check` runs the suite on the hand-written reference contracts (every test must
pass) and on deliberately broken copies (each should be caught by at least one test). A
`MISSED` line is a mistake no test catches yet.
