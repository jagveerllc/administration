-- Gives the console and Support their rights on the tables. DatabaseAccess.cs runs it as the owner of the schema, in one
-- transaction and after every migration, with each login's name in a setting. An empty name is a server without a login of its own.
DO $$
DECLARE
    console text := nullif(current_setting('administration.console'), '');
    support text := nullif(current_setting('administration.support'), '');
    login text;
    grants text;
BEGIN
    -- Two releases at once would change the same rows of the catalog.
    PERFORM pg_advisory_xact_lock(7002);
    IF console = support THEN RAISE EXCEPTION 'The console and Support need different database logins'; END IF;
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
    ) THEN RAISE EXCEPTION 'Remove PUBLIC grants on the tables, columns and table defaults'; END IF;

    FOREACH login IN ARRAY array_remove(ARRAY[console, support], NULL) LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_roles r WHERE r.rolname = login AND r.rolcanlogin
                AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
                AND NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid)
                AND NOT has_schema_privilege(r.oid, 'public', 'CREATE')
                AND NOT has_database_privilege(r.oid, current_database(), 'CREATE')
                AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relowner = r.oid)
        ) THEN
            RAISE EXCEPTION 'The database login % must exist, without elevated rights, memberships, CREATE or tables of its own', login;
        END IF;
        EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), login);
        IF NOT has_database_privilege(login, current_database(), 'CONNECT') THEN
            RAISE EXCEPTION 'The database login % may not CONNECT: its administrator has to grant that', login;
        END IF;
        -- Only these rights, whatever it had. Neither login changes the schema or sees EF Core's history.
        EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', login);
        EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', login);
    END LOOP;

    IF console IS NOT NULL THEN
        FOREACH grants IN ARRAY ARRAY[
            'SELECT, INSERT ON "Reads", "Commands", "Decisions", "Duplicates"',
            'UPDATE ("CompletedAt", "Rejected", "AppliedRevision") ON "Commands"',
            'SELECT, INSERT, UPDATE ON "Cases", "Clocks", "Heads", "Notices"',
            'SELECT, INSERT, UPDATE ("Message", "Subject") ON "Entries"',
            -- What was reported is deleted when a case's retention ends.
            'SELECT, INSERT, DELETE ON "Copies"'
        ] LOOP EXECUTE format('GRANT %s TO %I', grants, console); END LOOP;
    END IF;

    IF support IS NOT NULL THEN
        FOREACH grants IN ARRAY ARRAY[
            'SELECT, INSERT ON "Cases", "Clocks", "Entries"',
            'SELECT ON "Duplicates"',
            'INSERT ON "Notices"',
            'UPDATE ("Revision", "Contact", "Status", "ClosedAt", "DueAt", "Appealed", "Assignee") ON "Cases"',
            'UPDATE ("ClosedAt") ON "Clocks"'
        ] LOOP EXECUTE format('GRANT %s TO %I', grants, support); END LOOP;
        IF EXISTS (
            SELECT 1 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
              AND c.relname IN ('Copies', 'Decisions', 'Heads', 'Commands', 'Reads', '__EFMigrationsHistory')
              AND has_any_column_privilege(support, c.oid, 'SELECT,INSERT,UPDATE')
        ) OR has_column_privilege(support, 'public."Cases"', 'Restriction', 'UPDATE')
          OR has_column_privilege(support, 'public."Cases"', 'Held', 'UPDATE')
        THEN RAISE EXCEPTION 'The database login % of Support has more rights than it should', support; END IF;
    END IF;
END
$$;
