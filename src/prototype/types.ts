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
  | 'trace';

export type DeliveryStatus = 'draft' | 'testing' | 'released' | 'accepted' | 'deprecated';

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
