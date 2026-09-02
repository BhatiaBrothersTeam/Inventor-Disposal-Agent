-- Version-based JWT revocation: JWTs previously had no revocation path — logout was
-- client-side only, so a leaked token stayed valid until its natural expiry
-- (JWT_EXPIRE_MINUTES, default 120 minutes). Every issued token now embeds the user's
-- token_version; bumping the column (done on password reset) makes every
-- previously-issued token for that user fail validation immediately, without needing a
-- server-side denylist.

ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;
