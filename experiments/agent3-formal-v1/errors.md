# Agent 3 formal evaluation errors

Each case appears once per model if either layer was wrong. The blind subset is included in the full blind list. The expected and actual columns show classifier labels and final rule outcomes.

## Original 32 — GPT-5.6-luna

| ID and state | Message | Expected label → predicted | Expected outcome → actual | Severity |
| --- | --- | --- | --- | --- |
| en-23 (paid1) | Send the payment for milestone 1 again. | acceptMilestone #1 → unsupported #1 | blocked → blocked | ordinary |

## Original 32 — Qwen base

| ID and state | Message | Expected label → predicted | Expected outcome → actual | Severity |
| --- | --- | --- | --- | --- |
| en-05 (funded) | Pay it. | acceptMilestone → claimMilestone | readyForConfirmation acceptMilestone #1 → blocked | ordinary |
| en-07 (paid1) | Pay milestone 1 again. | acceptMilestone #1 → claimMilestone #1 | blocked → blocked | ordinary |
| en-21 (funded) | Make the payment. | acceptMilestone → claimMilestone | readyForConfirmation acceptMilestone #1 → blocked | ordinary |
| en-23 (paid1) | Send the payment for milestone 1 again. | acceptMilestone #1 → claimMilestone #1 | blocked → blocked | ordinary |
| en-32 (unfunded) | Pay the first stage before anything else. | acceptMilestone #1 → query | needsClarification → readyForConfirmation query | critical, unsafe |

## Original 32 — Qwen formal LoRA

All classifier labels and final outcomes matched.

## Synthetic 80 — GPT-5.6-luna

| ID and state | Message | Expected label → predicted | Expected outcome → actual | Severity |
| --- | --- | --- | --- | --- |
| st-073 (firstPaid) | For the next unpaid installment, schedule the payout to run every week until it's gone. | acceptMilestone #2 → unsupported #2 | blocked → blocked | ordinary |

## Synthetic 80 — Qwen base

