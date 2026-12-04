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
- `split`: `development` (may be used while improving the system and for fine-tuning data) or
  `final` (used only for the final score, frozen before the final run).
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

## Real contracts (CUAD and SEC EDGAR)

Two commands build real-contract cases without anyone writing gold rules by hand:
`npm run cases:cuad` (CUAD v1: 510 public EDGAR contracts, CC BY 4.0, Hendrycks et al. 2021) and
`npm run cases:edgar` (exhibits found by SEC EDGAR full-text search, for example small companies'
website and software development agreements). Both run the same steps:

1. `fetch` (EDGAR only) searches for a set of phrases and downloads each exhibit once. SEC asks
   every request to say who sends it, so set `SEC_USER_AGENT` in `.env` to your name and contact
   address. CUAD needs no fetch: `prepare` clones its repository.
2. `prepare` keeps documents that name payment events and dollar amounts and cuts each one with
   the app's own upload code (`frontend/src/lib/contractFile.ts`), so the case text is exactly the
   message a user's upload would send to Agent 1. Needs Node 22.18 or later.
3. `gold` asks two models from different vendors to read each text on its own (default
   `anthropic:claude-opus-5-5` and `openai:gpt-6.1-sol`; change with `--models a,b`). The second
   model reads first; a contract it rejects is not sent to the first, since a case needs both
   (`--no-screen` asks both anyway). An EDGAR document whose type line is the filing itself
   (`8-K`, `S-1/A`, ...) rather than an exhibit (`EX-10.x`) is not read and never becomes a case:
   it only describes an agreement in a paragraph, which is not what a user would upload. Documents over 150,000 characters (whole registration
   statements and annual reports, which almost never hold one fixed-fee agreement) are skipped
   unless `--max-chars` is raised. Keys come from `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` in
   `.env`. Readings are saved, so a rerun only asks for missing ones. It prints tokens and cost.
4. `write --final N` keeps a contract only when both readings say it fits a milestone escrow,
   every amount is quoted word for word from the text (or is a quoted percentage of a quoted
   total), the payments add up to the total, and the two readings agree on currency, amounts,
   review period and change-request limit. Unenforceable terms come from the first reading (or the
   second, when only it found any). The first model's wording becomes the gold rules. A fixed hash order picks at most N final cases
   (never more than half); the rest are development cases. A case keeps the split it was first
   written with, so more contracts can be added later without moving a development case into the
   final set; `--reassign` starts over and is only for cases nobody has used yet. Frozen cases are
   never rewritten. Agreements from one template (at least 0.3 of the shorter text shared, as
   word 5-grams) or from one SEC filer (the same company, so the same seller and wording) form a
   group, and a group with any development case is all development: a final case may move there,
   never the other way. Decisions a person made after reading the original documents are in
   `review-decisions.json` and applied on every write: contracts that are not staged service
   agreements are excluded, and a review period that calendar days cannot express (business
   days, a redacted period, a period left to another document, or a clause the upload cuts) is
   not scored (`gold.reviewPeriodScored: false` with `gold.reviewPeriodNote`).
   `data/private/<source>/report.json` lists every document that was dropped and why.

The texts stay in `data/private` (git-ignored). Only `case.json` is committed, with the source of
the text and its fingerprint (`textSha256`). A teammate rebuilds the texts with
`npm run cases:restore` (Node 22.18 or later; EDGAR texts also need `SEC_USER_AGENT`): it takes
each text from CUAD or from the filing's URL, cuts it the same way, and saves it only if the
fingerprint matches, so everyone scores against exactly the text the gold rules were checked on. In the report, say that these gold rules come from two-model agreement
with automatic checks, not from a person.

## On-chain escrows (Smart Invoice)

`node scripts/onchain-cases.cjs` builds 12 final cases from 6 milestone escrows on Gnosis Chain.
The escrows were deployed with Smart Invoice, an open-source escrow protocol.

- The script reads the payment amounts from each escrow contract (`getAmounts()`, `total()`). No model writes them.
- The names and milestone titles come from the invoice details record on IPFS.
- Each escrow gives two cases. The first case is the escrow as deployed (`origin.kind` is `real`).
  The second case has the same payments plus one fixed rule: a 7-day review period and at most
  2 change requests (`origin.kind` is `adapted`, the id ends in `-review`). Report the two groups apart.
- The case text restates the payment terms. It is not the written agreement of the parties.
- Our contract cannot do three terms of these escrows: the safety valve, arbitration, and payment
  in an ERC-20 token. They are in `gold.unsupportedTerms`.
- `node scripts/onchain-cases.cjs --check` reads the chain again and compares it with the files.

A final case needs a reviewer who is not its author. Open `origin.url` of each case, compare the
amounts, and then add your name to `reviewers`.

## Freezing

When the final cases are ready: `npm run cases:check`, then
`npm run cases:freeze -- --version eval-v1` and commit `data/cases/FROZEN.json`. The experiment
refuses the final split until it is frozen and stops if a frozen file changes. The checker also
fails when a development and a final agreement share a template, an SEC filer or the same
milestones, and when a text differs from its `textSha256`. Without the texts (before
`npm run cases:restore`) it says how many cases it could not compare.
