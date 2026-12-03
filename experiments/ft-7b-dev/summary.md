# Experiment ft-7b-dev

development split, 16 agreement(s), settings A/B/C, 1 run(s) each, at most 3 repairs for B and C.
Model qwen2.5-coder-7b-ft (served locally); prompt milestone-v1-single-generation-4, review-v2-single-generation-1; case freeze none; scoring score-14cb0de96b3e.
Tool outages are counted apart and left out of every rate. A contract that does not compile scores 0.

| Measure | A | B | C |
|---|---|---|---|
| Runs (tool outages) | 16 (0) | 16 (0) | 16 (0) |
| **Final scoring pass rate** (mean per agreement) | **100.0%** | **100.0%** | **100.0%** |
|   adapted agreements | n/a | n/a | n/a |
|   real agreements | 100.0% | 100.0% | 100.0% |
| Runs passing every scoring test | 100.0% | 100.0% | 100.0% |
| Runs with a critical payment error | 0 | 0 | 0 |
| Development clause pass rate | 100.0% | 100.0% | 100.0% |
| Compile rate | 100.0% | 100.0% | 100.0% |
| Deploy rate (local chain) | 100.0% | 100.0% | 100.0% |
| Slither High/Medium, first attempt | 0.00 | 0.00 | 0.00 |
| Slither High/Medium, final | 0.00 | 0.00 | 0.00 |
| Repair rounds per run | 0.00 | 0.00 | 0.00 |
| Input / output tokens per run | 1105 / 1014 | 1105 / 1016 | 1105 / 1015 |
| Cost per run (USD) | n/a | n/a | n/a |
| Seconds per run | 90.8 | 91.0 | 90.7 |

## Paired comparisons (per agreement)

- B vs A: final scoring pass rate +0.0 points (95% bootstrap interval 0.0 to 0.0); better on 0, same on 16, worse on 0 of 16 agreements.
- C vs B: final scoring pass rate +0.0 points (95% bootstrap interval 0.0 to 0.0); better on 0, same on 16, worse on 0 of 16 agreements.
- C vs A: final scoring pass rate +0.0 points (95% bootstrap interval 0.0 to 0.0); better on 0, same on 16, worse on 0 of 16 agreements.
