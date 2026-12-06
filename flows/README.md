# Python entry point and generation workflow

- `worker.py`: the single entry point the backend uses for Python. It reads one JSON request from
  stdin, runs Agent 1, Agent 2 or Agent 3, and writes one JSON response to stdout. Each agent uses
  fixed replies unless `AGENT1_MODE`, `AGENT2_MODE` or `AGENT3_MODE` is `live`.
- `generation.py`: the LangGraph workflow for Agent 2. It checks the confirmed rules, asks the
  model for a contract, runs the validator, and repairs within the allowed number of attempts.
  Which failures the model may see depends on the setting (A, B or C, see
  [agent2/README.md](../agent2/README.md)). A tool error stops the run.

The validator is called directly by this code (`validation.validate_development`); the model
never writes or sees a validation report it could change. The final scoring tests are not part
of this workflow.
