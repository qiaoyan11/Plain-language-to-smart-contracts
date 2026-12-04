export type Wei = string;

export interface MilestoneDraft {
  title: string;
  amountWei: Wei;
}

export interface ProjectDraft {
  name: string;
  clientWallet: string;
  developerWallet: string;
  milestones: MilestoneDraft[];
}

export interface Project extends Omit<ProjectDraft, "milestones"> {
  schemaVersion: 2;
  id: string;
  createdAt: string;
  totalAmountWei: Wei;
  escrowBalanceWei: Wei;
  contractAddress: string | null;
  funded: boolean;
  milestones: Array<
    MilestoneDraft & {
      id: number;
      paid: boolean;
      /** v2 only: chain time of the current delivery, 0 when not delivered. */
      deliveredAt?: number;
      /** v2 only: change requests made for this milestone so far. */
      changeRequests?: number;
    }
  >;
  /** v2 agreed terms, present before deployment too. */
  reviewPeriodSeconds?: number;
  changeRequestLimit?: number;
  /** v2 only, read from the deployed contract. */
  review?: ReviewState;
  transactions: Array<{
    action: string;
    milestoneId?: number;
    hash: string;
    blockNumber: number;
    status: number;
  }>;
  /** Sepolia only: the public network and its block explorer. */
  network?: { chainId: number; name: "sepolia"; explorer: string | null };
  /** Sepolia only: a signed transaction the network has not confirmed yet. */
  pendingTransaction?: { action: string; milestoneId?: number; hash: string };
}

export type ProjectAction =
  { action: "deploy" } | { action: "deposit" } | { action: "acceptMilestone"; milestoneId: number };

/** v2 review rules as the deployed contract reports them, with the chain time of the snapshot. */
export interface ReviewState {
  periodSeconds: number;
  changeRequestLimit: number;
  chainTime: number;
}
export type MilestoneAction =
  "acceptMilestone" | "submitDelivery" | "requestChanges" | "claimMilestone";
/** Operations the payment buttons can prepare; amounts and recipients always come from the backend. */
export type KnownAction = { action: "deposit" } | { action: MilestoneAction; milestoneId: number };

export interface ConfirmedSpec {
  schemaVersion: 1;
  projectId: string;
  specVersion: number;
  name: string;
  clientWallet: string;
  developerWallet: string;
  milestones: Array<{
    id: number;
    title: string;
    amountWei: Wei;
  }>;
  totalAmountWei: Wei;
  approvalRole: "client";
  refundPolicy: "none";
  deadline: null;
  /** v2: seconds the client has to review each delivery; absent or null means approval only. */
  reviewPeriodSeconds?: number | null;
  /** v2: change requests allowed per milestone during review; 0 means no limit. */
  changeRequestLimit?: number;
}

export type DraftSpec = Omit<
  ConfirmedSpec,
  "clientWallet" | "developerWallet" | "milestones" | "totalAmountWei"
> & {
  clientWallet: string | null;
  developerWallet: string | null;
  milestones: Array<{
    id: number;
    title: string;
    amountWei: Wei | null;
  }>;
  totalAmountWei: Wei | null;
};

export interface ConfirmationRecord {
  projectId: string;
  specVersion: number;
  confirmationId: string;
  confirmedAt: string;
}

export interface ClarifyInput {
  message: string;
  history: Array<{
    role: "user" | "assistant";
    content: string;
  }>;
  draftSpec: DraftSpec | null;
}

export interface ClarifyResult {
  status: "needsClarification" | "readyForConfirmation" | "unsupported";
  draftSpec: DraftSpec;
  questions: Array<{
    field: string;
    question: string;
  }>;
  unsupportedTerms: string[];
  separateTerms?: string[];
  /** Conditions from the user's agreement that the contract does not enforce; they do not block. */
  notEnforced?: string[];
  /** Rates used to convert amounts written in other currencies into test ETH. */
  exchangeRates?: ExchangeRate[];
}

export interface ExchangeRate {
  currency: string;
  /** Units of the currency per test ETH, as a decimal string such as "1667.36". */
  unitsPerEth: string;
  source: "live" | "cached" | "stated" | "reference";
  asOf: string | null;
  provider: string | null;
}

export interface DraftContext {
  clarificationEnabled: boolean;
  mode: "local-chain" | "sepolia";
  clientWallet: string;
  developerWallet: string;
}

