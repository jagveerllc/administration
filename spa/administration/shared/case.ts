export interface Service {
  id: string;
  name: string;
}

export interface Case {
  verifiableKinds?: string[] | null;
  duties?: { duty: string; dueAt: string }[] | null;
  replyAudience?: 'owner' | 'applicant' | null;
  id: string;
  instance: string;
  kind: string;
  categories: string[];
  status: string;
  reference: string;
  revision: number;
  receivedAt: string;
  dueAt: string | null;
  actions: string[];
  messages: { author: string; message: string; at: string; audience?: string; revision?: number }[];
}

export interface CaseChange {
  itemKind?: string;
  itemId?: string;
  deadline?: string;
  removalOutcome?: 'serving-checked' | 'not-applicable';
  revision: number;
  requestId: string;
  action: string;
  message: string;
}

export interface CaseAction {
  id: string;
  name: string;
  /** What is written, above its field. The name when left out. */
  label?: string;
  hint: string;
  /** Takes something away: its button is red. */
  danger?: boolean;
}

interface Kind {
  id: string;
  group: string;
  /** As a choice on Support's first page. */
  name: string;
  /** As the name of a case, when the choice says what to do. */
  title?: string;
  hint: string;
  /** Its picture. */
  path: string;
}

export const kinds: Kind[] = [
  {
    id: 'report',
    group: 'safety',
    name: $localize`Report content`,
    title: $localize`Reported content`,
    hint: $localize`Harmful behavior, spam or a rule violation`,
    path: 'M5 21V4m0 1c5-6 9 5 15-1v10c-6 6-10-5-15 1',
  },
  {
    id: 'bug',
    group: 'help',
    name: $localize`Technical issue`,
    hint: $localize`Something isn’t working as expected`,
    path: 'M3 4h18v14H3zM9 21h6m-7-7 3-3-3-3m5 6h3',
  },
  {
    id: 'privacy',
    group: 'data',
    name: $localize`Privacy request`,
    hint: $localize`Access, correct or delete personal data`,
    path: 'M4 10h16v11H4zM7 10V7a5 5 0 0 1 10 0v3m-5 4v3',
  },
  {
    id: 'intimate-imagery',
    group: 'safety',
    name: $localize`Intimate images`,
    hint: $localize`Report real or altered images shared without consent`,
    path: 'M3 3l18 18M9 6q7-3 13 6l-3 4M5 8l-3 4q6 9 15 6m-7-8a3 3 0 0 0 4 4',
  },
  {
    id: 'child-safety',
    group: 'safety',
    name: $localize`Child safety`,
    hint: $localize`Report suspected abuse or exploitation`,
    path: 'M12 2l9 4v6c0 5-5 8-9 10-4-2-9-5-9-10V6zM8 12l3 3 5-6',
  },
  {
    id: 'threat',
    group: 'safety',
    name: $localize`Threat of harm`,
    hint: $localize`Report threats to a person’s safety`,
    path: 'M12 2L1 21h22zM12 9v5m0 3v.5',
  },
  {
    id: 'copyright',
    group: 'copyright',
    name: $localize`Copyright notice`,
    hint: $localize`Report unauthorized use of a protected work`,
    path: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M16 9a5 5 0 1 0 0 6',
  },
  {
    id: 'counter-notice',
    group: 'copyright',
    name: $localize`Counter-notice`,
    hint: $localize`Challenge a copyright removal`,
    path: 'M6 2h9l4 4v16H6zM14 2v6h5m-9 4h5m-5 4h4',
  },
  {
    id: 'other',
    group: 'help',
    name: $localize`Something else`,
    hint: $localize`Ask a question or request other help`,
    path: 'M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 5V5a2 2 0 0 1 1-2zM8 8h9m-9 4h6',
  },
];

/** How the topics are arranged on Support's first page. */
export const kindGroups = [
  { id: 'help', name: $localize`Help` },
  { id: 'safety', name: $localize`Safety` },
  { id: 'copyright', name: $localize`Copyright` },
  { id: 'data', name: $localize`Data` },
];

export const statuses = [
  { id: 'new', name: $localize`New`, badge: 'badge-accent' },
  { id: 'review', name: $localize`In review`, badge: 'badge-info' },
  { id: 'escalated', name: $localize`Escalated`, badge: 'badge-warning' },
  { id: 'appealed', name: $localize`Appealed`, badge: 'badge-warning' },
  { id: 'closed', name: $localize`Closed`, badge: '' },
];

export function statusOf(id: string) {
  return statuses.find((s) => s.id === id) ?? { id, name: id, badge: '' };
}

/** What a case of this kind is called, once it is there. */
export function caseName(id: string) {
  const kind = kinds.find((k) => k.id === id);
  return kind?.title ?? kind?.name ?? id;
}

export function caseId(value: string): boolean {
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}

export function serviceName(services: Service[], id: string) {
  return services.find((service) => service.id === id)?.name ?? id;
}