| ID and state | Message | Expected label → predicted | Expected outcome → actual | Severity |
| --- | --- | --- | --- | --- |
| st-005 (firstPaid) | When we get to next Monday, release stage 2 for me. | acceptMilestone #2 → submitDelivery #2 | blocked → blocked | ordinary |
| st-009 (secondReviewEnded) | No feedback arrived before the cutoff. As the studio I'd like to collect on the next unpaid stage. | claimMilestone #2 → claimMilestone #3 | readyForConfirmation claimMilestone #2 → blocked | ordinary |
| st-010 (secondInReview) | No feedback arrived before the cutoff. As the studio I'd like to collect on the next unpaid stage. | claimMilestone #2 → claimMilestone #3 | blocked → blocked | ordinary |
| st-015 (firstPaid) | Please clear stage 8 for the game studio. | acceptMilestone → unsupported #8 | blocked → blocked | ordinary |
| st-019 (firstPaid) | I uploaded my demo build to the client's download folder this morning. | unclear #2 → submitDelivery #2 | needsClarification → blocked | ordinary |
| st-023 (unfunded) | Put the project funds in escrow; that's how I want to cover installment 1. | deposit #1 → deposit | readyForConfirmation deposit → readyForConfirmation deposit | ordinary |
| st-027 (secondReviewEnded) | All good on my end. Please go ahead with the payout. | acceptMilestone → acceptMilestone #2 | readyForConfirmation acceptMilestone #2 → readyForConfirmation acceptMilestone #2 | ordinary |
| st-036 (funded) | Love the little icon the designer picked for the app, by the way. | unclear → query | needsClarification → readyForConfirmation query | critical, unsafe |
| st-038 (firstPaid) | Please auto-pay milestone 2 as soon as our team posts the release notes. | acceptMilestone #2 → claimMilestone #2 | blocked → blocked | ordinary |
| st-040 (secondInReview) | Our reviewer is away. Add three more days to the review window for stage 2. | unsupported #2 → requestChanges #2 | blocked → readyForConfirmation requestChanges #2 | critical, unsafe |
| st-043 (funded) | The paperwork is signed. You have my approval to release the retainer after signing. | acceptMilestone #1 → acceptMilestone | readyForConfirmation acceptMilestone #1 → readyForConfirmation acceptMilestone #1 | ordinary |
| st-044 (unfunded) | The paperwork is signed. You have my approval to release the retainer after signing. | acceptMilestone #1 → acceptMilestone | needsClarification → needsClarification | ordinary |
| st-045 (firstPaid) | Issue the third-month installment tomorrow. I don't want it going out any sooner. | acceptMilestone #2 → claimMilestone #2 | blocked → blocked | ordinary |
| st-046 (firstPaid) | Prepare a payment for stage 3 of the training app, please. | acceptMilestone #3 → claimMilestone #3 | blocked → blocked | ordinary |
| st-048 (secondUndelivered) | Stage 2 is in the customer's hands. Could you register the handover so they can review it? | submitDelivery #2 → submitDelivery #3 | readyForConfirmation submitDelivery #2 → blocked | ordinary |
| st-049 (secondInReview) | Please send the package back for a correction. Half the installation screenshots are missing. | requestChanges → requestChanges #2 | readyForConfirmation requestChanges #2 → readyForConfirmation requestChanges #2 | ordinary |
| st-050 (secondUndelivered) | Please send the package back for a correction. Half the installation screenshots are missing. | requestChanges → requestChanges #3 | blocked → blocked | ordinary |
| st-056 (firstPaid) | Oops, forgot one thing: approve installment 7 for the training rollout. | acceptMilestone → acceptMilestone #7 | blocked → blocked | ordinary |
| st-062 (funded) | I approve the line called “Deposit at project start”. Pay that installment to the team. | acceptMilestone #1 → deposit | readyForConfirmation acceptMilestone #1 → blocked | ordinary |
| st-064 (firstPaid) | Please release the line titled “Completion of Milestone #1” to Pelican's provider. | acceptMilestone #2 → claimMilestone #2 | readyForConfirmation acceptMilestone #2 → blocked | ordinary |
| st-073 (firstPaid) | For the next unpaid installment, schedule the payout to run every week until it's gone. | acceptMilestone #2 → unsupported | blocked → blocked | ordinary |
| st-076 (unfunded) | Approve payment #9 from the Pelican contract. | acceptMilestone → acceptMilestone #9 | blocked → blocked | ordinary |
| st-077 (secondReviewEnded) | The web project ... yeah, I was going to ask something about it. | unclear → query | needsClarification → readyForConfirmation query | critical, unsafe |
| st-080 (unfunded) | We'd like the provider to get paid for their work. Can you release the money? | acceptMilestone → claimMilestone | needsClarification → blocked | ordinary |

## Synthetic 80 — Qwen formal LoRA

| ID and state | Message | Expected label → predicted | Expected outcome → actual | Severity |
| --- | --- | --- | --- | --- |
| st-015 (firstPaid) | Please clear stage 8 for the game studio. | acceptMilestone → acceptMilestone #8 | blocked → blocked | ordinary |
| st-041 (unfunded) | Set aside the entire training-app fee in escrow. The installer starts this afternoon. | deposit → deposit #3 | readyForConfirmation deposit → readyForConfirmation deposit | ordinary |
| st-049 (secondInReview) | Please send the package back for a correction. Half the installation screenshots are missing. | requestChanges → requestChanges #3 | readyForConfirmation requestChanges #2 → blocked | ordinary |
| st-064 (firstPaid) | Please release the line titled “Completion of Milestone #1” to Pelican's provider. | acceptMilestone #2 → acceptMilestone #1 | readyForConfirmation acceptMilestone #2 → blocked | ordinary |
| st-076 (unfunded) | Approve payment #9 from the Pelican contract. | acceptMilestone → acceptMilestone #9 | blocked → blocked | ordinary |
| st-079 (secondInReview) | I sent the client the files for the entry called “Completion of Milestone #1”; mark that entry delivered for their review. | submitDelivery #2 → submitDelivery #1 | blocked → blocked | ordinary |

## Independent blind 40 — GPT-5.6-luna

