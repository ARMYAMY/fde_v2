import { lazyPage } from '@/lib/lazyPage';
import { Routes, Route, Navigate } from 'react-router';
import { AdminRoute } from '@/components/auth/AdminRoute';
import { LegacyWorkspaceRedirect } from '@/components/layout/LegacyWorkspaceRedirect';

const AppShell = lazyPage(() => import('@/components/layout/AppShell'));
const LandingPage = lazyPage(() => import('@/pages/LandingPage'));
const AccessCenter = lazyPage(() => import('@/pages/AccessCenter'));
const AccountCenter = lazyPage(() => import('@/pages/AccountCenter'));
const Login = lazyPage(() => import('@/pages/Login'));
const GithubCallback = lazyPage(() => import('@/pages/GithubCallback'));
const Dashboard = lazyPage(() => import('@/pages/Dashboard'));
const KnowledgeLibrary = lazyPage(() => import('@/pages/KnowledgeLibrary'));
const SystemSettings = lazyPage(() => import('@/pages/SystemSettings'));
const CustomerList = lazyPage(() => import('@/pages/CustomerList'));
const CustomerDetail = lazyPage(() => import('@/pages/CustomerDetail'));
const ProcessRecording = lazyPage(() => import('@/pages/ProcessRecording'));
const StaffList = lazyPage(() => import('@/pages/StaffList'));
const StaffDetail = lazyPage(() => import('@/pages/StaffDetail'));
const ProjectList = lazyPage(() => import('@/pages/ProjectList'));
const ProjectOverview = lazyPage(() => import('@/pages/ProjectOverview'));
const QuoteList = lazyPage(() => import('@/pages/QuoteList'));
const QuoteDetail = lazyPage(() => import('@/pages/QuoteDetail'));
const QuoteConfirmation = lazyPage(() => import('@/pages/QuoteConfirmation'));
const QuoteContract = lazyPage(() => import('@/pages/QuoteContract'));
const ContractList = lazyPage(() => import('@/pages/ContractList'));
const QuoteBuilder = lazyPage(() => import('@/pages/QuoteBuilder'));
const QuotePriceBook = lazyPage(() => import('@/pages/QuotePriceBook'));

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
        <Route path="/access" element={<AccessCenter />} />
        <Route path="/dashboard/*" element={<Dashboard />} />
        <Route path="/library/*" element={<KnowledgeLibrary />} />
        <Route path="/system-settings/*" element={<SystemSettings />} />
        <Route path="/weekly-report" element={<LegacyWorkspaceRedirect />} />
        <Route path="/my-tasks" element={<LegacyWorkspaceRedirect />} />
        <Route path="/projects" element={<ProjectList />} />
        <Route path="/projects/:projectId/*" element={<ProjectOverview />} />
        <Route path="/quotes" element={<QuoteList />} />
        <Route path="/quotes/builder" element={<QuoteBuilder />} />
        <Route path="/quotes/price-book" element={<QuotePriceBook />} />
        {/* Agent 接入已并入 AI 中台「设置」Tab，旧链接保留重定向 */}
        <Route path="/quotes/agent" element={<LegacyWorkspaceRedirect />} />
        <Route path="/quotes/:quoteId/confirmation" element={<QuoteConfirmation />} />
        <Route path="/contracts" element={<ContractList />} />
        <Route path="/contracts/:contractId" element={<QuoteContract />} />
        <Route path="/quotes/:quoteId" element={<QuoteDetail />} />
        <Route path="/customers" element={<CustomerList />} />
        <Route path="/customers/:customerId" element={<CustomerDetail />} /> {/* customerId is now customer name */}
        {/* 拜访作战台功能已移除 */}
        <Route path="/talk-tracks" element={<LegacyWorkspaceRedirect />} />
        <Route path="/faq" element={<LegacyWorkspaceRedirect />} />
        <Route path="/scenarios" element={<LegacyWorkspaceRedirect />} />
        <Route path="/opportunities" element={<LegacyWorkspaceRedirect />} />
        <Route path="/search" element={<LegacyWorkspaceRedirect />} />
        <Route path="/process-recording" element={<ProcessRecording />} />
        <Route path="/staff" element={<AdminRoute><StaffList /></AdminRoute>} />
        <Route path="/staff/:staffId" element={<AdminRoute><StaffDetail /></AdminRoute>} />
        {/* 旧 API 设置页已并入 AI 中台「设置」Tab，保留旧链接重定向 */}
        <Route path="/settings" element={<LegacyWorkspaceRedirect />} />
        <Route path="/user-admin" element={<LegacyWorkspaceRedirect />} />
        <Route path="/ai-middle" element={<LegacyWorkspaceRedirect />} />
        <Route path="/icons" element={<LegacyWorkspaceRedirect />} />
        <Route path="/ai-audit" element={<LegacyWorkspaceRedirect />} />
      </Route>

      {/* 未知路由兜底：避免 HashRouter 下白屏 */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default App;
