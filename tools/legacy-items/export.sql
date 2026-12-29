-- The tool validates the scope before issuing this query. No source modifications or temporary tables.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL row_security = off;
SET LOCAL statement_timeout = '120s';

WITH scope AS (
  SELECT convert_from(decode('@SCOPE@','base64'),'UTF8')::jsonb AS cfg
), release AS MATERIALIZED (
  SELECT @SOURCE_PIN@ AS pin
), selected AS MATERIALIZED (
  SELECT c."Id", c."Product", c."Kind", c."ItemId", c."Version", c."AuthorWorkspaceId",
         c."Revision", c."State", c."Hidden", c."OpenedAt", c."ClosedAt", c."UrgentAt",
         (c."Url" IS NOT NULL OR c."Text" IS NOT NULL OR c."Title" IS NOT NULL OR c."Context" IS NOT NULL) AS "HasCopy",
         (SELECT count(*) FROM public."ReportImages" i WHERE i."CaseId"=c."Id") AS "ImageCount"
    FROM public."ReportCases" c, scope
   WHERE c."Product" = cfg->>'product' AND c."Kind" <> 'agent'
), allowed AS (
  SELECT current_database() = cfg->>'sourceDatabase'
    AND (SELECT pin FROM release) IS NOT NULL
    AND NOT EXISTS (SELECT FROM selected WHERE NOT (cfg->'kinds' ? "Kind"))
    AND NOT EXISTS (
      SELECT FROM jsonb_array_elements_text(cfg->'reviewerCandidates') AS candidate(sub)
       WHERE NOT EXISTS (SELECT FROM public."Accounts" a WHERE a."Sub" = candidate.sub AND a."DeletedAt" IS NULL)
    ) AS ok FROM scope
)
SELECT CASE WHEN ok THEN jsonb_build_object(
  'source', (SELECT pin FROM release),
  'cases', coalesce((SELECT jsonb_agg(to_jsonb(c) || jsonb_build_object(
      'WorkspaceKind', w."Kind",
      'PersonalOwner', CASE WHEN w."Kind"='Personal' THEN (
        SELECT a."Sub" FROM public."WorkspaceMembers" m
        JOIN public."Accounts" a ON a."Id" = m."AccountId" AND a."DeletedAt" IS NULL
        WHERE m."WorkspaceId" = w."Id" AND m."Role" = 'Owner'
      ) END
    ) ORDER BY c."Id" COLLATE "C")
    FROM selected c LEFT JOIN public."Workspaces" w ON w."Id" = c."AuthorWorkspaceId" AND w."DeletedAt" IS NULL), '[]'),
  'reports', coalesce((SELECT jsonb_agg(jsonb_build_object(
      'Id', r."Id", 'CaseId', r."CaseId", 'Version', r."Version", 'Product', r."Product",
      'Category', r."Category", 'Reason', r."Reason", 'CreatedAt', r."CreatedAt", 'DecidedAt', r."DecidedAt"
    ) ORDER BY r."CreatedAt", r."Id")
    FROM public."Reports" r JOIN selected c ON c."Id" = r."CaseId"), '[]'),
  'decisions', coalesce((SELECT jsonb_agg(jsonb_build_object(
      'Id', d."Id"::text, 'CaseId', d."CaseId", 'Version', d."Version", 'Hidden', d."Hidden",
      'Reason', d."Reason", 'DecidedAt', d."DecidedAt", 'Temporary', d."ModeratorAccountId" IS NULL,
      'Moderator', a."Sub",
      'Appeal', CASE WHEN p."DecisionId" IS NOT NULL THEN
        jsonb_build_object('CreatedAt',p."CreatedAt",'Text',p."Text") END
    ) ORDER BY d."Id")
    FROM public."ReportDecisions" d JOIN selected c ON c."Id" = d."CaseId"
    LEFT JOIN public."Accounts" a ON a."Id"=d."ModeratorAccountId" AND a."DeletedAt" IS NULL
    LEFT JOIN public."ReportAppeals" p ON p."DecisionId"=d."Id"), '[]'),
  'conflicts', EXISTS (
    SELECT FROM selected c JOIN public."WorkspaceMembers" m ON m."WorkspaceId" = c."AuthorWorkspaceId"
      JOIN public."Accounts" a ON a."Id"=m."AccountId", scope WHERE cfg->'reviewerCandidates' ? a."Sub"
    UNION ALL
    SELECT FROM selected c JOIN public."Reports" r ON r."CaseId" = c."Id"
      JOIN public."Accounts" a ON a."Id"=r."ReporterAccountId", scope WHERE cfg->'reviewerCandidates' ? a."Sub"
  )
) END FROM allowed;
COMMIT;