export interface DraftSession {
  id: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  messages: Array<{ role: "user"; content: string }>;
  turns?: Array<{
    revision: number;
    reply: string;
    question: { field: string; question: string } | null;
  }>;
  result: ClarifyResult | null;
  busy: boolean;
  pendingMessage: { content: string; requestKey: string; expectedRevision: number } | null;
  lastError: string | null;
  confirmedProjectId: string | null;
  /** Conditions flagged on an earlier turn that the contract no longer has to enforce. */
  settledTerms?: string[];
}

export interface BuildSettings {
  evmVersion: "paris";
  optimizer: { enabled: true; runs: 200 };
}

export interface SourceBundle {
  projectId: string;
  specVersion: number;
  sources: Record<string, string>;
  entryFile: string;
  entryContract: string;
  compilerVersion: "0.8.28";
  buildSettings: BuildSettings;
  dependencies: [];
  sourceHash: string;
}

export interface Artifact {
  abi: unknown[];
  bytecode: string;
  compilerVersion: "0.8.28";
  buildSettings: BuildSettings;
  sourceHash: string;
  constructorTypes: ["address", "address", "uint256[]"];
}

export interface ValidationReport {
  reportId: string;
  projectId: string;
  specVersion: number;
  sourceHash: string;
  suiteVersion: string;
  mode: "development";
  status: "passed" | "failed" | "toolError";
  checks: Array<{
    name: "compilation" | "staticAnalysis" | "clauseTests";
    status: "passed" | "failed" | "skipped" | "toolError";
    findings: Array<{
      code: string;
      severity: string;
      message: string;
      file: string | null;
      line: number | null;
    }>;
  }>;
  artifact: Artifact | null;
}

export interface GenerateInput {
  spec: ConfirmedSpec;
  confirmation: ConfirmationRecord;
  runConfig: {
    validationMode: "none" | "development";
    maxRepairs: number;
    feedbackSetting: "baseline" | "A" | "B" | "C";
    model: string;
  };
}

export interface GenerateResult {
  status: "generated" | "validated" | "failed" | "toolError";
  /** Why a toolError run stopped: the model server's or a check tool's own reason. */
  failure?: { code: string; message: string } | null;
  sourceBundle: SourceBundle | null;
  validationReport: ValidationReport | null;
  attempts: Array<{
    attempt: number;
    sourceHash: string;
    reportId: string | null;
    feedbackUsed: string[];
  }>;
}

export interface DeploymentRecord {
  chainId: number;
  contractAddress: string;
  abi: unknown[];
  sourceHash: string;
  specVersion: number;
}

export interface PlanInput {
  message: string;
  projectId: string;
  deployment: DeploymentRecord;
  snapshot: Project;
}

export interface PlanResult {
  status: "needsClarification" | "readyForConfirmation" | "blocked";
  question: string | null;
  intent: {
    projectId: string;
    chainId: number;
    contractAddress: string;
    action: "query" | "deposit" | MilestoneAction;
    milestoneId: number | null;
  } | null;
  summary: string;
}

export interface AgreementContext {
  interfaceVersion: 1;
  spec: ConfirmedSpec;
  confirmation: ConfirmationRecord | null;
  latestRunId: string | null;
  generationEnabled: boolean;
  generatedDeploymentEnabled: boolean;
  recoveredOnFreshChain?: boolean;
  operationsEnabled?: boolean;
  draftOrigin?: { draftId: string; revision: number };
  deployment?:
    | (Omit<DeploymentRecord, "abi"> & {
        kind: "generated" | "reference";
        runId: string | null;
      })
    | null;
}
export interface GenerationRun {
  schemaVersion: 1;
  id: string;
  projectId: string;
  specVersion: number;
  confirmationId: string;
  status: "running" | "completed" | "error" | "obsolete";
  createdAt: string;
  finishedAt: string | null;
  result: GenerateResult | null;
  error: { code: "GENERATION_TIMEOUT" | "GENERATION_TOOL_ERROR"; message: string } | null;
  generatedDeploymentEnabled: boolean;
  /** While running: the stage the worker last reported. */
  progress?: GenerationProgress;
}

export interface GenerationProgress {
  stage: "writing" | "checking" | "repairing" | "finishing";
  /** Counts from 1; each repair is a new attempt. */
  attempt: number;
  maxAttempts: number;
  /** For a repair: the checks the previous attempt failed. */
  failedChecks: Array<"compilation" | "staticAnalysis" | "clauseTests">;
  at: string;
}
