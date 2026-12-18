# Evaluation pipeline

What we measure, and the command for each measurement.

1. **Cases.** Write the agreements in `data/cases` (format: `data/cases/README.md`), check them
   with `npm run cases:check`, and freeze the final split with
   `npm run cases:freeze -- --version eval-v1`. Real contracts with automatic gold rules come from
   CUAD and SEC EDGAR: `npm run cases:cuad` and `npm run cases:edgar` (see `data/cases/README.md`).
2. **Final scoring tests.** Write them in `scoring/suite` (format: `scoring/README.md`) and check
   them with `npm run scoring:check`.
3. **A/B/C experiment.** `npm run experiment -- run --name final-v1 --split final` runs every
   final agreement in settings A, B and C, 3 times each, with at most 3 repairs for B and C. All
   settings start from the gold rules with the same model and first prompt. Each run records the
   Agent 2 result, the development checks of its first and last attempt, a deployment on a local
   chain, and the final scoring tests, which run afterwards and never reach Agent 2. The command
   can be stopped and run again; it continues where it stopped. `--jobs 2` runs two at a time;
   `--retry-errors` retries tool outages. Try it first on the development split with `--runs 1`.
4. **Report.** `npm run experiment -- report --name final-v1` writes `experiments/final-v1/summary.md`
   and `summary.json`: the final scoring pass rate per setting (mean per agreement; real and
   adapted agreements apart), runs with a critical payment error, development clause pass rate,
   compile and deploy rates, Slither High/Medium findings before and after repair, repair rounds,
   tokens, cost (from `experiments/prices.json`) and runtime, plus paired comparisons B vs A,
   C vs B and C vs A with 95% bootstrap intervals. Tool outages are counted apart.
5. **Agent 1.** With the app running (`npm run demo:live`):
   `npm run eval:cases -- --name agent1-final --split final --runs 3`. Each agreement is the first
   message; questions are answered from the case's answer sheet; the rules reached are compared
   with the gold rules field by field.
6. **End to end.** Add `--end-to-end`: confirmed rules continue to generation (setting C),
   the final scoring tests and deployment, and the summary says whether each failure came from
   reading the agreement or from writing the contract.
7. **Agent 3.** `.venv/bin/python -m agent3.evaluate --runs 3 --name agent3-final` scores the 32
   operation requests three times: accuracy, critical errors, plans made when it should have asked,
   false reports of success, and latency. The fine-tuned model was compared with the untuned and
   hosted models on these 32, on 80 synthetic and on 40 independently written requests:
   `python -m finetune.agent3.score_formal` rebuilds that table offline from the published
   predictions (`experiments/agent3-formal-v1/`, protocol in `finetune/agent3/README.md`). On Sepolia, `npm run sepolia -- run --agent3` or the
   website with `npm run demo:sepolia` (see `docs/SEPOLIA.md`).
8. **Fine-tuned models.** Serve the model (`docs/LOCAL_MODELS.md`), set `AGENT2_BASE_URL` and
   `AGENT2_MODEL` (or the Agent 1 / Agent 3 equivalents), and run the same commands under a new
   `--name` with `--model-label <name>`. Compare with the hosted run and with the untuned base model.

Results under `experiments/` are committed with the code; raw Agent 2 runs stay in
`artifacts/agent2` (not committed). `npm run test:eval` checks the pipeline itself with a fake
loopback model, no paid calls.
