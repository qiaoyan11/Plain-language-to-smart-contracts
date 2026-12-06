# Agent 3 pilot labels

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