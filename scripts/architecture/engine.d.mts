export type ArchitectureRule = {
  schemaVersion: number;
  version: string;
  sourceRoots: string[];
  browserEntries: string[];
  serverEntries: string[];
  serverRoots: string[];
  domainForbiddenRoots: string[];
  dataRoots: string[];
  dataPackages: string[];
  interfaceRoots: string[];
  interfaceFiles: string[];
  typeExceptions: { source: string; target: string; reason: string; issue: string }[];
  modules: { id: string; prefixes: string[]; files?: string[] }[];
};
export type ArchitectureViolation = {
  rule: string;
  source: string;
  target: string;
  kind: string;
  line: number;
  reason: string;
  fromModule?: string;
  toModule?: string;
  runtimeContext?: string;
};
export type ArchitectureAnalysis = {
  schemaVersion: number;
  tool: { typescript: string; node: string };
  sourceFiles: number;
  internalEdges: number;
  runtimeEdges: number;
  typeEdges: number;
  browserReachableFiles: number;
  serverReachableFiles: number;
  violations: ArchitectureViolation[];
  dynamicReviews: ArchitectureViolation[];
  typeExceptionsObserved: { source: string; target: string; kind: string }[];
  limitations: string[];
};
export type ArchitectureException = Omit<ArchitectureViolation, "line"> & {
  owner: string;
  issue: string;
  removeWhen: string;
  reviewStatus: string;
};
export type ArchitectureBaseline = {
  schemaVersion: number;
  rulesVersion: string;
  rulesSha256: string;
  sourceCommit: string;
  exceptions: ArchitectureException[];
};
export function violationKey(item: Pick<ArchitectureViolation, "rule" | "source" | "target" | "kind">): string;
export function analyzeProject(input: { root: string; rules: ArchitectureRule }): ArchitectureAnalysis;
export function compareBaseline(analysis: ArchitectureAnalysis, baseline: ArchitectureBaseline, rules: ArchitectureRule): {
  status: string;
  added: ArchitectureViolation[];
  matched: number;
  resolved: ArchitectureException[];
  baselineCommit: string;
};
