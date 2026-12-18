# Data

This folder holds the evaluation cases and records where each source comes from.

- `cases/`: 48 cases, each with its correct payment rules (the gold rules) and an answer sheet
  for Agent 1's questions. Format: [cases/README.md](cases/README.md).
- `manifest.csv`: every source with its URL, version, retrieval date and licence.
- `ATTRIBUTION.md`: the credit each licence asks for.
- `private/`: contract texts and local run records. Git ignores it.

## Sources

- **CUAD v1** (commit `67faa0e`, CC BY 4.0) and **SEC EDGAR** exhibits: real service and
  development contracts filed between 2013 and 2026, retrieved on 1 December 2026.
- **Smart Invoice** escrows deployed on Gnosis Chain and Base, read from the chain on 4 December
  2026.

## How the cases were made

For CUAD and EDGAR, `npm run cases:cuad` and `npm run cases:edgar` collect the contracts and cut
each one the same way the app's upload does. Two models from different vendors then read each
text on their own. A contract becomes a case only if both readings agree and every amount is
quoted word for word and adds up. The agreed reading becomes the gold rules.

For Smart Invoice, the amounts come straight from each escrow contract, and a teammate checked
them on the chain. Each escrow gives two cases: as deployed, and with a 7-day review period added.

We split the cases into 16 for development (2 CUAD, 14 EDGAR) and 32 for the final score (6 CUAD
or EDGAR, 26 Smart Invoice). The final set was frozen on 5 December 2026 (`cases/FROZEN.json`)
and never used for training.

## What's committed

All the gold rules are committed. The contract texts aren't, because their copyright is unclear
and some name real people. `npm run cases:restore` downloads them again and keeps a text only if
it matches the fingerprint saved in its case. For EDGAR, set `SEC_USER_AGENT` (your name and
email) in `.env` first, as the SEC asks.

Training data for the three agents is in `finetune/`.
