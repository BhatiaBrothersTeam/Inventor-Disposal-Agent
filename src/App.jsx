import { Routes, Route, Navigate } from 'react-router-dom';
import Layout from './components/layout/Layout';
import HomePage from './components/pages/HomePage';
import RoleDashboard from './components/pages/RoleDashboard';
import Inventory from './components/pages/Inventory';
import { Customers, Sales, Suppliers, Leads, Reports } from './components/pages/DataPages';
import { Notifications } from './components/pages/Notifications';
import { SearchPage } from './components/pages/SearchPage';
import { Profile } from './components/pages/Profile';
import { DataInsights } from './components/pages/DataInsights';
import AddRecordPage from './components/pages/AddRecordPage';
import ClassificationPage from './components/pages/ClassificationPage';
import StrategyPage from './components/pages/StrategyPage';
import ExecutionPage from './components/pages/ExecutionPage';
import PricingRecommendationPage from './components/pages/PricingRecommendationPage';
import MarketplaceRecommendationPage from './components/pages/MarketplaceRecommendationPage';
import ChatAgent from './components/pages/ChatAgent';
import LoginPage from './components/pages/LoginPage';
import AccessDeniedPage from './components/pages/AccessDeniedPage';
import UserManagementPage from './components/pages/UserManagementPage';
import AdminDashboardPage from './components/pages/AdminDashboardPage';
import { RequireAuth, RequireFeature } from './components/auth/RouteGuards';

const withFeature = (feature, element) => (
  <RequireFeature feature={feature}>{element}</RequireFeature>
);

function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />

      <Route element={<RequireAuth />}>
        <Route element={<Layout />}>
          <Route path="/" element={<Navigate to="/home" replace />} />
          <Route path="/home" element={<HomePage />} />
          <Route path="/dashboard" element={withFeature('dashboard.view', <RoleDashboard />)} />
          <Route path="/inventory" element={withFeature('inventory.view', <Inventory />)} />
          <Route path="/suppliers" element={withFeature('suppliers.view', <Suppliers />)} />
          <Route path="/customers" element={withFeature('customers.view', <Customers />)} />
          <Route path="/leads" element={withFeature('leads.view', <Leads />)} />
          <Route path="/purchases" element={<Navigate to="/leads" replace />} />
          <Route path="/sales" element={withFeature('sales.view', <Sales />)} />
          <Route path="/reports" element={withFeature('reports.view', <Reports />)} />
          <Route path="/data-insights" element={withFeature('data_insights.view', <DataInsights />)} />
          <Route path="/agent/classification" element={withFeature('classification_agent.view', <ClassificationPage />)} />
          <Route path="/agent/strategy" element={withFeature('strategy_agent.view', <StrategyPage />)} />
          <Route path="/agent/execution" element={withFeature('execution_agent.view', <ExecutionPage />)} />
          <Route path="/agent/pricing" element={withFeature('pricing_agent.view', <PricingRecommendationPage />)} />
          <Route path="/agent/marketplace" element={withFeature('marketplace_agent.view', <MarketplaceRecommendationPage />)} />
          <Route path="/ai-assistant" element={withFeature('ai_assistant.view', <ChatAgent />)} />
          <Route path="/chat" element={<Navigate to="/ai-assistant" replace />} />
          <Route path="/settings" element={withFeature('settings.view', <Profile />)} />
          <Route path="/profile" element={withFeature('profile.view', <Profile />)} />
          <Route path="/search" element={withFeature('search.view', <SearchPage />)} />
          <Route path="/notifications" element={withFeature('notifications.view', <Notifications />)} />
          <Route path="/admin" element={withFeature('admin_dashboard.view', <AdminDashboardPage />)} />
          <Route path="/user-management" element={withFeature('user_management.view', <UserManagementPage />)} />
          <Route path="/add/:module" element={<AddRecordPage />} />
          <Route path="/access-denied" element={<AccessDeniedPage />} />
          <Route path="*" element={<Navigate to="/home" replace />} />
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}

export default App;