export type DemoRole = 'admin' | 'owner' | 'member' | 'viewer';

export type PrototypePage =
  | 'dashboard'
  | 'projects'
  | 'overview'
  | 'plan'
  | 'timeline'
  | 'requirements'
  | 'decisions'
  | 'sources'
  | 'ai-inbox'
  | 'delivery'
  | 'version-detail'
  | 'github'
  | 'trace'
  | 'retrospective'
  | 'candidates'
  | 'assets'
  | 'review'
  | 'asset-detail'
  | 'reuse';

export type DeliveryStatus = 'draft' | 'testing' | 'released' | 'accepted' | 'deprecated';
export type AssetStatus = 'candidate' | 'pending_review' | 'trial' | 'stable' | 'needs_validation' | 'expired' | 'archived';

export type RequirementRef = {
  id: string;
  title: string;
  status: 'confirmed' | 'in_progress' | 'delivered';
};

export type DeliveryArtifact = {
  id: string;
  type: 'demo' | 'document' | 'prompt' | 'repository' | 'deployment';
  name: string;
  detail: string;
};

export type TestRecord = {
  id: string;
  name: string;
  passed: number;
  failed: number;
  conclusion: string;
};

export type DeliveryVersion = {
  id: string;
  versionNo: string;
  name: string;
  status: DeliveryStatus;
  releaseDate?: string;
  scope: string;
  requirements: RequirementRef[];
  artifacts: DeliveryArtifact[];
  tests: TestRecord[];
  environment?: string;
  knownIssues: string[];
  feedback?: string;
  acceptance?: string;
  owner: string;
};

export type RepositoryEvent = {
  id: string;
  kind: 'commit' | 'pr' | 'tag' | 'release';
  title: string;
  author: string;
  occurredAt: string;
  sha?: string;
  status: 'linked' | 'unmatched';
  versionId?: string;
  requirementId?: string;
};

export type AssetCandidate = {
  id: string;
  name: string;
  type: 'prompt' | 'workflow' | 'module' | 'test_set' | 'script';
  problem: string;
  appliesTo: string;
  notFor: string;
  sourceVersion: string;
  maintainer: string;
  status: 'candidate' | 'pending_review' | 'approved' | 'rejected';
};

export type AssetUsage = {
  project: string;
  version: string;
  result: string;
  usedAt: string;
};

export type ReusableAsset = {
  id: string;
  code: string;
  name: string;
  type: AssetCandidate['type'];
  status: AssetStatus;
  maturity: number;
  version: string;
  description: string;
  appliesTo: string;
  notFor: string;
  maintainer: string;
  familiarPeople: string[];
  lastValidatedAt: string;
  versions: Array<{ version: string; publishedAt: string; note: string }>;
  usages: AssetUsage[];
};
