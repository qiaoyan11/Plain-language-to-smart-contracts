# Evaluation cases

One folder per agreement: `data/cases/<id>/case.json` and the agreement text. Folders starting
with `_` are skipped; `_example/` shows the format. Check everything with `npm run cases:check`.

## case.json

```json
{
  "id": "bakery-site",
  "split": "development",
  "origin": { "kind": "adapted", "source": "commonpaper-psa-1.1" },
  "agreement": "agreement.md",
  "currency": "USD",
  "gold": {
    "name": "Bakery website",
    "milestones": [
      { "title": "Homepage design approved", "amount": "720" },
      { "title": "Full website live", "amount": "1680" }
    ],
    "reviewPeriodDays": null,
    "changeRequestLimit": null,
    "unsupportedTerms": ["refund of prepaid fees if the agreement ends early"]
  },
  "answers": {
    "default": "Please use what the agreement says.",
    "milestones": "Two payments: $720 when I approve the homepage design, $1,680 when the full site is live."
  },
  "reviewers": ["Name of the person who checked the gold rules"]
}
```

- `id`: the folder name; lowercase letters, digits and dashes.
- `split`: `development` (8 cases; may be used while improving the system) or `final` (16 cases;
  used only for the final score, frozen before the final run).
- `origin.kind`: `adapted` (written from a template) or `real` (a real contract). `origin.source`
  must be an `id` in `data/manifest.csv`; add the source there first, with its licence.
- `agreement`: the text file in the folder, or `"private:<file>"` for a text kept in
  `data/private/cases/<file>` (git-ignored). Real contracts always use `private:`. Replace names and
  bank details with fictional ones. At most 20,000 characters.
- `currency` and `amount`: as written in the agreement. Amounts are decimal strings. For the A/B/C
  experiment they become test ETH at the fixed rates in `rates.json` (not market rates).
- `gold`: the correct rules, read from the text by a person (or, for CUAD cases, by two models that
  agree; see below): milestones in order with amounts,
  the review period in days if the agreement has one (silence during it releases the payment),
  the change-request limit (0 = no limit), and the terms the app cannot enforce (refunds,
  termination, late fees, hourly billing...).
- `answers`: what a user would reply when Agent 1 asks. Keys are the question fields Agent 1 uses
  (`clientWallet`, `developerWallet`, `milestones`, `name`, `reviewPeriodSeconds`, ...);
  `unsupportedTerms` answers its note about terms the contract cannot enforce; `default` answers
  anything else.
- `reviewers`: who checked the gold rules. A final case needs at least one, not its author.

## Real contracts from CUAD

`npm run cases:cuad` builds real-contract cases from CUAD v1 (510 public EDGAR contracts, CC BY 4.0,
Hendrycks et al. 2021) without anyone writing gold rules by hand:

1. `npm run cases:cuad -- prepare` clones the CUAD repository into `data/private/cuad`, keeps the
   service-type contracts that name payment events and dollar amounts, and cuts each one with the
   app's own upload code (`frontend/src/lib/contractFile.ts`), so the case text is exactly the
   message a user's upload would send to Agent 1. Needs Node 22.18 or later.
2. `npm run cases:cuad -- gold --limit 5` asks two models from different vendors to read each text
   on its own (default `anthropic:claude-opus-5-5` and `openai:gpt-6.1-sol`; change with
   `--models a,b`). Keys come from `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` in `.env`. Readings are
   saved, so a rerun only asks for the missing ones. The run prints tokens and an estimated cost.
3. `npm run cases:cuad -- write --final 15` keeps a contract only when both readings say it fits a
   milestone escrow, every amount is quoted word for word from the text (or is a quoted percentage
   of a quoted total), the payments add up to the total, and the two readings agree on currency,
   amounts, review period, change-request limit and whether anything cannot be enforced. The first
   model's wording becomes the gold rules. A fixed hash order picks the final cases; the rest are
   development cases. Frozen cases are never rewritten. `data/private/cuad/report.json` lists every
   contract that was dropped and why.

The texts stay in `data/private` (git-ignored); anyone can rebuild them with the same commands. Only
`case.json` is committed. In the report, say that these gold rules come from two-model agreement
with automatic checks, not from a person.

## Freezing

When the final cases are ready: `npm run cases:check`, then
`npm run cases:freeze -- --version eval-v1` and commit `data/cases/FROZEN.json`. The experiment
refuses the final split until it is frozen and stops if a frozen file changes. The checker also
fails when a development and a final agreement are near-duplicates.
