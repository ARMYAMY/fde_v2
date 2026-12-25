// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConfirmProvider } from '../src/components/common/AppConfirm';

function customerMaster(anonymous = false, version = 3) {
  const brief = anonymous ? '陈**确认试点范围' : '陈明远确认试点范围';
  return { id: 1, name: '合成匿名客户', ownerUserId: 7, canWrite: false, canTransferOwner: false,
    contactPrivacy: { anonymous, version }, visits: [{ id: 11, name: '合成匿名客户', slug: 'privacy-brief',
      customerGroupId: 1, userId: 7, source: 'knowledge_pack', summary: brief, data: { one_minute_brief: brief } }] };
}
const api = vi.hoisted(() => ({ master: undefined as ReturnType<typeof customerMaster> | undefined, loading: false, update: vi.fn() }));
vi.mock('../src/providers/trpc', () => {
  const idle = { data: undefined, isLoading: false, isSuccess: false };
  const mutation = { useMutation: () => ({ mutate: vi.fn(), isPending: false }) };
  return { trpc: { useUtils: () => ({}),
    customerGroup: {
      getMaster: { useQuery: (_input: unknown, options: { enabled: boolean }) => options.enabled
        ? { data: api.master, isLoading: api.loading, isSuccess: !api.loading } : idle },
      getBusinessState: { useQuery: () => idle }, setBusinessState: mutation, setStage: mutation,
    },
    customer: { listByName: { useQuery: () => idle }, getBySlug: { useQuery: () => idle }, updateStage: mutation },
  } };
});
vi.mock('../src/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 7 }, isAdmin: false }) }));
vi.mock('../src/hooks/useApiCustomers', () => ({ useApiCustomers: () => ({ deleteCustomer: vi.fn(), isDeleting: false }) }));
vi.mock('../src/hooks/useStages', () => ({ useStages: () => ({ list: { data: [] } }) }));
vi.mock('../src/hooks/useCustomerModules', () => {
  const mutations = () => ({ create: vi.fn(), update: vi.fn(), delete: vi.fn() });
  return {
    useCustomerModules: () => ({ pocScenarios: [], painPoints: [], aiOpportunities: [], talkTracks: [], faqItems: [], riskItems: [], openQuestions: [] }),
    usePocScenarioMutations: mutations, usePainPointMutations: mutations, useAiOpportunityMutations: mutations,
    useTalkTrackMutations: mutations, useFaqItemMutations: mutations, useRiskItemMutations: mutations,
    useCustomerUpdate: () => ({ update: api.update }),
  };
});
vi.mock('../src/components/common/AppNotifications', () => ({ useNotify: () => ({ success: vi.fn() }) }));
vi.mock('../src/components/VisitAiSummaryCard', () => ({ default: () => null }));
vi.mock('../src/components/VisitBriefDrawer', () => ({ default: () => null }));
vi.mock('../src/components/LegacyRecordsDrawer', () => ({ default: () => null }));
vi.mock('../src/features/customer/ContactPrivacySettings', () => ({ default: () => null }));

import CustomerDetail from '../src/pages/CustomerDetail';

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  api.master = customerMaster(); api.loading = false; api.update.mockReset();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
async function render() {
  await act(async () => root.render(<MemoryRouter initialEntries={['/customers/profile?groupId=1&view=overview&scope=meeting&visit=privacy-brief']}>
    <ConfirmProvider><CustomerDetail /></ConfirmProvider>
  </MemoryRouter>));
}
function briefCard() {
  return Array.from(host.querySelectorAll('h3')).find(title => title.textContent === '一分钟速览')!.parentElement!.parentElement!;
}
async function editBrief() {
  const edit = Array.from(briefCard().querySelectorAll('button')).find(button => button.textContent?.trim() === '编辑')!;
  await act(async () => edit.click());
  return briefCard().querySelector('textarea')!;
}
async function typeDraft(field: HTMLTextAreaElement) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '陈明远的尚未保存速览');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it.each([false, true])('discards the old brief edit after a privacy change, with a loading interval: %s', async loading => {
  await render();
  const field = await editBrief();
  await typeDraft(field);
  expect(field.value).toBe('陈明远的尚未保存速览');
  if (loading) { api.master = undefined; api.loading = true; await render(); }
  api.master = customerMaster(true, 4); api.loading = false;
  await render();
  expect(briefCard().querySelector('textarea')).toBeNull();
  expect(host.textContent).not.toContain('陈明远');
  expect(briefCard().textContent).toContain('陈**确认试点范围');
  expect((await editBrief()).value).toBe('陈**确认试点范围');
  expect(api.update).not.toHaveBeenCalled();
});

it('keeps an unsaved brief when the same policy is read again, including a temporary missing master', async () => {
  await render();
  await typeDraft(await editBrief());
  api.master = customerMaster();
  await render();
  expect(briefCard().querySelector('textarea')!.value).toBe('陈明远的尚未保存速览');
  api.master = undefined; api.loading = true; await render();
  api.master = customerMaster(); api.loading = false; await render();
  expect(briefCard().querySelector('textarea')!.value).toBe('陈明远的尚未保存速览');
  expect(api.update).not.toHaveBeenCalled();
});
