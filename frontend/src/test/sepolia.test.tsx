import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MilestoneLedger, PendingTransaction, TransactionHistory } from "@/components/EscrowLedger";
import type { Project } from "@/api/client";

const hash = (n: number) => "0x" + String(n).repeat(64).slice(0, 64);
const base: Project = {
  schemaVersion: 2,
  id: "p1",
  name: "Website",
  clientWallet: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  developerWallet: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  createdAt: "2026-11-28T00:00:00Z",
  totalAmountWei: "3000000000000000",
  escrowBalanceWei: "3000000000000000",
  contractAddress: "0x1111111111111111111111111111111111111111",
  funded: true,
  milestones: [
    { id: 1, title: "Homepage", amountWei: "1000000000000000", paid: false },
    { id: 2, title: "Full site", amountWei: "2000000000000000", paid: false },
  ],
  transactions: [
    { action: "deploy", hash: hash(1), blockNumber: 10, status: 1 },
    { action: "deposit", hash: hash(2), blockNumber: 11, status: 1 },
  ],
};
const sepolia: Project = {
  ...base,
  network: { chainId: 11155111, name: "sepolia", explorer: "https://sepolia.etherscan.io" },
};

afterEach(cleanup);

describe("Sepolia projects", () => {
  it("links every receipt to Etherscan", () => {
    render(<TransactionHistory project={sepolia} />);
    const links = screen.getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      `https://sepolia.etherscan.io/tx/${hash(1)}`,
      `https://sepolia.etherscan.io/tx/${hash(2)}`,
    ]);
  });

  it("keeps plain hashes on the private test chain", () => {
    render(<MilestoneLedger project={base} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(new RegExp(hash(2)))).toBeTruthy();
  });

  it("shows a transaction that Sepolia has not confirmed yet", () => {
    render(
      <PendingTransaction
        project={{
          ...sepolia,
          pendingTransaction: { action: "acceptMilestone", milestoneId: 1, hash: hash(3) },
        }}
      />,
    );
    expect(screen.getByRole("status").textContent).toMatch(
      /Waiting for Sepolia to confirm: Milestone 1 paid\. It was sent once and will not be sent again/,
    );
    expect(screen.getByRole("link").getAttribute("href")).toBe(
      `https://sepolia.etherscan.io/tx/${hash(3)}`,
    );
  });
});
