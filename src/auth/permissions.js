export const ROLE_LABELS = {
  admin: 'Admin',
  operator: 'Operator',
};

export const ROLE_PERMISSIONS = {};

export const NAVIGATION_GROUPS = [
  {
    label: 'Main',
    items: [
      { label: 'Dashboard', path: '/dashboard', icon: 'LayoutDashboard', feature: 'dashboard.view' },
      { label: 'Inventory', path: '/inventory', icon: 'Package', feature: 'inventory.view' },
    ],
  },
  {
    label: 'Operations',
    items: [
      { label: 'Suppliers', path: '/suppliers', icon: 'Truck', feature: 'suppliers.view' },
      { label: 'Customers', path: '/customers', icon: 'Users', feature: 'customers.view' },
      { label: 'Leads', path: '/leads', icon: 'UserPlus', feature: 'leads.view' },
      { label: 'Sales', path: '/sales', icon: 'TrendingUp', feature: 'sales.view' },
    ],
  },
  {
    label: 'Analytics',
    items: [
      { label: 'Reports', path: '/reports', icon: 'FileText', feature: 'reports.view' },
      { label: 'Data Insights', path: '/data-insights', icon: 'PieChart', feature: 'data_insights.view' },
    ],
  },
  {
    label: 'Disposal AI',
    items: [
      { label: 'Classification', path: '/agent/classification', icon: 'Brain', feature: 'classification_agent.view' },
      { label: 'Strategy', path: '/agent/strategy', icon: 'Target', feature: 'strategy_agent.view' },
      { label: 'Execution', path: '/agent/execution', icon: 'Zap', feature: 'execution_agent.view' },
      { label: 'Pricing Recommendations', path: '/agent/pricing', icon: 'TrendingUp', feature: 'pricing_agent.view' },
      { label: 'Marketplace Recommendations', path: '/agent/marketplace', icon: 'Globe', feature: 'marketplace_agent.view' },
      { label: 'AI Assistant', path: '/ai-assistant', icon: 'Bot', feature: 'ai_assistant.view' },
    ],
  },
  {
    label: 'Administration',
    items: [
      { label: 'Admin Dashboard', path: '/admin', icon: 'ShieldCheck', feature: 'admin_dashboard.view' },
      { label: 'User Management', path: '/user-management', icon: 'Users', feature: 'user_management.view' },
    ],
  },
];

export const ROLE_DASHBOARD_COPY = {
  default: {
    title: 'Operator Dashboard',
    subtitle: 'Use the modules assigned to your account by Admin.',
  },
};

export function getRolePermissions(role) {
  return ROLE_PERMISSIONS[role] || [];
}

export function hasFeatureAccess(user, feature) {
  if (!user || !feature) return false;
  if ((user.role || '').toLowerCase() === 'admin') return true;
  if (feature === 'leads.view') return true;
  const permissions = user.permissions || [];
  if (permissions.includes(feature)) return true;

  if (feature.startsWith('leads.')) {
    return permissions.includes(feature.replace('leads.', 'purchases.'));
  }

  if (feature.startsWith('purchases.')) {
    return permissions.includes(feature.replace('purchases.', 'leads.'));
  }

  return permissions.includes(feature);
}
