import React, { useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import './Layout.css';
import Sidebar from './Sidebar';
import Topbar from './Topbar';

const MOBILE_BREAKPOINT = 992;

const Layout = ({ children }) => {
  const [isMobile, setIsMobile] = useState(() => window.innerWidth <= MOBILE_BREAKPOINT);
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => window.innerWidth > MOBILE_BREAKPOINT);

  useEffect(() => {
    const handleResize = () => {
      const mobileNow = window.innerWidth <= MOBILE_BREAKPOINT;
      setIsMobile((wasMobile) => {
        if (wasMobile !== mobileNow) {
          setIsSidebarOpen(!mobileNow);
        }
        return mobileNow;
      });
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const handleToggleSidebar = () => {
    setIsSidebarOpen((prev) => !prev);
  };

  const handleSidebarNavigate = () => {
    if (isMobile) {
      setIsSidebarOpen(false);
    }
  };

  return (
    <div className="layout-container">
      <Sidebar isOpen={isSidebarOpen} onNavigate={handleSidebarNavigate} />
      {isMobile && isSidebarOpen && (
        <button
          type="button"
          className="sidebar-backdrop"
          onClick={handleToggleSidebar}
          aria-label="Close sidebar"
        />
      )}
      <div className="main-wrapper">
        <Topbar isSidebarOpen={isSidebarOpen} onToggleSidebar={handleToggleSidebar} />
        <main className="page-content">
          {children || <Outlet />}
        </main>
      </div>
    </div>
  );
};

export default Layout;
