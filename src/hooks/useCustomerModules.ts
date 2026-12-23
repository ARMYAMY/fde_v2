import { useCallback } from "react";
import { trpc } from "@/providers/trpc";

// Local data shape from customer.data JSON
interface FallbackData {
  priority_poc_scenarios?: Array<Record<string, unknown>>;
  business_pain_points?: Array<Record<string, unknown>>;
  ai_opportunities?: Array<Record<string, unknown>>;
  talk_tracks?: Array<Record<string, unknown>>;
  faq?: Array<Record<string, unknown>>;
  risks?: Array<Record<string, unknown>>;
  stakeholders?: Array<Record<string, unknown>>;
  open_questions?: string[];
}

// Unified hook to fetch all module data for a customer
export function useCustomerModules(
  customerId: number | undefined,
  fallbackData?: FallbackData
) {
  const utils = trpc.useUtils();
  const enabled = !!customerId && customerId > 0;

  const pocQuery = trpc.pocScenario.listByCustomer.useQuery(
    { customerId: customerId! },
    { enabled, retry: false }
  );
  const painQuery = trpc.painPoint.listByCustomer.useQuery(
    { customerId: customerId! },
    { enabled, retry: false }
  );
  const oppQuery = trpc.aiOpportunity.listByCustomer.useQuery(
    { customerId: customerId! },
    { enabled, retry: false }
  );
  const talkQuery = trpc.talkTrack.listByCustomer.useQuery(
    { customerId: customerId! },
    { enabled, retry: false }
  );
  const faqQuery = trpc.faqItem.listByCustomer.useQuery(
    { customerId: customerId! },
    { enabled, retry: false }
  );
  const riskQuery = trpc.riskItem.listByCustomer.useQuery(
    { customerId: customerId! },
    { enabled, retry: false }
  );
  const stakeholderQuery = trpc.stakeholder.listByCustomer.useQuery(
    { customerId: customerId! },
    { enabled, retry: false }
  );
  const questionQuery = trpc.openQuestion.listByCustomer.useQuery(
    { customerId: customerId! },
    { enabled, retry: false }
  );

  // Use API data if available, otherwise fall back to local JSON data
  const hasPocData = pocQuery.data && !pocQuery.isError;
  const hasPainData = painQuery.data && !painQuery.isError;
  const hasOppData = oppQuery.data && !oppQuery.isError;
  const hasTalkData = talkQuery.data && !talkQuery.isError;
  const hasFaqData = faqQuery.data && !faqQuery.isError;
  const hasRiskData = riskQuery.data && !riskQuery.isError;
  const hasStkData = stakeholderQuery.data && !stakeholderQuery.isError;
  const hasQData = questionQuery.data && !questionQuery.isError;

  const pocScenarios = hasPocData ? pocQuery.data : (fallbackData?.priority_poc_scenarios || []);
  const painPoints = hasPainData ? painQuery.data : (fallbackData?.business_pain_points || []);
  const aiOpportunities = hasOppData ? oppQuery.data : (fallbackData?.ai_opportunities || []);
  const talkTracks = hasTalkData ? talkQuery.data : (fallbackData?.talk_tracks || []);
  const faqItems = hasFaqData ? faqQuery.data : (fallbackData?.faq || []);
  const riskItems = hasRiskData ? riskQuery.data : (fallbackData?.risks || []);
  const stakeholders = hasStkData ? stakeholderQuery.data : (fallbackData?.stakeholders || []);
  // Handle both string[] and {question, ...}[] formats for open_questions
  const openQuestions = hasQData
    ? questionQuery.data
    : (fallbackData?.open_questions || []).map((q: unknown) => {
        if (typeof q === "string") return { question: q };
        if (typeof q === "object" && q !== null) {
          const qObj = q as Record<string, unknown>;
          return { question: typeof qObj.question === "string" ? qObj.question : String(q) };
        }
        return { question: String(q) };
      });

  // Loading: only show loading if any API is still loading AND we haven't switched to local
  const anyLoading = pocQuery.isLoading || painQuery.isLoading || oppQuery.isLoading ||
    talkQuery.isLoading || faqQuery.isLoading || riskQuery.isLoading ||
    stakeholderQuery.isLoading || questionQuery.isLoading;
  const usingLocal = pocQuery.isError || painQuery.isError || oppQuery.isError;
  const isLoading = anyLoading && !usingLocal && enabled;

  const isOverviewLoading = enabled && (pocQuery.isLoading || painQuery.isLoading);
  const isOverviewError = enabled && (pocQuery.isError || painQuery.isError);

  async function reloadOverview() {
    await Promise.all([pocQuery.refetch(), painQuery.refetch()]);
  }

  const invalidateAll = useCallback(async () => {
    if (!customerId) return;
    await Promise.all([
      utils.pocScenario.listByCustomer.invalidate({ customerId }),
      utils.painPoint.listByCustomer.invalidate({ customerId }),
      utils.aiOpportunity.listByCustomer.invalidate({ customerId }),
      utils.talkTrack.listByCustomer.invalidate({ customerId }),
      utils.faqItem.listByCustomer.invalidate({ customerId }),
      utils.riskItem.listByCustomer.invalidate({ customerId }),
      utils.stakeholder.listByCustomer.invalidate({ customerId }),
      utils.openQuestion.listByCustomer.invalidate({ customerId }),
    ]);
  }, [utils, customerId]);

  return {
    isLoading,
    isOverviewLoading,
    isOverviewError,
    reloadOverview,
    pocScenarios,
    painPoints,
    aiOpportunities,
    talkTracks,
    faqItems,
    riskItems,
    stakeholders,
    openQuestions,
    invalidateAll,
  };
}