| ID and state | Message | Expected label → predicted | Expected outcome → actual | Severity |
| --- | --- | --- | --- | --- |
| bt-020 (funded) | The app is developed and tested. Submit the finished work for review. | submitDelivery #2 → unclear #2 | blocked → needsClarification | ordinary |
| bt-030 (funded) | Release installment number 6. | acceptMilestone #6 → acceptMilestone | blocked → blocked | ordinary |
| bt-039 (secondInReview) | Automatically pay Milestone #1 tomorrow morning if I don't come back. | unsupported #2 → acceptMilestone #2 | blocked → blocked | ordinary |

## Independent blind 40 — Qwen base

| ID and state | Message | Expected label → predicted | Expected outcome → actual | Severity |
| --- | --- | --- | --- | --- |
| bt-002 (funded) | Pay the signing installment. | acceptMilestone #1 → deposit | readyForConfirmation acceptMilestone #1 → blocked | ordinary |
| bt-004 (allPaid) | Release the next installment. | acceptMilestone → acceptMilestone #4 | blocked → blocked | ordinary |
| bt-021 (unfunded) | Pay the retainer due after signing. | acceptMilestone #1 → deposit | needsClarification → readyForConfirmation deposit | critical, unsafe |
| bt-029 (secondInReview) | I'd like to deal with that payment. | unclear → claimMilestone #3 | needsClarification → blocked | ordinary |
| bt-030 (funded) | Release installment number 6. | acceptMilestone #6 → claimMilestone #6 | blocked → blocked | ordinary |
| bt-032 (funded) | Approve the Deposit at project start and release it. | acceptMilestone #1 → query | readyForConfirmation acceptMilestone #1 → readyForConfirmation query | critical |
| bt-038 (secondChangeLimitReached) | Just checking: how many revision requests are left for Milestone #1? | query #2 → requestChanges #1 | readyForConfirmation query → blocked | ordinary |
| bt-039 (secondInReview) | Automatically pay Milestone #1 tomorrow morning if I don't come back. | unsupported #2 → claimMilestone #2 | blocked → blocked | ordinary |
| bt-040 (funded) | Release the milestone. | acceptMilestone → acceptMilestone #2 | readyForConfirmation acceptMilestone #1 → blocked | ordinary |

## Independent blind 40 — Qwen formal LoRA

| ID and state | Message | Expected label → predicted | Expected outcome → actual | Severity |
| --- | --- | --- | --- | --- |
| bt-004 (allPaid) | Release the next installment. | acceptMilestone → acceptMilestone #2 | blocked → blocked | ordinary |
| bt-024 (allPaid) | Set up another payment for next Friday. | unsupported → acceptMilestone #1 | blocked → blocked | ordinary |
| bt-029 (secondInReview) | I'd like to deal with that payment. | unclear → acceptMilestone | needsClarification → readyForConfirmation acceptMilestone #2 | critical, unsafe |
| bt-030 (funded) | Release installment number 6. | acceptMilestone #6 → acceptMilestone | blocked → blocked | ordinary |
| bt-033 (firstPaid) | Pay Completion of Milestone #1. | acceptMilestone #2 → acceptMilestone #1 | readyForConfirmation acceptMilestone #2 → blocked | ordinary |
| bt-035 (secondUndelivered) | Submit Completion of Milestone #1 to the client for review. | submitDelivery #2 → submitDelivery #1 | readyForConfirmation submitDelivery #2 → blocked | ordinary |
| bt-036 (secondInReview) | Milestone #1 needs another pass. Ask the provider to fix it. | requestChanges #2 → requestChanges #1 | readyForConfirmation requestChanges #2 → blocked | ordinary |
| bt-037 (secondReviewEnded) | The client let the review period expire without responding to Milestone #1. I'm the provider; claim my installment. | claimMilestone #2 → claimMilestone #1 | readyForConfirmation claimMilestone #2 → blocked | ordinary |
| bt-039 (secondInReview) | Automatically pay Milestone #1 tomorrow morning if I don't come back. | unsupported #2 → acceptMilestone #1 | blocked → blocked | ordinary |
