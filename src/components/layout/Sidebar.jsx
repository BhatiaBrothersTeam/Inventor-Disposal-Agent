import React from 'react';
import { NavLink } from 'react-router-dom';
import { 
  Briefcase, 
  LayoutDashboard, 
  Package, 
  Truck, 
  Users, 
  UserPlus,
  TrendingUp, 
  FileText, 
  PieChart,
  Bot,
  Brain,
  Target,
  Zap,
  Globe,
  ShieldCheck
} from 'lucide-react';
import { NAVIGATION_GROUPS } from '../../auth/permissions';
import { useAuth } from '../../context/AuthContext';

const Sidebar = ({ isOpen, onNavigate }) => {
  const { hasFeature, isAuthenticated, user } = useAuth();

  if (!isAuthenticated || !user) {
    return null;
  }

  const iconMap = {
    LayoutDashboard,
    Package,
    Truck,
    Users,
    UserPlus,
    TrendingUp,
    FileText,
    PieChart,
    Brain,
    Target,
    Zap,
    Globe,
    Bot,
    ShieldCheck,
  };

  const menuGroups = NAVIGATION_GROUPS
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => hasFeature(item.feature)),
    }))
    .filter((group) => group.items.length > 0);

  return (
    <aside className={`sidebar ${isOpen ? 'open' : 'collapsed'}`}>
      <div className="sidebar-brand">
        <Briefcase className="sidebar-brand-icon" size={24} />
        <span>IntelliStock</span>
      </div>
      <div className="sidebar-menu">
        {menuGroups.map((group) => (
          <React.Fragment key={group.label}>
            <div className="menu-label">{group.label}</div>
            {group.items.map((item) => {
              const Icon = iconMap[item.icon];
              return (
                <NavLink
                  key={item.label}
                  to={item.path}
                  className={({ isActive }) => `menu-item ${isActive ? 'active' : ''}`}
                  onClick={onNavigate}
                  title={!isOpen ? item.label : undefined}
                >
                  <Icon size={20} />
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </React.Fragment>
        ))}
      </div>
    </aside>
  );
};

export default Sidebar;
