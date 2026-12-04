import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { GenerationResultView } from "@/components/GenerationResultView";
import { failureHelp } from "@/lib/generationFailure";
import type { GenerationRun } from "@/api/types";

afterEach(cleanup);
const run = (failure: { code: string; message: string } | null): GenerationRun =>
  ({
    schemaVersion: 1,
    id: "r1",
    projectId: "p1",
    specVersion: 1,
    confirmationId: "c1",
    status: "completed",
    createdAt: "2026-12-04T06:26:55Z",
    finishedAt: "2026-12-04T06:28:57Z",
    error: null,
    generatedDeploymentEnabled: false,
    result: {
      status: "toolError",
      sourceBundle: null,
      validationReport: null,
      attempts: [],
      failure,
    },
  }) as unknown as GenerationRun;

describe("a generation that stopped", () => {
  it("says what happened, what to do next, and keeps the server's reason one click away", () => {
    render(
      <GenerationResultView
        currentVersion={1}
        run={run({
          code: "MODEL_HTTP_400",
          message:
            "MODEL_HTTP_400: the model server at x refused the request: context length is 16384",
        })}
      />,
    );
    expect(screen.getByRole("heading", { name: "Contract generation stopped" })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(
      /refused the request, so trying again will not help/,
    );
    expect(screen.getByText("Technical details")).toBeVisible();
    expect(screen.getByText(/context length is 16384/)).toBeInTheDocument();
  });
  it("tells the person to wait for a model that is starting, and handles runs saved before reasons existed", () => {
    expect(failureHelp("MODEL_STARTING")).toMatch(/Wait a minute, then start another generation/);
    expect(failureHelp("MODEL_NETWORK")).toMatch(/did not answer in time/);
    expect(failureHelp("MODEL_HTTP_503")).toMatch(/did not answer in time/);
    expect(failureHelp("MODEL_HTTP_429")).toMatch(/busy or unavailable/);
    render(<GenerationResultView currentVersion={1} run={run(null)} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/Start another generation to try again/);
    expect(screen.queryByText("Technical details")).toBeNull();
  });
});
