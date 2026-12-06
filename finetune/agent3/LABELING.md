# Agent 3 intent labels

A label describes the request before the rules interpret it against contract state.
Use the frozen SYSTEM, the production build_user rendering and the three model fields.
Every output has language "en". A title, a valid number, or “next” can identify a
milestone. A bare payment request has a null milestone ID. The rule engine may resolve
it to the first unpaid milestone. An explicitly named nonexistent number also has a
null classifier ID. The rule engine can reject the number mentioned in the message.

A request for the payment status is a query. A client approval is acceptMilestone.
A request to pay an identified milestone on a future date retains its payment label.
A refund, changed payee, new dispute, or request to extend the agreed review period
is unsupported. Asking how much review time remains is a query. A provider's request
to collect after the review period is claimMilestone in a review-enabled agreement.
Code must record the rule outcome separately from this classifier label.

For v1 agreements with no review period, label a provider’s delivery-only statement as unclear. This applies when the provider reports handing over work without explicitly asking for payment or approval. In the 30-example teacher calibration, 25 responses were unclear and 5 were acceptMilestone. We adopted the majority label for this case family.

For train and validation, the scenario in the seed determines the intent before
the writer sees it. The snapshot and reference plan determine the milestone ID.
Funding places the budget in escrow. Paying on an unfunded escrow still expresses
an approval or release intent. A request to change the payee or the price is
unsupported. An unqualified approval can have a null classifier ID even when
the rules resolve it to the next unpaid milestone.

In a review-enabled snapshot, a provider submitting corrected work is making a
new delivery. A client returning work for a fix is requesting changes. A provider
claim refers to the expiry of an unanswered review. The requested intent remains
the same if the recorded clock or remaining change allowance prevents the action.
The teacher check compares kind and milestone ID for the five action classes.
For query, unsupported and unclear it compares kind alone.
