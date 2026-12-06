# Review period

A contract can have a review period after each delivery. This is the second kind of contract
Accord supports, next to plain client approval. Contracts without a review period are unchanged.

## Rules

For each milestone, in order:

1. The provider marks the milestone as delivered. The contract records the time and the review
   period starts.
2. During the period the client can approve it, which pays it at once, or ask for changes, which
   cancels this delivery. The period starts again with the next delivery.
3. If the period ends without a response, the provider can claim the payment. The contract does
   not pay on its own; the provider has to claim.

The length of the period is written into the contract and cannot change after deployment. Each
milestone is still paid once and in order.

## Decisions

- **The agreement does not mention a review period:** none is added and Agent 1 does not ask. The
  confirmation page offers an optional switch, for example "pay automatically if the client does
  not respond within 14 days".
- **The agreement does mention one**, such as "deemed accepted if the client raises no objection
  within ten (10) days": Agent 1 reads the number of days. Code, not the model, converts it to
  seconds. The period always starts when the provider marks the delivery.
- **Number of change requests:** the limit in the agreement if there is one ("two rounds of
  revisions"); otherwise unlimited, and each request restarts the period after the next delivery.

## In the app

- Each milestone shows its state, for example "Delivered · 6 days left before automatic payment"
  or "Client asked for changes".
- Every button says who acts: "Provider: mark as delivered", "Client: approve and pay",
  "Client: ask for changes", "Provider: claim".
- On the private chain, "skip to the end of the review period" (`POST /api/projects/:id/clock`)
  shows a claim without waiting. On Sepolia the period runs in real time.

## Where it is implemented

- Interface and reference contract: `contracts/IMilestoneReviewEscrow.sol`,
  `contracts/MilestoneReviewEscrow.sol`.
- Tests: [tests/v2/](../tests/v2/) (`npm run test:v2`): no claim before the period ends, one claim
  after it, no claim after a change request, no payment out of order or twice, and forced ETH is
  not counted as a deposit.
- Agent 1 (`agent1/review.py`), Agent 2 (generation with the review interface), Agent 3 (deliver,
  change, claim) and the backend.

## Not covered

The review period only handles a client who does not respond. A client who keeps asking for
changes would need a third party to decide, which is not supported.
