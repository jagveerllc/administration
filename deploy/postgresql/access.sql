-- Run as schema owner on a dedicated, already migrated installation. Never pass credentials as variables.
-- psql -X -v operator_role=ops_console -v support_role=ops_public -f deploy/postgresql/access.sql
-- Omit support_role for installations without the public server.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path TO pg_catalog, public;
SELECT set_config('administration.operator', :'operator_role', true);
\if :{?support_role}
SELECT set_config('administration.support', :'support_role', true);
\endif

DO $$
DECLARE
    private_name text := current_setting('administration.operator');
    public_name text := nullif(current_setting('administration.support', true), '');
    principal text;
BEGIN
    IF private_name = public_name THEN RAISE EXCEPTION 'Separate database roles required'; END IF;
    -- PUBLIC privileges apply even to unrelated logins. REVOKE from named roles cannot undo
    -- them. Check grant entries directly, including privileges without a column equivalent
    -- (DELETE, TRUNCATE, TRIGGER, MAINTAIN) and defaults that future migrations would copy.
    IF EXISTS (
        SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
        WHERE c.relnamespace = 'public'::regnamespace AND acl.grantee = 0
        UNION ALL
        SELECT 1 FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
        CROSS JOIN LATERAL aclexplode(a.attacl) acl
        WHERE c.relnamespace = 'public'::regnamespace AND acl.grantee = 0
        UNION ALL
        SELECT 1 FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
        WHERE d.defaclobjtype = 'r' AND d.defaclnamespace IN (0, 'public'::regnamespace) AND acl.grantee = 0
    ) THEN RAISE EXCEPTION 'Remove PUBLIC grants on installation tables, columns and table defaults'; END IF;
    FOREACH principal IN ARRAY array_remove(ARRAY[private_name, public_name], NULL) LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_roles r WHERE r.rolname = principal AND r.rolcanlogin
                AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
                AND NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid)
                AND NOT has_schema_privilege(r.oid, 'public', 'CREATE')
                AND has_database_privilege(r.oid, current_database(), 'CONNECT')
                AND NOT has_database_privilege(r.oid, current_database(), 'CREATE')
                AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relowner = r.oid)
        ) THEN RAISE EXCEPTION 'Expected an unprivileged runtime login with CONNECT and without inherited roles or ownership'; END IF;
    END LOOP;
END
$$;

-- Reset only these dedicated application roles. Do not grant schema changes or EF history access.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM :"operator_role";
GRANT USAGE ON SCHEMA public TO :"operator_role";
GRANT SELECT, INSERT ON "Reads", "Commands", "Decisions", "Duplicates" TO :"operator_role";
GRANT UPDATE ("CompletedAt", "Rejected", "AppliedRevision") ON "Commands" TO :"operator_role";
GRANT SELECT, INSERT, UPDATE ON "Cases", "Clocks", "Heads", "Notices" TO :"operator_role";
GRANT SELECT, INSERT, UPDATE ("Message", "Subject") ON "Entries" TO :"operator_role";
-- What was reported is deleted when a case's retention ends.
GRANT SELECT, INSERT, DELETE ON "Copies" TO :"operator_role";

\if :{?support_role}
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM :"support_role";
GRANT USAGE ON SCHEMA public TO :"support_role";
GRANT SELECT, INSERT ON "Cases", "Clocks", "Entries" TO :"support_role";
GRANT SELECT ON "Duplicates" TO :"support_role";
GRANT INSERT ON "Notices" TO :"support_role";
GRANT UPDATE ("Revision", "Contact", "Status", "ClosedAt", "DueAt", "Appealed", "Assignee") ON "Cases" TO :"support_role";
GRANT UPDATE ("ClosedAt") ON "Clocks" TO :"support_role";
DO $$
DECLARE principal text := current_setting('administration.support');
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
          AND c.relname IN ('Copies', 'Decisions', 'Heads', 'Commands', 'Reads', '__EFMigrationsHistory')
          AND has_any_column_privilege(principal, c.oid, 'SELECT,INSERT,UPDATE')
    ) OR has_column_privilege(principal, 'public."Cases"', 'Restriction', 'UPDATE')
      OR has_column_privilege(principal, 'public."Cases"', 'Held', 'UPDATE')
    THEN RAISE EXCEPTION 'Unexpected public server privileges'; END IF;
END
$$;
\endif
COMMIT;