// ── POC Scenario CRUD ──
export function usePocScenarioMutations(customerId: number | undefined) {
  const utils = trpc.useUtils();
  const cid = customerId || 0;

  const create = trpc.pocScenario.create.useMutation({
    onSuccess: () => utils.pocScenario.listByCustomer.invalidate({ customerId: cid }),
  });
  const update = trpc.pocScenario.update.useMutation({
    onSuccess: () => utils.pocScenario.listByCustomer.invalidate({ customerId: cid }),
  });
  const remove = trpc.pocScenario.delete.useMutation({
    onSuccess: () => utils.pocScenario.listByCustomer.invalidate({ customerId: cid }),
  });

  return {
    create: create.mutateAsync,
    update: update.mutateAsync,
    delete: remove.mutateAsync,
    isPending: create.isPending || update.isPending || remove.isPending,
  };
}

// ── Pain Point CRUD ──
export function usePainPointMutations(customerId: number | undefined) {
  const utils = trpc.useUtils();
  const cid = customerId || 0;

  const create = trpc.painPoint.create.useMutation({
    onSuccess: () => utils.painPoint.listByCustomer.invalidate({ customerId: cid }),
  });
  const update = trpc.painPoint.update.useMutation({
    onSuccess: () => utils.painPoint.listByCustomer.invalidate({ customerId: cid }),
  });
  const remove = trpc.painPoint.delete.useMutation({
    onSuccess: () => utils.painPoint.listByCustomer.invalidate({ customerId: cid }),
  });

  return {
    create: create.mutateAsync,
    update: update.mutateAsync,
    delete: remove.mutateAsync,
    isPending: create.isPending || update.isPending || remove.isPending,
  };
}

// ── AI Opportunity CRUD ──
export function useAiOpportunityMutations(customerId: number | undefined) {
  const utils = trpc.useUtils();
  const cid = customerId || 0;

  const create = trpc.aiOpportunity.create.useMutation({
    onSuccess: () => utils.aiOpportunity.listByCustomer.invalidate({ customerId: cid }),
  });
  const update = trpc.aiOpportunity.update.useMutation({
    onSuccess: () => utils.aiOpportunity.listByCustomer.invalidate({ customerId: cid }),
  });
  const remove = trpc.aiOpportunity.delete.useMutation({
    onSuccess: () => utils.aiOpportunity.listByCustomer.invalidate({ customerId: cid }),
  });

  return {
    create: create.mutateAsync,
    update: update.mutateAsync,
    delete: remove.mutateAsync,
    isPending: create.isPending || update.isPending || remove.isPending,
  };
}

// ── Talk Track CRUD ──
export function useTalkTrackMutations(customerId: number | undefined) {
  const utils = trpc.useUtils();
  const cid = customerId || 0;

  const create = trpc.talkTrack.create.useMutation({
    onSuccess: () => utils.talkTrack.listByCustomer.invalidate({ customerId: cid }),
  });
  const update = trpc.talkTrack.update.useMutation({
    onSuccess: () => utils.talkTrack.listByCustomer.invalidate({ customerId: cid }),
  });
  const remove = trpc.talkTrack.delete.useMutation({
    onSuccess: () => utils.talkTrack.listByCustomer.invalidate({ customerId: cid }),
  });

  return {
    create: create.mutateAsync,
    update: update.mutateAsync,
    delete: remove.mutateAsync,
    isPending: create.isPending || update.isPending || remove.isPending,
  };
}

// ── FAQ Item CRUD ──
export function useFaqItemMutations(customerId: number | undefined) {
  const utils = trpc.useUtils();
  const cid = customerId || 0;

  const create = trpc.faqItem.create.useMutation({
    onSuccess: () => utils.faqItem.listByCustomer.invalidate({ customerId: cid }),
  });
  const update = trpc.faqItem.update.useMutation({
    onSuccess: () => utils.faqItem.listByCustomer.invalidate({ customerId: cid }),
  });
  const remove = trpc.faqItem.delete.useMutation({
    onSuccess: () => utils.faqItem.listByCustomer.invalidate({ customerId: cid }),
  });

  return {
    create: create.mutateAsync,
    update: update.mutateAsync,
    delete: remove.mutateAsync,
    isPending: create.isPending || update.isPending || remove.isPending,
  };
}

// ── Risk Item CRUD ──
export function useRiskItemMutations(customerId: number | undefined) {
  const utils = trpc.useUtils();
  const cid = customerId || 0;

  const create = trpc.riskItem.create.useMutation({
    onSuccess: () => utils.riskItem.listByCustomer.invalidate({ customerId: cid }),
  });
  const update = trpc.riskItem.update.useMutation({
    onSuccess: () => utils.riskItem.listByCustomer.invalidate({ customerId: cid }),
  });
  const remove = trpc.riskItem.delete.useMutation({
    onSuccess: () => utils.riskItem.listByCustomer.invalidate({ customerId: cid }),
  });

  return {
    create: create.mutateAsync,
    update: update.mutateAsync,
    delete: remove.mutateAsync,
    isPending: create.isPending || update.isPending || remove.isPending,
  };
}

// ── Customer Update ─────────────────────────────────────
export function useCustomerUpdate() {
  const utils = trpc.useUtils();

  const update = trpc.customer.update.useMutation({
    onSuccess: (_data, variables) => {
      utils.customer.list.invalidate();
      utils.customer.listByName.invalidate(); // invalidate all listByName queries
      utils.customer.getBySlug.invalidate({ slug: variables.slug });
      utils.customerGroup.getMaster.invalidate();
      utils.customerGroup.directory.invalidate();
    },
  });

  return {
    update: update.mutateAsync,
    isPending: update.isPending,
  };
}
