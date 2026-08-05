export type Evidence = {
  id?: string;
  speaker?: string;
  timestamp?: string;
  quote: string;
  conclusion?: string;
  module?: string;
};

export type CustomerProfile = {
  name: string;
  industry?: string;
  core_business?: string[];
  known_projects?: string[];
  ai_maturity?: string;
  key_constraints?: string[];
  size?: string;
  location?: string;
  [key: string]: unknown;
};

export type Stakeholder = {
  role: string;
  speaker?: string;
  influence?: 'high' | 'medium' | 'low' | 'unknown' | string;
  attitude?: string;
  concerns?: string[];
  evidence?: Evidence;
};

export type PainPoint = {
  pain: string;
  impact?: string;
  urgency?: 'high' | 'medium' | 'low' | string;
  evidence?: Evidence;
};

export type AiOpportunity = {
  scenario: string;
  type?: 'explicit' | 'potential' | string;
  priority?: 'P0' | 'P1' | 'P2' | string;
  value?: string;
  difficulty?: string;
  risk?: string;
  evidence?: Evidence;
  industry?: string;
  customerId?: string;
  customerName?: string;
};

export type PocScenario = {
  name: string;
  goal?: string;
  success_criteria?: string[];
  steps?: string[];
  demo_data?: string;
  key_points?: string[];
  likely_questions?: string[];
  fallback?: string;
};

export type TalkTrack = {
  id?: string;
  scene?: string;
  script: string;
  intent?: string;
  risk?: string;
  evidence?: string;
  customer?: string;
  customerId?: string;
  customerName?: string;
  type?: 'value_guidance' | 'tech_explanation' | 'risk_clarification' | 'objection_handling' | 'next_step' | string;
};

export type FaqItem = {
  id?: string;
  question: string;
  answer: string;
  type?: string;
  risk?: 'high' | 'medium' | 'low' | string;
  needs_internal_confirmation?: boolean;
  evidence?: string;
  customer?: string;
  customerId?: string;
  customerName?: string;
};

export type RiskItem = {
  risk: string;
  level?: 'high' | 'medium' | 'low' | string;
  category?: string;
  mitigation?: string;
};

export type VisitPlaybook = {
  pre_meeting?: {
    background_to_read?: string[];
    cases_to_prepare?: string[];
    demos_to_prepare?: string[];
    questions_to_confirm?: string[];
    materials_to_bring?: string[];
  };
  opening_script?: string;
  discovery_questions?: DiscoveryQuestion[];
  demo_strategy?: {
    goal?: string;
    demo_data?: string;
    steps?: string[];
    key_points?: string[];
    likely_questions?: string[];
    fallback?: string;
  };
  post_meeting?: {
    action_24h?: string[];
    action_3d?: string[];
    next_meeting_goal?: string;
    needs_customer?: string[];
    needs_internal?: string[];
  };
};

export type DiscoveryQuestion = {
  priority?: 'P0' | 'P1' | 'P2' | string;
  question: string;
  why_ask?: string;
  judge_what?: string;
  follow_up?: string;
};

export type CommunicationStrategy = {
  core_message?: string;
  main_line?: string;
  key_points?: string[];
  avoid_topics?: string[];
  avoid?: string[];
  recommended_approach?: string;
  best_message?: string;
};

export type TrainingPath = {
  quick_start?: string[];
  deep_dive?: string[];
  practice_scenarios?: string[];
};

export type CustomerKnowledgePack = {
  customer_summary: string;
  one_minute_brief?: string;
  customer_profile: CustomerProfile;
  stakeholders: Stakeholder[];
  business_pain_points: PainPoint[];
  ai_opportunities: AiOpportunity[];
  priority_poc_scenarios: PocScenario[];
  communication_strategy: CommunicationStrategy;
  visit_playbook: VisitPlaybook;
  talk_tracks: TalkTrack[];
  faq: FaqItem[];
  training_path: TrainingPath;
  glossary: Array<Record<string, unknown>>;
  risks: RiskItem[];
  open_questions: string[];
  evidence_map: Evidence[];
};

export type CustomerIndexItem = {
  id: string;
  name: string;
  industry: string;
  summary: string;
  priority_scenarios: string[];
  tags: string[];
  file: string;
  ai_maturity?: string;
  risk_tags?: string[];
};

export type CustomerMeta = {
  id: string;
  display_name: string;
  source_file: string;
  updated_at: string;
  tags: string[];
  industry: string;
  data: CustomerKnowledgePack;
  indexItem: CustomerIndexItem;
};

export type SearchResultItem = {
  item: unknown;
  score: number;
  type: 'customer' | 'scenario' | 'faq' | 'talk_track' | 'risk' | 'evidence' | 'pain_point';
  customerId?: string;
  customerName?: string;
};
