-- MUSE MBT CRM — Migration 001 (DOWN): rollback Phase 1 Foundation

DROP TABLE IF EXISTS job_runs CASCADE;
DROP TABLE IF EXISTS request_keys CASCADE;
DROP TRIGGER IF EXISTS trg_audit_log_immutable ON audit_log;
DROP FUNCTION IF EXISTS prevent_audit_log_mutation();
DROP TABLE IF EXISTS audit_log CASCADE;
DROP TABLE IF EXISTS settings CASCADE;
DROP TABLE IF EXISTS sessions CASCADE;
DROP TABLE IF EXISTS staff_preferences CASCADE;
DROP TABLE IF EXISTS access_grant_clients CASCADE;
DROP TABLE IF EXISTS access_grants CASCADE;
DROP TABLE IF EXISTS role_permissions CASCADE;
DROP TABLE IF EXISTS staff CASCADE;
