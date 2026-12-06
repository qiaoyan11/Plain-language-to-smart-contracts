# Agent 3 intent data

## Frozen evaluation for the next training run

`requests/test.json` has 80 synthetic items and `requests/blind.json` has 40
independently authored items. Each of the four agreements in
`heldout_contracts.json` contributes 20 test items and 10 blind items. All eight
intents occur in both files. The existing 32 cases remain a separate benchmark.
`FROZEN.json` pins the exact bytes of all three files after the pilot and before
formal retraining. Run the checks from the repository root:

    python -m finetune.agent3.verify_holdouts

Snapshots use milestone titles and ordering from development case records.
Fixture amounts are one trillion wei per unit of the source amount. A fixed
seed (20261206 plus the contract identifier) sets a synthetic chain time and
review window for each agreement. All addresses, receipts and review states
are fixtures. The change count is visible to the rules; the classifier sees
only the output of the production `build_user`. One synthetic pair deliberately
has the same classifier input and label but different remaining change allowances.
Each record includes the contract ID, seed, snapshot, message, input and label;
`expect` is the result of applying the production rules to that label.

Synthetic labels are computed from a scenario and a milestone reference before
scoring. The blind writer was a fresh, history-free gpt-6.1-sol session. It saw
only a compact account of the four projects and their possible states,
plain-language intent descriptions and the escrow's capabilities. It made no
tool calls. The writer and the designated teacher use the same model family and
version. The 40 messages, labels and `writerExpect` judgments were retained
as written, including the out-of-range number in bt-030. Three differences
between the writer's expected behavior and the rules are recorded in
`blind_rule_mismatch.json`. No deployed model predictions were used to select
either set. During preparation both sets were also checked against the 40
previously saved local pilot blind questions using the pilot similarity cutoff.

Teacher agreement on these 120 items is pending separate Responses API calls.
Keep the frozen files intact when recording agreement, token usage and the blind
agreement subset. There are no formal model accuracy results in this freeze.

## Earlier pilot

From the repository root with project Python dependencies installed:

    python -m finetune.agent3.pilot preview
    python -m finetune.agent3.pilot calibrate

Preview verifies the frozen prompt file and renders eleven illustrative records across
all eight classes. Milestone titles come from a development agreement. Amounts and
review windows are synthetic. Four records adapt situations from three opened
Upwork Help pages. The other seven are generated examples. See
`PILOT_TRAINING.md` for the 24 training and 5 validation rewrites.

Calibration requires authorized Responses API access to gpt-6.1-sol. It sends
30 v1 provider-delivery messages, collects labels and token usage, and writes
calibration.json. The recorded calibration and adopted convention are in
`calibration.json` and `LABELING.md`.

The larger training and validation corpus and its teacher filtering are pending.
Run cross-split checks again when adding any new training requests.
