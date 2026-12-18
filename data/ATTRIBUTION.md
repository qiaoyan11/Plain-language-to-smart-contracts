# Data attribution

This file records third-party material that this project adapts or redistributes.
`manifest.csv` lists every source, including sources we looked at but did not use.

## Common Paper Professional Services Agreement

- **Title:** Common Paper Professional Services Agreement, version 1.1
- **Creator:** Common Paper
- **Source:** https://github.com/CommonPaper/PSA/blob/0c3f3647790c33efb839bf1f701e8ef8d1c92235/psa.md
- **License:** Creative Commons Attribution 4.0 International (CC BY 4.0),
  https://creativecommons.org/licenses/by/4.0/
- **Copyright notice:** The source repository at this commit has no separate
  copyright notice or `LICENSE` file. Its README states the CC BY 4.0 license.
- **Disclaimer:** The licensor provides the material "as is", with no warranties,
  as set out in the license. Common Paper does not endorse this project.

## CUAD v1 (Contract Understanding Atticus Dataset)

- **Title:** CUAD v1
- **Creator:** The Atticus Project (Hendrycks, Burns, Chen and Ball, 2021, arXiv:2103.06268)
- **Source:** https://github.com/TheAtticusProject/cuad, commit 67faa0e6023b04fcaae6cc09497ab00e5d63a2a2 (data.zip)
- **License:** Creative Commons Attribution 4.0 International (CC BY 4.0),
  https://creativecommons.org/licenses/by/4.0/
- **Use here:** the gold rules in `data/cases/cuad-*/case.json` were written from CUAD
  contracts. The contract texts are not redistributed; `npm run cases:restore` rebuilds them.
  The creators make no claim about the license of the underlying EDGAR contracts.

## SEC EDGAR exhibits

The gold rules in `data/cases/edgar-*/case.json` were written from exhibits of public SEC
filings; each case links its document. The texts are not redistributed.

## Smart Invoice escrows

The gold rules in `data/cases/onchain-si-*/case.json` were read from escrow contracts deployed
with Smart Invoice (https://github.com/SmartInvoiceXYZ/smart-invoice, MIT licence) on Gnosis Chain
and Base. Each case records the escrow address and its invoice page. Only public on-chain values
(milestone amounts, token, total) are used.

## Public pages behind Agent 3's training seeds

`finetune/agent3/seeds.json` records, for each of the 178 source-derived seeds, the URL and access
date of the public page (Reddit, Upwork, Freelancer, Fiverr, Escrow.com, Guru, PeoplePerHour) whose
situation it describes. Each seed holds a summary of the situation and an original request, not
a quotation; the source passages are not stored in the repository.

## Common Paper

The Common Paper agreement is used only in the format example `data/cases/_example/`, which the
evaluation skips.
