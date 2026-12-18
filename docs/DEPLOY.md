# Hosting the app (Railway)

The hosted app shows a cover page that asks for an access key. Each key has its own workspace of
projects and drafts, and a daily limit of model calls. Amounts are test ETH only.

## What runs

One container (`Dockerfile`), started with `node scripts/serve.cjs`:

- `backend/gateway.cjs` on the public port: the cover page, a login cookie, one workspace per
  key, daily limits, and only requests from the site's own pages may change data.
- `backend/server.cjs` (the API, the agents and the chain) and the built web app, both listening
  only on 127.0.0.1.

Data is kept in `/data` (a mounted volume): projects, drafts, chain history and run records. A
redeploy keeps it.

## Settings

| Variable | Required | Meaning |
| --- | --- | --- |
| `OPENAI_API_KEY` | yes | Used by the three agents. A project key with a monthly budget is safest. |
| `ACCORD_ACCESS_KEYS` | yes | Comma-separated keys, optionally named: `alice=xxxx,ta=yyyy`. At least 12 characters each. |
| `ACCORD_SESSION_SECRET` | recommended | A random string of 32+ characters, so logins survive restarts. |
| `ACCORD_LIMIT_MESSAGES`, `ACCORD_LIMIT_GENERATIONS`, `ACCORD_LIMIT_REQUESTS` | no | Daily limits per key for messages, contract generations and Agent 3 requests (default 150 / 15 / 150). |
| `ACCORD_CHAIN=sepolia` with `SEPOLIA_RPC_URL`, `SEPOLIA_CLIENT_KEY`, `SEPOLIA_PROVIDER_KEY` | no | Use Sepolia instead of the private chain ([SEPOLIA.md](SEPOLIA.md)). All visitors share the two test wallets. |
| `AGENT1_BASE_URL`, `AGENT1_MODEL`, `AGENT1_API_KEY` (and the same for Agents 2 and 3) | no | Use the fine-tuned models served on Modal ([LOCAL_MODELS.md](LOCAL_MODELS.md)). |
| `ACCORD_TEST_CLOCK=off` | no | Hides "skip to the end of the review period" on the private chain. Its clock is shared by all users. |

A random key: `openssl rand -base64 24`.

## Steps on Railway

1. New Project → Deploy from GitHub repo → this repository. Railway reads `Dockerfile` and
   `railway.json`.
2. Variables: set the settings above.
3. Attach a volume at `/data` (1 GB is enough).
4. Settings → Networking → Generate Domain.
5. The first build takes 5 to 10 minutes. Then open the address and enter a key.

The app uses about 450 MB of memory when idle and about 300 MB more while it generates a
contract. To stop paying for compute, remove the deployment; the volume keeps the data. Changing
`ACCORD_ACCESS_KEYS` restarts the service, and removed keys stop working at once.

## Try hosted mode locally

```sh
cd frontend && npm run build && cd ..
ACCORD_ACCESS_KEYS="me=local-test-key-123" PORT=8080 npm run serve
```

Open http://127.0.0.1:8080. This mode calls the real models (`OPENAI_API_KEY` in `.env`).
