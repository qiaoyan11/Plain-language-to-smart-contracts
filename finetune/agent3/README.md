# Agent 3 distillation pilot

From the repository root with project Python dependencies installed:

    python -m finetune.agent3.pilot preview
    python -m finetune.agent3.pilot calibrate

Preview verifies the frozen prompt file and renders ten illustrative records across
all eight classes. Milestone titles come from a development agreement. Amounts and
review windows are synthetic. Four records adapt situations from three opened
Upwork Help pages. The other six are generated examples. None are teacher-verified
or assigned to training, validation, test or blind splits.

Calibration requires authorized Responses API access to gpt-6.1-sol. It sends
30 v1 provider-delivery messages, collects labels and token usage, and writes
calibration.json. Read the majority and example errors before adopting a convention.
The live API path has not yet been tested.

The full corpus, cross-split leakage checks, teacher filtering and independent
blind set are pending. The pilot must not be reported as a completed dataset.
