/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { fetchDivisions, getActiveDivision, setActiveDivision } from '../services/api';
import { useAuth } from './AuthContext';

const DivisionContext = createContext(null);

export const ALL_DIVISIONS = 'All Divisions';

export const DivisionProvider = ({ children }) => {
  const { isAuthenticated, user } = useAuth();
  const [divisions, setDivisions] = useState([]);
  const [restricted, setRestricted] = useState(false);
  const [division, setDivision] = useState(getActiveDivision());
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!isAuthenticated) {
      setDivisions([]);
      setRestricted(false);
      return undefined;
    }
    let active = true;
    setLoading(true);
    fetchDivisions()
      .then((data) => {
        if (!active) return;
        const list = Array.isArray(data?.divisions) ? data.divisions : [];
        setDivisions(list);
        setRestricted(Boolean(data?.restricted));
        setDivision((current) => {
          if (current && list.includes(current)) return current;
          const next = list.length === 1 ? list[0] : '';
          setActiveDivision(next);
          return next;
        });
      })
      .catch(() => {
        if (active) setDivisions([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isAuthenticated, user?.id]);

  const selectDivision = useCallback((next) => {
    const value = next || '';
    setActiveDivision(value);
    setDivision(value);
  }, []);

  const value = useMemo(() => ({
    divisions,
    division,
    activeDivisionLabel: division || ALL_DIVISIONS,
    restricted,
    loading,
    selectDivision,
  }), [divisions, division, restricted, loading, selectDivision]);

  return <DivisionContext.Provider value={value}>{children}</DivisionContext.Provider>;
};

export const useDivision = () => {
  const context = useContext(DivisionContext);
  if (!context) {
    throw new Error('useDivision must be used inside DivisionProvider');
  }
  return context;
};
