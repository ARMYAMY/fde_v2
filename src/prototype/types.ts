export type DemoRole = 'admin' | 'owner' | 'member' | 'viewer';

export type PrototypePage =
  | 'dashboard'
  | 'projects'
  | 'my-tasks'
  | 'overview'
  | 'plan'
  | 'timeline'
  | 'requirements'
  | 'decisions'
  | 'sources'
  | 'ai-organizer'
  | 'delivery'
  | 'version-detail'
  | 'github';

export type PrototypeRecordOrigin = 'manual' | 'ai_confirmed' | 'system' | 'github_sync';
export type PrototypePriority = 'high' | 'medium' | 'low';

export type PrototypeProjectProfile = {
  background: string;
  objective: string;
  scope: string;
  currentSummary: string;
  origin: PrototypeRecordOrigin;
};

export type PrototypeRequirement = {
  id: string;
  title: string;
  customerStatement: string;
  businessValue: string;
  priority: PrototypePriority;
  status: 'proposed' | 'confirmed' | 'in_progress' | 'delivered' | 'rejected';
  owner?: string;
  sourceName?: string;
  updatedAt: string;
  taskIds: string[];
  origin: PrototypeRecordOrigin;
};

export type PrototypeDecision = {
  id: string;
  title: string;
  problem: string;
  background: string;
  finalChoice: string;
  rationale: string;
  status: 'proposed' | 'confirmed' | 'superseded' | 'cancelled';
  options: DecisionOptionDraft[];
  sourceName?: string;
  origin: PrototypeRecordOrigin;
};

export type PrototypePlanPhase = {
  id: string;
  title: string;
  objective: string;
  plannedStart: string;
  plannedEnd: string;
  expectedOutcome: string;
  status: 'not_started' | 'in_progress' | 'completed';
  origin: PrototypeRecordOrigin;
};

export type PrototypePlanTask = {
  id: string;
  phaseId: string;
  title: string;
  description: string;
  owner?: string;
  priority: PrototypePriority;
  status: 'todo' | 'in_progress' | 'blocked' | 'done';
  progress: number;
  plannedStart: string;
  plannedEnd: string;
  dependency: string;
  requirementIds: string[];
  expectedOutcome: string;
  actualOutcome: string;
  origin: PrototypeRecordOrigin;
};

export type PrototypeProgress = {
  id: string;
  title: string;
  completed: string;
  inProgress: string;
  blockers: string;
  nextStep: string;
  occurredAt: string;
  sourceName?: string;
  origin: PrototypeRecordOrigin;
};

export type PrototypeProjectEventCategory =
  | 'source'
  | 'requirement'
  | 'decision'
  | 'task'
  | 'delivery'
  | 'project_state'
  | 'progress';

export type PrototypeProjectEvent = {
  id: string;
  category: PrototypeProjectEventCategory;
  actionType: string;
  importance: 'key' | 'normal' | 'detail';
  title: string;
  summary: string;
  occurredAt: string;
  actor: string;
  origin: PrototypeRecordOrigin;
  batchKey?: string;
  targetType?: 'source' | 'requirement' | 'decision' | 'task' | 'delivery' | 'project' | 'progress';
  targetId?: string;
};

export type PrototypeRisk = {
  id: string;
  description: string;
  impact: string;
  likelihood: PrototypePriority;
  mitigation: string;
  owner?: string;
  status: 'open' | 'mitigating' | 'closed';
  origin: PrototypeRecordOrigin;
};

export type PrototypeStakeholder = {
  id: string;
  name: string;
  title: string;
  projectRole: string;
  concerns: string;
  influence: PrototypePriority;
  attitude: string;
  lastInteractionAt: string;
  origin: PrototypeRecordOrigin;
};

export type PrototypeSourceDocument = {
  id: string;
  title: string;
  type: 'document' | 'meeting' | 'note' | 'link';
  summary: string;
  occurredAt: string;
  status: 'active' | 'archived';
  version: number;
  origin: PrototypeRecordOrigin;
};

export type PrototypeWorkspaceState = {
  project: {
    code: string;
    name: string;
    customer: string;
    owner: string;
    status: 'active' | 'on_hold' | 'completed';
    riskLevel: 'low' | 'medium' | 'high';
    visibility: 'internal' | 'members';
  };
  profile: PrototypeProjectProfile;
  requirements: PrototypeRequirement[];
  decisions: PrototypeDecision[];
  phases: PrototypePlanPhase[];
  tasks: PrototypePlanTask[];
  progress: PrototypeProgress[];
  events: PrototypeProjectEvent[];
  risks: PrototypeRisk[];
  stakeholders: PrototypeStakeholder[];
  sources: PrototypeSourceDocument[];
};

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
  origin?: PrototypeRecordOrigin;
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

