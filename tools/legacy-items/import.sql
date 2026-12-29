-- psql receives only data in COPY. No applicant text is embedded in SQL commands.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL row_security = off;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
LOCK TABLE public."Cases", public."Entries", public."Clocks", public."Decisions", public."Heads",
           public."Notices", public."Duplicates" IN EXCLUSIVE MODE;
CREATE TEMP TABLE wire(document text) ON COMMIT DROP;
COPY pg_temp.wire FROM STDIN;
@DATA@
\.
DO $import$
DECLARE
  payload jsonb := (SELECT convert_from(decode(document,'base64'),'UTF8')::jsonb FROM pg_temp.wire);
  queue text := payload->>'instance';
  replay boolean;
BEGIN
  IF current_database() IS DISTINCT FROM payload->>'database'
      OR (SELECT max("MigrationId") FROM public."__EFMigrationsHistory") IS DISTINCT FROM '@TARGET@' THEN
    RAISE EXCEPTION 'Unexpected target';
  END IF;
  -- Generate identical records for a fresh insert and an exact offline replay.
  @STAGE@
  replay := EXISTS(SELECT FROM public."Heads" WHERE "Instance"=queue);
  IF NOT replay THEN
    IF EXISTS(SELECT FROM public."Cases" WHERE "Instance"=queue)
       OR EXISTS(SELECT FROM public."Decisions" WHERE "Instance"=queue) THEN
      RAISE EXCEPTION 'Target contains records';
    END IF;
    @INSERT@
  END IF;
  IF EXISTS(SELECT FROM public."Notices" WHERE "Instance"=queue)
     OR EXISTS(SELECT FROM public."Duplicates" d JOIN pg_temp."Cases" c ON d."CaseId"=c."Id") THEN
    RAISE EXCEPTION 'Target has been activated';
  END IF;
  -- Check both directions, including a different reason, version, link, epoch or acknowledgement.
  @COMPARE@
END
$import$;
SELECT 'matched';
@FINISH@;
