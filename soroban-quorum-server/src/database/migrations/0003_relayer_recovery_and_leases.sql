-- PR-R4A: Persist immutable assembled authorization XDRs directly on transaction_attempts
-- so relayer crash/timeout recovery does not depend on optional signing_sessions state.
-- (PR-R4B lease columns are intentionally deferred to PR-R4B's own migration.)
ALTER TABLE transaction_attempts
  ADD COLUMN IF NOT EXISTS assembled_auth_xdrs JSONB;
