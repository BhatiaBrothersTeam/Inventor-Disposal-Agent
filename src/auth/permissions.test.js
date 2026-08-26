import { describe, it, expect } from 'vitest';
import { hasFeatureAccess } from './permissions';

describe('hasFeatureAccess', () => {
  it('denies access with no user', () => {
    expect(hasFeatureAccess(null, 'inventory.view')).toBe(false);
  });

  it('denies access with no feature', () => {
    expect(hasFeatureAccess({ role: 'operator', permissions: [] }, '')).toBe(false);
  });

  it('grants every feature to an admin regardless of their permission list', () => {
    const admin = { role: 'admin', permissions: [] };
    expect(hasFeatureAccess(admin, 'inventory.view')).toBe(true);
    expect(hasFeatureAccess(admin, 'user_management.delete')).toBe(true);
  });

  it('grants a feature only when it is explicitly in the permission list', () => {
    const user = { role: 'operator', permissions: ['inventory.view'] };
    expect(hasFeatureAccess(user, 'inventory.view')).toBe(true);
    expect(hasFeatureAccess(user, 'inventory.delete')).toBe(false);
  });

  it('no longer grants leads.view for free (regression test)', () => {
    // Previously every user got "leads.view" regardless of their assigned permissions.
    const user = { role: 'operator', permissions: ['inventory.view'] };
    expect(hasFeatureAccess(user, 'leads.view')).toBe(false);
  });

  it('grants leads.view once it is explicitly assigned', () => {
    const user = { role: 'operator', permissions: ['leads.view'] };
    expect(hasFeatureAccess(user, 'leads.view')).toBe(true);
  });

  it('no longer cross-maps leads.* and purchases.* permissions (regression test)', () => {
    const withPurchases = { role: 'operator', permissions: ['purchases.view'] };
    expect(hasFeatureAccess(withPurchases, 'leads.view')).toBe(false);

    const withLeads = { role: 'operator', permissions: ['leads.view'] };
    expect(hasFeatureAccess(withLeads, 'purchases.view')).toBe(false);
  });
});
