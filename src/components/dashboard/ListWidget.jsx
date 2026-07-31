import React from 'react';

import { useNavigate } from 'react-router-dom';

const ListWidget = ({ title, items }) => {
  const navigate = useNavigate();
  const hasItems = Array.isArray(items) && items.length > 0;

  return (
    <div className="widget-box list-widget-box">
      <h3 className="widget-header">{title}</h3>
      <div className="list-container">
        {!hasItems && <p className="list-empty-state">No candidate items available for this view.</p>}
        {hasItems && items.map((item, index) => (
          <div
            className="list-item"
            key={index}
            onClick={() => item.path && navigate(item.path)}
            role="button"
            tabIndex={0}
            onKeyDown={(event) => {
              if ((event.key === 'Enter' || event.key === ' ') && item.path) {
                event.preventDefault();
                navigate(item.path);
              }
            }}
          >
            <div className="list-item-left">
              <div className="list-avatar">
                {item.avatar || item.name.charAt(0)}
              </div>
              <div className="list-info">
                <span className="list-name">{item.name}</span>
                <span className="list-desc">{item.desc}</span>
              </div>
            </div>
            <div className="list-value">{item.value}</div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default ListWidget;
