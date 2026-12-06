# Tests

None of these tests call a paid model or a public network. Agents are replaced by fixed replies
or a fake model server on the local machine.

| Command | What it covers |
| --- | --- |
| `npm test` | Reference contracts on a local chain: permissions, exact amounts, order, duplicates, failed transfers |
| `npm run test:api` | Backend API: drafts, confirmation, generation runs, actions, hosted mode, restarts |
| `npm run e2e` | Data formats between Node and Python, and the bridge process |
| `npm run test:agent1`, `test:agent2`, `test:agent3` | Each agent with fixed or fake model replies |
| `npm run test:validation` | The validator's self-tests |
| `npm run test:v2` | Contracts with a review period: reference contract, validator tests, API, drafting |
| `npm run test:sepolia` | Sepolia code against a local node |
| `npm run test:eval` | The evaluation pipeline: case freeze, experiments, scoring generation, fine-tuning data |

Test scenarios and expected messages are in English. Some parsing tests use other languages and
currency formats on purpose.

The final scoring tests are in [scoring/](../scoring/), not here.
