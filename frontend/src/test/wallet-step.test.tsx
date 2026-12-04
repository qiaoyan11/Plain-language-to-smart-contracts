import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WalletStep } from "@/components/WalletStep";

const CLIENT = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const PROVIDER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
afterEach(cleanup);

describe("wallet step before confirming", () => {
  it("shows the test wallets in grey, and Tab fills an empty field", () => {
    const onReady = vi.fn();
    render(<WalletStep client={CLIENT} provider={PROVIDER} onReady={onReady} />);
    const client = screen.getByLabelText(/Client wallet/) as HTMLInputElement;
    const provider = screen.getByLabelText(/Provider wallet/) as HTMLInputElement;
    expect(client.value).toBe("");
    expect(client.placeholder).toBe(`e.g. ${CLIENT}`);
    expect(onReady).toHaveBeenLastCalledWith(false);
    fireEvent.keyDown(client, { key: "Tab" });
    expect(client.value).toBe(CLIENT);
    expect(onReady).toHaveBeenLastCalledWith(false);
    fireEvent.keyDown(provider, { key: "Tab" });
    expect(provider.value).toBe(PROVIDER);
    expect(onReady).toHaveBeenLastCalledWith(true);
  });
  it("does not overwrite a typed address, and explains an address the demo cannot sign for", () => {
    const onReady = vi.fn();
    render(<WalletStep client={CLIENT} provider={PROVIDER} onReady={onReady} />);
    const client = screen.getByLabelText(/Client wallet/) as HTMLInputElement;
    fireEvent.change(client, { target: { value: "0x123" } });
    fireEvent.keyDown(client, { key: "Tab" });
    expect(client.value).toBe("0x123");
    expect(screen.getByText(/Enter a full address/)).toBeVisible();
    fireEvent.change(client, { target: { value: "0x" + "a".repeat(40) } });
    expect(screen.getByText(/can only sign with its test wallet/)).toBeVisible();
    fireEvent.change(client, { target: { value: CLIENT.toLowerCase() } });
    expect(screen.queryByText(/can only sign/)).toBeNull();
    fireEvent.keyDown(screen.getByLabelText(/Provider wallet/), { key: "Tab" });
    expect(onReady).toHaveBeenLastCalledWith(true);
  });
  it("marks empty fields red with a prompt after a confirm attempt, and puts the cursor in the first", () => {
    const onReady = vi.fn();
    const { rerender } = render(
      <WalletStep client={CLIENT} provider={PROVIDER} onReady={onReady} />,
    );
    expect(screen.queryByText(/Enter the client wallet address/)).toBeNull();
    rerender(<WalletStep client={CLIENT} provider={PROVIDER} showMissing onReady={onReady} />);
    const client = screen.getByLabelText(/Client wallet/);
    expect(client).toHaveAttribute("aria-invalid", "true");
    expect(client).toHaveFocus();
    expect(screen.getByText(/Enter the client wallet address\. Press Tab/)).toBeVisible();
    expect(screen.getByText(/Enter the provider wallet address/)).toBeVisible();
    fireEvent.keyDown(client, { key: "Tab" });
    expect(screen.queryByText(/Enter the client wallet address/)).toBeNull();
    expect(screen.getByLabelText(/Client wallet/)).toHaveAttribute("aria-invalid", "false");
  });
});
