import { lazy, type ComponentType } from 'react';
import { Routes, Route, Navigate } from 'react-router';

const AppShell = lazyPage(() => import('@/components/layout/AppShell'));
const LandingPage = lazyPage(() => import('@/pages/LandingPage'));
const AccountCenter = lazyPage(() => import('@/pages/AccountCenter'));
const Login = lazyPage(() => import('@/pages/Login'));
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
const ApiSettings = lazyPage(() => import('@/pages/ApiSettings'));
const MyTasks = lazyPage(() => import('@/pages/MyTasks'));
const ProjectList = lazyPage(() => import('@/pages/ProjectList'));
const ProjectOverview = lazyPage(() => import('@/pages/ProjectOverview'));

// A tab can outlive the release that supplied its chunk URLs. Only reload when
// the server actually has a different entry, and preserve the requested hash.
function lazyPage<T extends ComponentType>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      return await load();
    } catch (error) {
      const selector = 'script[type="module"][src]';
      const current = document.querySelector(selector)?.getAttribute('src');
      const response = await fetch(location.pathname + location.search, { cache: 'no-store' });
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

function App() {
  return (
    <Routes>
      {/* Public pages */}
      <Route path="/" element={<LandingPage />} />
      <Route path="/login" element={<Login />} />
      <Route path="/account" element={<AccountCenter />} />

      {/* App pages - with AppShell layout */}
      <Route element={<AppShell />}>
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/weekly-report" element={<WeeklyReport />} />
        <Route path="/my-tasks" element={<MyTasks />} />
        <Route path="/projects" element={<ProjectList />} />
        <Route path="/projects/:projectId" element={<ProjectOverview />} />
        <Route path="/customers" element={<CustomerList />} />
        <Route path="/customers/:customerId" element={<CustomerDetail />} /> {/* customerId is now customer name */}
        {/* 拜访作战台功能已移除 */}
        <Route path="/talk-tracks" element={<TalkTracks />} />
        <Route path="/faq" element={<FaqCenter />} />
        <Route path="/scenarios" element={<Scenarios />} />
        <Route path="/opportunities" element={<Navigate to="/scenarios" replace />} />
        <Route path="/search" element={<GlobalSearch />} />
        <Route path="/process-recording" element={<ProcessRecording />} />
        <Route path="/staff" element={<StaffList />} />
        <Route path="/staff/:staffId" element={<StaffDetail />} />
        <Route path="/settings" element={<ApiSettings />} />
        <Route path="/user-admin" element={<UserAdmin />} />
      </Route>
    </Routes>
  );
}

export default App;
