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
- `gold`: the correct rules, read from the text by a person: milestones in order with amounts,
  the review period in days if the agreement has one (silence during it releases the payment),
  the change-request limit (0 = no limit), and the terms the app cannot enforce (refunds,
  termination, late fees, hourly billing...).
- `answers`: what a user would reply when Agent 1 asks. Keys are the question fields Agent 1 uses
  (`clientWallet`, `developerWallet`, `milestones`, `name`, `reviewPeriodSeconds`, ...);
  `unsupportedTerms` answers its note about terms the contract cannot enforce; `default` answers
  anything else.
- `reviewers`: who checked the gold rules. A final case needs at least one, not its author.

## Freezing

When the final cases are ready: `npm run cases:check`, then
`npm run cases:freeze -- --version eval-v1` and commit `data/cases/FROZEN.json`. The experiment
refuses the final split until it is frozen and stops if a frozen file changes. The checker also
fails when a development and a final agreement are near-duplicates.