export type AiAnalysisStage = 'idle' | 'parsing' | 'analyzing' | 'ready' | 'applied';

export type AiSuggestionCategory =
  | 'project_profile'
  | 'requirement'
  | 'decision'
  | 'plan'
  | 'progress'
  | 'risk'
  | 'stakeholder'
  | 'delivery';

export type AiSuggestionAction = 'create' | 'update' | 'complete' | 'conflict' | 'duplicate';

export type AiSuggestionKind =
  | 'project_profile'
  | 'requirement'
  | 'decision'
  | 'plan_phase'
  | 'plan_task'
  | 'progress_update'
  | 'risk'
  | 'stakeholder'
  | 'delivery_draft';

export type AiSuggestionBase = {
  id: string;
  kind: AiSuggestionKind;
  category: AiSuggestionCategory;
  action: AiSuggestionAction;
  destination: string;
  sourceName: string;
  evidence: string;
  locator: string;
  currentValue?: string;
  suggestedValue?: string;
  selected: boolean;
  status: 'pending' | 'accepted' | 'rejected';
};

export type ProjectProfileSuggestion = AiSuggestionBase & {
  kind: 'project_profile';
  payload: { background: string; objective: string; scope: string; currentSummary: string };
};

export type RequirementSuggestion = AiSuggestionBase & {
  kind: 'requirement';
  payload: { title: string; customerStatement: string; businessValue: string; priority: 'high' | 'medium' | 'low'; suggestedOwner: string };
};

export type DecisionOptionDraft = { title: string; pros: string; cons: string; cost: string; risk: string; rejectionReason: string };
export type DecisionSuggestion = AiSuggestionBase & {
  kind: 'decision';
  payload: { title: string; problem: string; background: string; finalChoice: string; rationale: string; options: DecisionOptionDraft[] };
};

export type PlanPhaseSuggestion = AiSuggestionBase & {
  kind: 'plan_phase';
  payload: { title: string; objective: string; plannedStart: string; plannedEnd: string; expectedOutcome: string };
};

export type PlanTaskSuggestion = AiSuggestionBase & {
  kind: 'plan_task';
  payload: { title: string; description: string; phase: string; suggestedOwner: string; priority: 'high' | 'medium' | 'low'; plannedStart: string; plannedEnd: string; dependency: string; requirement: string; expectedOutcome: string };
};

export type ProgressSuggestion = AiSuggestionBase & {
  kind: 'progress_update';
  payload: { title: string; completed: string; inProgress: string; blockers: string; nextStep: string; occurredAt: string };
};

export type RiskSuggestion = AiSuggestionBase & {
  kind: 'risk';
  payload: { description: string; impact: string; likelihood: 'high' | 'medium' | 'low'; mitigation: string; suggestedOwner: string; statusSuggestion: string };
};

export type StakeholderSuggestion = AiSuggestionBase & {
  kind: 'stakeholder';
  payload: { name: string; title: string; projectRole: string; concerns: string; influence: 'high' | 'medium' | 'low'; attitude: string; lastInteractionAt: string };
};

export type DeliveryDraftSuggestion = AiSuggestionBase & {
  kind: 'delivery_draft';
  payload: { versionNo: string; name: string; scope: string; requirements: string; artifacts: string; testSuggestion: string; environment: string; knownIssues: string; feedback: string; acceptanceSuggestion: string };
};

export type AiSuggestion =
  | ProjectProfileSuggestion
  | RequirementSuggestion
  | DecisionSuggestion
  | PlanPhaseSuggestion
  | PlanTaskSuggestion
  | ProgressSuggestion
  | RiskSuggestion
  | StakeholderSuggestion
  | DeliveryDraftSuggestion;

export type AiWriteResult = {
  profiles: number;
  requirements: number;
  decisions: number;
  phases: number;
  tasks: number;
  risks: number;
  stakeholders: number;
  progress: number;
  deliveries: number;
};

export type DeliveryEditSection =
  | 'identity'
  | 'scope'
  | 'requirement'
  | 'artifact'
  | 'test'
  | 'environment'
  | 'issue'
  | 'feedback';
