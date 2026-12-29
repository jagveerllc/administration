-- Synthetic rows for PostgreSQL integration tests. No copied account or customer data.
INSERT INTO "Accounts" ("Id","Sub","Email","EmailNormalized","EmailVerified","Name","CreatedAt","LastSeenAt")
SELECT k, 'sub-'||k, k||'@example.invalid', k||'@example.invalid', false, k, now(), now()
FROM unnest(ARRAY['author','reporter','moderator','reviewer']) k;
INSERT INTO "Workspaces" ("Id","Slug","Name","Kind","CreatedAt","UpdatedAt","Version","ClaimRevision")
VALUES ('ws_00000000000000000000000001','00000000-0000-0000-0000-000000000001','One','Personal',now(),now(),1,1),
       ('ws_00000000000000000000000002','00000000-0000-0000-0000-000000000002','Two','Team',now(),now(),1,1);
INSERT INTO "WorkspaceMembers" ("WorkspaceId","AccountId","Role","JoinedAt")
VALUES ('ws_00000000000000000000000001','author','Owner',now()),
       ('ws_00000000000000000000000002','author','Owner',now());
INSERT INTO "ReportCases" ("Id","Product","Kind","ItemId","AuthorWorkspaceId","Version","State","Hidden","OpenedAt","ClosedAt","Revision","UrgentAt")
VALUES
 ('cas_00000000000000000000000001','example','post','00000000-0000-0000-0000-000000000001','ws_00000000000000000000000001','V1','Closed',true,'2026-01-01Z','2026-01-02Z',3,null),
 ('cas_00000000000000000000000002','example','post','00000000-0000-0000-0000-000000000002','ws_00000000000000000000000002','V2','Closed',false,'2026-01-01Z','2026-01-04Z',5,null),
 ('cas_00000000000000000000000003','example','post','00000000-0000-0000-0000-000000000003','ws_00000000000000000000000002','V3','Open',true,'2026-01-01Z',null,7,'2026-01-02Z'),
 ('cas_00000000000000000000000004','example','post','00000000-0000-0000-0000-000000000004','ws_00000000000000000000000001','V4','Appealed',true,'2026-01-04Z',null,5,null),
 ('cas_00000000000000000000000005','outside','comment','five','ws_00000000000000000000000002','V5','Closed',true,'2026-01-02Z','2026-01-04Z',4,null),
 ('cas_00000000000000000000000007','example','agent','agent-name','ws_00000000000000000000000001','V7','Closed',false,'2026-01-02Z','2026-01-04Z',2,null),
 ('cas_00000000000000000000000006','accounts','profile','ws_00000000000000000000000002','ws_00000000000000000000000002','V6','Closed',true,'2026-01-02Z','2026-01-04Z',4,null);
INSERT INTO "ReportDecisions" ("Id","CaseId","Hidden","Reason","ModeratorAccountId","Version","DecidedAt")
VALUES
 (3,'cas_00000000000000000000000001',true,'Review ''safe'' text','moderator','V1','2026-01-02Z'),
 (4,'cas_00000000000000000000000002',true,'old','moderator','V1','2026-01-02Z'),
 (9,'cas_00000000000000000000000003',true,null,null,'V3','2026-01-02Z'),
 (10,'cas_00000000000000000000000004',true,'under appeal','moderator','V4','2026-01-03Z'),
 (11,'cas_00000000000000000000000005',true,'out of scope','moderator','V5','2026-01-04Z'),
 (13,'cas_00000000000000000000000007',false,'agent cleared','moderator','V7','2026-01-04Z'),
 (12,'cas_00000000000000000000000006',true,'global','moderator','V6','2026-01-04Z'),
 (9007199254740997,'cas_00000000000000000000000002',false,'restored','moderator','V2','2026-01-04Z');
INSERT INTO "Reports" ("Id","CaseId","ReporterAccountId","Product","Category","Reason","Version","CreatedAt")
VALUES ('rep_00000000000000000000000001','cas_00000000000000000000000003','reporter','example','Unsafe',E'a\n\\.\n$$\n'';' ,'V3','2026-01-01Z');
INSERT INTO "ReportAppeals" ("DecisionId","AccountId","Text","CreatedAt")
VALUES (10,'author','new evidence','2026-01-04Z');
-- The source evidence must stay outside the target's case body and ordinary logs.
UPDATE "ReportCases" SET "Text"='private sample', "Url"='https://example.invalid/private-token' WHERE "ItemId"='00000000-0000-0000-0000-000000000001';
INSERT INTO "ReportImages" ("CaseId","Type","Data")
VALUES ('cas_00000000000000000000000001','image/png',convert_to('synthetic evidence','UTF8'));
