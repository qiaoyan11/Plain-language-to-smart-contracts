import { useEffect, useRef, useState } from "react";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

// The two wallets of the agreement, typed (or filled with Tab) before confirming, so the user sees
// and accepts who deposits and who is paid. This demo signs with its built-in test wallets, so an
// address must be that wallet; connecting the user's own wallet is future work.
export function WalletStep({
  client,
  provider,
  disabled = false,
  showMissing = false,
  onReady,
}: {
  client: string;
  provider: string;
  disabled?: boolean;
  /** Set when the user tried to confirm without both wallets: empty fields turn red. */
  showMissing?: boolean;
  onReady: (ready: boolean) => void;
}) {
  const [values, setValues] = useState({ client: "", provider: "" });
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const rows = [
    {
      key: "client",
      name: "client",
      label: "Client wallet · deposits and approves payments",
      expected: client,
    },
    {
      key: "provider",
      name: "provider",
      label: "Provider wallet · receives payments",
      expected: provider,
    },
  ] as const;
  const problem = (value: string, expected: string, label: string) =>
    !value
      ? showMissing
        ? `Enter the ${label} wallet address. Press Tab to fill in its test wallet.`
        : null
      : !ADDRESS.test(value)
        ? "Enter a full address: 0x followed by 40 letters and digits."
        : value.toLowerCase() !== expected.toLowerCase()
          ? "This demo can only sign with its test wallet here. Connecting your own wallet is planned."
          : null;
  const complete = rows.every((r) => values[r.key] && !problem(values[r.key], r.expected, r.name));
  useEffect(() => onReady(complete), [complete, onReady]);
  // After a confirm attempt with a wallet missing, put the cursor in the first empty field.
  useEffect(() => {
    if (!showMissing) return;
    const empty = rows.find((r) => !values[r.key]);
    if (empty) inputs.current[empty.key]?.focus();
    // Only when the prompt appears, not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showMissing]);
  return (
    <section className="my-6 space-y-4" aria-labelledby="wallets-heading">
      <h2 id="wallets-heading">Wallets</h2>
      <p className="text-sm text-muted-foreground">
        On the test network, two built-in test wallets sign for the client and the provider. Press
        Tab in an empty field to fill in its test wallet.
      </p>
      {rows.map((r) => {
        const value = values[r.key],
          issue = problem(value, r.expected, r.name);
        return (
          <label key={r.key} className="block">
            <span className="field-label">{r.label}</span>
            <input
              className="field font-mono"
              ref={(el) => {
                inputs.current[r.key] = el;
              }}
              value={value}
              placeholder={`e.g. ${r.expected}`}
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
