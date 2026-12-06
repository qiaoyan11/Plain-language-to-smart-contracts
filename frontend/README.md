# Web app

React 19, TypeScript, TanStack Start, Vite and Tailwind 4.

## Run

Use Node 22.12 or newer. Start the backend from the repository root (`npm run backend`, or
`npm run demo:live` to start both), then in this folder:

```sh
npm ci
npm run dev        # http://127.0.0.1:5173, /api is proxied to the backend on port 3001
npm test
npm run build
```

## Pages

| Route             | Page                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| `/`               | Describe the agreement or upload a contract, and answer Agent 1's questions                    |
| `/confirm`        | Review the payment summary, the terms the contract will not enforce, and both wallets; confirm |
| `/projects/:id`   | Contract generation and checks, then the escrow: deposit, payments, Agent 3, receipts          |
| `/projects`       | Every saved project and unfinished conversation                                                |
| `/reference-demo` | A demo with the hand-written reference contract, without models                                |

The server owns all state: drafts, confirmations, generation runs and chain data. The browser only
remembers which draft is open. A confirmed agreement cannot be edited; changed terms need a new
agreement.

## Code map

| Path                                                           | Role                                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `src/api/client.ts`                                            | Every call to the backend, and exact wei arithmetic                      |
| `src/api/types.ts`                                             | TypeScript versions of the shared data formats                           |
| `src/components/DraftConversation.tsx`, `DraftSummary.tsx`     | The conversation and the live payment summary                            |
| `src/components/ContractUpload.tsx`, `src/lib/contractFile.ts` | Reading uploaded PDF, Word and text files in the browser                 |
| `src/components/ReviewPeriodOption.tsx`                        | The optional review period on the confirmation page                      |
| `src/components/GenerationResultView.tsx`                      | Progress and results of generation and checks                            |
| `src/components/EscrowLedger.tsx`                              | Milestones, balance, receipts and transaction history                    |
| `src/components/OperationAssistant.tsx`                        | Payment buttons and "Ask in plain language" (Agent 3), with confirmation |
| `src/routes/`                                                  | One file per page (file-based routing)                                   |
