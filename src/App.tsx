import { lazy, type ComponentType } from 'react';
import { Routes, Route, Navigate } from 'react-router';
import { AdminRoute } from '@/components/auth/AdminRoute';

const AppShell = lazyPage(() => import('@/components/layout/AppShell'));
const LandingPage = lazyPage(() => import('@/pages/LandingPage'));
const AccountCenter = lazyPage(() => import('@/pages/AccountCenter'));
const Login = lazyPage(() => import('@/pages/Login'));
const GithubCallback = lazyPage(() => import('@/pages/GithubCallback'));
const Dashboard = lazyPage(() => import('@/pages/Dashboard'));
const CustomerList = lazyPage(() => import('@/pages/CustomerList'));
const CustomerDetail = lazyPage(() => import('@/pages/CustomerDetail'));
const WeeklyReport = lazyPage(() => import('@/pages/WeeklyReport'));
const TalkTracks = lazyPage(() => import('@/pages/TalkTracks'));
const FaqCenter = lazyPage(() => import('@/pages/FaqCenter'));
const Scenarios = lazyPage(() => import('@/pages/Scenarios'));
const UserAdmin = lazyPage(() => import('@/pages/UserAdmin'));
const GlobalSearch = lazyPage(() => import('@/pages/GlobalSearch'));
const ProcessRecording = lazyPage(() => import('@/pages/ProcessRecording'));
const StaffList = lazyPage(() => import('@/pages/StaffList'));
const StaffDetail = lazyPage(() => import('@/pages/StaffDetail'));
const MyTasks = lazyPage(() => import('@/pages/MyTasks'));
const ProjectList = lazyPage(() => import('@/pages/ProjectList'));
const ProjectOverview = lazyPage(() => import('@/pages/ProjectOverview'));
const QuoteList = lazyPage(() => import('@/pages/QuoteList'));
const QuoteDetail = lazyPage(() => import('@/pages/QuoteDetail'));
const QuoteConfirmation = lazyPage(() => import('@/pages/QuoteConfirmation'));
const QuoteContract = lazyPage(() => import('@/pages/QuoteContract'));
const ContractList = lazyPage(() => import('@/pages/ContractList'));
const QuoteBuilder = lazyPage(() => import('@/pages/QuoteBuilder'));
const QuotePriceBook = lazyPage(() => import('@/pages/QuotePriceBook'));
const AiMiddle = lazyPage(() => import('@/pages/AiMiddle'));
const IconLibrary = lazyPage(() => import('@/pages/IconLibrary'));

// A tab can outlive the release that supplied its chunk URLs. Only reload when
// the server actually has a different entry, and preserve the requested hash.
function lazyPage<T extends ComponentType>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      return await load();
    } catch (error) {
      const selector = 'script[type="module"][src]';
      const current = document.querySelector(selector)?.getAttribute('src');
      const response = await fetch(location.href, { cache: 'no-store' });
      if (current && response.ok) {
        const html = new DOMParser().parseFromString(await response.text(), 'text/html');
        const next = html.querySelector(selector)?.getAttribute('src');
        const key = 'fde:last-reloaded-entry';
        if (next && next !== current && sessionStorage.getItem(key) !== current) {
          sessionStorage.setItem(key, current);
          location.reload();
          return new Promise<never>(() => {});
        }
      }
      throw error;
    }
  });
}

if (typeof window !== "undefined" && window.location.pathname.startsWith("/auth/github/callback")) {
  const search = window.location.search;
  window.history.replaceState(null, "", "/#/auth/github/callback" + search);
}

function App() {
  return (
    <Routes>
      {/* Public pages */}
      <Route path="/" element={<LandingPage />} />
      <Route path="/login" element={<Login />} />
      <Route path="/auth/github/callback" element={<GithubCallback />} />
      <Route path="/account" element={<AccountCenter />} />

      {/* App pages - with AppShell layout */}
      <Route element={<AppShell />}>
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/weekly-report" element={<WeeklyReport />} />
        <Route path="/my-tasks" element={<MyTasks />} />
        <Route path="/projects" element={<ProjectList />} />
        <Route path="/projects/:projectId/*" element={<ProjectOverview />} />
        <Route path="/quotes" element={<QuoteList />} />
        <Route path="/quotes/builder" element={<QuoteBuilder />} />
        <Route path="/quotes/price-book" element={<QuotePriceBook />} />
        {/* Agent 接入已并入 AI 中台「设置」Tab，旧链接保留重定向 */}
        <Route path="/quotes/agent" element={<Navigate to="/ai-middle?tab=settings" replace />} />
        <Route path="/quotes/:quoteId/confirmation" element={<QuoteConfirmation />} />
        <Route path="/contracts" element={<ContractList />} />
        <Route path="/contracts/:contractId" element={<QuoteContract />} />
        <Route path="/quotes/:quoteId" element={<QuoteDetail />} />
        <Route path="/customers" element={<CustomerList />} />
        <Route path="/customers/:customerId" element={<CustomerDetail />} /> {/* customerId is now customer name */}
        {/* 拜访作战台功能已移除 */}
        <Route path="/talk-tracks" element={<TalkTracks />} />
        <Route path="/faq" element={<FaqCenter />} />
        <Route path="/scenarios" element={<Scenarios />} />
        <Route path="/opportunities" element={<Navigate to="/scenarios" replace />} />
        <Route path="/search" element={<GlobalSearch />} />
        <Route path="/process-recording" element={<ProcessRecording />} />
        <Route path="/staff" element={<AdminRoute><StaffList /></AdminRoute>} />
        <Route path="/staff/:staffId" element={<AdminRoute><StaffDetail /></AdminRoute>} />
        {/* 旧 API 设置页已并入 AI 中台「设置」Tab，保留旧链接重定向 */}
        <Route path="/settings" element={<Navigate to="/ai-middle?tab=settings" replace />} />
        <Route path="/user-admin" element={<UserAdmin />} />
        <Route path="/ai-middle" element={<AiMiddle />} />
        <Route path="/icons" element={<IconLibrary />} />
        <Route path="/ai-audit" element={<Navigate to="/ai-middle?tab=audit" replace />} />
      </Route>

      {/* 未知路由兜底：避免 HashRouter 下白屏 */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default App;
