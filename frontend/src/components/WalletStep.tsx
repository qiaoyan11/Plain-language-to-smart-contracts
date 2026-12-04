import { useEffect, useState } from "react";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

// The two wallets of the agreement, typed (or filled with Tab) before confirming, so the user sees
// and accepts who deposits and who is paid. This demo signs with its built-in test wallets, so an
// address must be that wallet; connecting the user's own wallet is future work.
export function WalletStep({
  client,
  provider,
  disabled = false,
  onReady,
}: {
  client: string;
  provider: string;
  disabled?: boolean;
  onReady: (ready: boolean) => void;
}) {
  const [values, setValues] = useState({ client: "", provider: "" });
  const rows = [
    { key: "client", label: "Client wallet · deposits and approves payments", expected: client },
    { key: "provider", label: "Provider wallet · receives payments", expected: provider },
  ] as const;
  const problem = (value: string, expected: string) =>
    !value
      ? null
      : !ADDRESS.test(value)
        ? "Enter a full address: 0x followed by 40 letters and digits."
        : value.toLowerCase() !== expected.toLowerCase()
          ? "This demo can only sign with its test wallet here. Connecting your own wallet is planned."
          : null;
  const complete = rows.every((r) => values[r.key] && !problem(values[r.key], r.expected));
  useEffect(() => onReady(complete), [complete, onReady]);
  return (
    <section className="my-6 space-y-4" aria-labelledby="wallets-heading">
      <h2 id="wallets-heading">Wallets</h2>
      <p className="text-sm text-muted-foreground">
        On the test network, two built-in test wallets sign for the client and the provider. Press
        Tab in an empty field to fill in its test wallet.
      </p>
      {rows.map((r) => {
        const value = values[r.key],
          issue = problem(value, r.expected);
        return (
          <label key={r.key} className="block">
            <span className="field-label">{r.label}</span>
            <input
              className="field font-mono"
              value={value}
              placeholder={r.expected}
              disabled={disabled}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={Boolean(issue)}
              aria-describedby={issue ? `${r.key}-wallet-issue` : undefined}
              onChange={(e) => setValues((v) => ({ ...v, [r.key]: e.target.value.trim() }))}
              onKeyDown={(e) => {
                // Tab fills the suggested wallet, then moves on as usual.
                if (e.key === "Tab" && !e.shiftKey && !value)
                  setValues((v) => ({ ...v, [r.key]: r.expected }));
              }}
            />
            {issue && (
              <span id={`${r.key}-wallet-issue`} className="mt-1 block text-xs text-destructive">
                {issue}
              </span>
            )}
          </label>
        );
      })}
    </section>
  );
}
