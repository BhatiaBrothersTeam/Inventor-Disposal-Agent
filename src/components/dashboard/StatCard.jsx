import React from 'react';

const StatCard = ({ title, value, icon, colorClass, onClick }) => {
  const Icon = icon;
  return (
    <div className="stat-card" onClick={onClick}>
      <div className="stat-info">
        <span className="stat-title">{title}</span>
        <span className={`stat-value ${colorClass}`}>{value}</span>
      </div>
      <div className={`stat-icon ${colorClass}`}>
        {Icon ? <Icon size={24} /> : null}
      </div>
    </div>
  );
};

export default StatCard;
