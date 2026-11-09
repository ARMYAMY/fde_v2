import { Routes, Route, Navigate } from 'react-router';
import AppShell from '@/components/layout/AppShell';
import LandingPage from '@/pages/LandingPage';
import AccountCenter from '@/pages/AccountCenter';
import Login from '@/pages/Login';
import Dashboard from '@/pages/Dashboard';
import CustomerList from '@/pages/CustomerList';
import CustomerDetail from '@/pages/CustomerDetail';
import WeeklyReport from '@/pages/WeeklyReport';
// import VisitPlaybook from '@/pages/VisitPlaybook';  // 已移除拜访作战台功能
import TalkTracks from '@/pages/TalkTracks';
import FaqCenter from '@/pages/FaqCenter';
import Scenarios from '@/pages/Scenarios';
import UserAdmin from '@/pages/UserAdmin';
import GlobalSearch from '@/pages/GlobalSearch';
import ProcessRecording from '@/pages/ProcessRecording';
import StaffList from '@/pages/StaffList';
import StaffDetail from '@/pages/StaffDetail';
import ApiSettings from '@/pages/ApiSettings';
import MyTasks from '@/pages/MyTasks';
import ProjectList from '@/pages/ProjectList';
import ProjectOverview from '@/pages/ProjectOverview';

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
