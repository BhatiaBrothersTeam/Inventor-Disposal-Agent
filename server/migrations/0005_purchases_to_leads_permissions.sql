-- The frontend/backend no longer alias 'leads.*' <-> 'purchases.*' permissions (Leads is a
-- normal permission-gated module now, matching a module rename this app went through before
-- its tracked git history begins — a `/purchases -> /leads` redirect still exists in
-- src/App.jsx as evidence). Any user_permissions row still stored under the legacy
-- 'purchases' module name would otherwise silently lose Leads access. Idempotent: safe to
-- run more than once, and a no-op once no 'purchases' rows remain.

-- If a user already has both a 'purchases' row and a 'leads' row, drop the redundant legacy
-- one first so the rename below doesn't violate the UNIQUE(user_id, module_name) constraint.
DELETE FROM user_permissions up
WHERE up.module_name = 'purchases'
  AND EXISTS (
      SELECT 1 FROM user_permissions up2
      WHERE up2.user_id = up.user_id AND up2.module_name = 'leads'
  );

UPDATE user_permissions
SET module_name = 'leads'
WHERE module_name = 'purchases';
