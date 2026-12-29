import { DatePipe } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import {
  Case,
  CaseAction,
  CaseChange,
  caseId,
  kindName,
  privateRequest,
} from '../../../shared/case';
import { Thread } from '../../../shared/thread';
import { Session } from '../core/session';
import { QueueHealth } from './queue-health';

interface StaffCase extends Case {
  held: boolean;
  assignee: string | null;
  contact: string | null;
  representative: boolean;
  priority: string;
  hasCopies?: boolean;
}

// What the product showed when it was reported. All of it is text from people and pictures.
interface Copy {
  at: string;
  copy: Partial<
    Record<'url' | 'text' | 'context' | 'path' | 'browser' | 'window' | 'language' | 'log', string>
  > & { images?: { type: string; data: string }[] | null; screenshot?: string | null };
}

const actions: CaseAction[] = [
  {
    id: 'link-item',
    name: $localize`Verify and link item`,
    hint: $localize`Check the product item against the original complaint. Explain your match. Linking alone leaves visibility unchanged.`,
  },
  {
    id: 'lift-restriction',
    name: $localize`Approve restoration`,
    hint: $localize`Review the proposal and confirm no blocking notice or order. Explain the remedy to the owner. Other restrictions remain in force.`,
  },
  {
    id: 'assign',
    name: $localize`Assign to me`,
    hint: $localize`Explain why you are taking responsibility for this case.`,
  },
  {
    id: 'note',
    name: $localize`Add private note`,
    hint: $localize`For the review team only. Keep sensitive evidence out of notes.`,
  },
  {
    id: 'reply',
    name: $localize`Send reply`,
    hint: $localize`The applicant will see this message. Exclude private details about other people.`,
  },
  {
    id: 'verify-erasure',
    name: $localize`Verify account deletion request`,
    hint: $localize`For signed-in applicants requesting deletion of their own account. Require proof from Accounts and all configured processors. This does not delete an account.`,
  },
  {
    id: 'verify',
    name: $localize`Record verification`,
    hint: $localize`Explain which checks you completed. Do not include identity documents or credentials.`,
  },
  {
    id: 'escalate',
    name: $localize`Escalate`,
    hint: $localize`Describe the urgency and who needs to review this case.`,
  },
  {
    id: 'hold',
    name: $localize`Place hold`,
    hint: $localize`Record the authority, scope and next review date for preservation.`,
  },
  {
    id: 'release',
    name: $localize`Release hold`,
    hint: $localize`Confirm the authority to end preservation and explain your decision.`,
  },
  {
    id: 'restrict',
    name: $localize`Restrict access`,
    hint: $localize`Explain why this item requires a restriction and cite the applicable rule.`,
  },
  {
    id: 'restore',
    name: $localize`Restore access`,
    hint: $localize`Explain the outcome to the applicant. Omit private details. Check for other applicable restrictions first.`,
  },
  {
    id: 'resolve',
    name: $localize`Resolve case`,
    hint: $localize`Describe the resolution for the applicant. Omit private notes and protected evidence.`,
  },
  {
    id: 'dismiss',
    name: $localize`Dismiss case`,
    hint: $localize`Give the applicant a reason for dismissal and explain any available remedies.`,
  },
  {
    id: 'uphold',
    name: $localize`Uphold decision`,
    hint: $localize`Explain the independent review and why the original decision stands.`,
  },
  {
    id: 'overturn',
    name: $localize`Overturn decision`,
    hint: $localize`Explain the independent review, revised decision and remedy.`,
  },
];

@Component({
  selector: 'app-desk',
  imports: [FormsModule, DatePipe, Thread, QueueHealth],
  templateUrl: './desk.html',
  host: { class: 'mx-auto block w-full max-w-7xl px-4 py-7 sm:px-6 lg:px-8' },
})
export class Desk {
  private readonly http = inject(HttpClient);
  protected readonly session = inject(Session);
  protected readonly kindName = kindName;
  protected readonly actions = computed<CaseAction[]>(() => {
    const steps = this.active()?.actions ?? [];
    return [
      ...actions,
      ...steps.flatMap((id): CaseAction[] => {
        if (id.startsWith('deadline/') && steps.find((s) => s.startsWith('deadline/')) === id)
          return [
            {
              id,
              name: $localize`Record deadline`,
              hint: $localize`Record the authority and expected action. For restoration enter the earliest approved time for independent review. No automatic restoration occurs.`,
            },
          ];
        if (id.startsWith('complete/')) {
          const duty = id.slice(9);
          return [
            {
              id,
              name: $localize`Close ${duty} task`,
              hint: $localize`Record the outcome and evidence reference. Closing a task leaves any restriction in place.`,
            },
          ];
        }
        if (id.startsWith('check/')) {
          const processor = id.slice(6);
          return [
            {
              id,
              name: $localize`Check ${processor} receipt`,
              hint: $localize`Read the status from the registered service. Pending and failed steps stay open. Record why you are checking, without personal data.`,
            },
          ];
        }
        const match = /^(confirm|failed)\/([a-z][a-z0-9-]{0,62})$/.exec(id);
        if (!match) return [];
        const name = match[2];
        return [
          match[1] === 'confirm'
            ? {
                id,
                name: $localize`Confirm ${name}`,
                hint: $localize`Record the receipt and outcome, or explain why this processor is outside scope. Preserve any hold. Do not include customer data.`,
              }
            : {
                id,
                name: $localize`Report failure at ${name}`,
                hint: $localize`Record the failure and next step. This alerts the duty reviewer and keeps the request open.`,
              },
        ];
      }),
    ];
  });
  protected readonly copies = signal<Copy[] | null>(null);
  protected readonly copyIssue = signal('');
  protected readonly canReadCaseHealth = signal(false);
  protected readonly items = signal<StaffCase[]>([]);
  protected readonly active = signal<StaffCase | null>(null);
  protected readonly saving = signal(false);
  protected readonly loading = signal(false);
  protected readonly issue = signal('');
  protected readonly status = signal('');
  protected readonly instance = signal('');
  protected readonly next = signal<string | null>(null);
  protected readonly statuses = ['new', 'review', 'escalated', 'closed', 'appealed'];
  protected readonly held = computed(() => this.items().filter((item) => item.held).length);
  protected readonly overdue = computed(
    () => this.items().filter((item) => this.pastDue(item)).length
  );
  private epoch = 0;
  private filter: Record<string, string> = {};

  constructor() {
    void this.load();
  }

  protected pastDue(item: StaffCase) {
    return !!item.dueAt && Date.parse(item.dueAt) < Date.now();
  }

  private async request<T>(suffix: string, params: Record<string, string> = {}, body?: CaseChange) {
    try {
      return await firstValueFrom(
        this.http.request<T>(body ? 'POST' : 'GET', '/api/cases' + suffix, {
          ...privateRequest,
          params,
          body,
          headers: { Authorization: 'Bearer ' + this.session.access() },
        })
      );
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 401) this.session.expire();
      throw error;
    }
  }

  protected async load(append = false) {
    if (this.saving()) return;
    const epoch = ++this.epoch;
    this.canReadCaseHealth.set(false);
    this.issue.set('');
    this.loading.set(true);
    this.active.set(null);
    this.copies.set(null);
    if (!append) {
      this.items.set([]);
      this.next.set(null);
      this.filter = {};
      if (this.status()) this.filter['status'] = this.status();
      if (this.instance().trim()) this.filter['instance'] = this.instance().trim();
    }
    const cursor = this.next();
    const params = cursor ? { ...this.filter, cursor } : this.filter;
    try {
      const page = await this.request<{
        items: StaffCase[];
        nextCursor?: string;
        canReadCaseHealth?: boolean;
      }>('', params);
      if (epoch !== this.epoch) return;
      if (!page.items.every((item) => caseId(item.id))) throw new Error();
      this.canReadCaseHealth.set(page.canReadCaseHealth === true);
      this.items.update((rows) => [
        ...rows,
        ...page.items.filter((item) => !rows.some((r) => r.id === item.id)),
      ]);
      this.next.set(page.nextCursor && page.nextCursor !== cursor ? page.nextCursor : null);
    } catch (error) {
      if (epoch === this.epoch)
        this.issue.set(
          error instanceof HttpErrorResponse && error.status === 403
            ? $localize`You don’t have permission to view cases.`
            : $localize`Could not load cases. Check the filters and try again.`
        );
    } finally {
      if (epoch === this.epoch) this.loading.set(false);
    }
  }

  protected async open(id: string) {
    if (this.saving() || !caseId(id)) return;
    const epoch = ++this.epoch;
    this.canReadCaseHealth.set(false);
    this.issue.set('');
    this.active.set(null);
    this.copies.set(null);
    this.copyIssue.set('');
    this.loading.set(true);
    try {
      const item = await this.request<StaffCase>('/' + id);
      if (epoch !== this.epoch) return;
      if (item.id !== id) throw new Error();
      this.update(item);
    } catch {
      if (epoch === this.epoch)
        this.issue.set($localize`This case is unavailable. Refresh the queue to check access.`);
    } finally {
      if (epoch === this.epoch) this.loading.set(false);
    }
  }

  // Only when asked for: a report can be private or hard to look at, and each look is recorded.
  protected async showCopies(id: string) {
    if (this.loading()) return;
    const epoch = this.epoch;
    this.copyIssue.set('');
    this.loading.set(true);
    try {
      const copies = await this.request<Copy[]>('/' + id + '/copies');
      if (epoch === this.epoch) this.copies.set(copies);
    } catch {
      if (epoch === this.epoch)
        this.copyIssue.set($localize`Could not load what was reported. Try again.`);
    } finally {
      if (epoch === this.epoch) this.loading.set(false);
    }
  }

  protected pictures({ copy }: Copy) {
    return [
      ...(copy.images ?? []).map((image) => `data:${image.type};base64,${image.data}`),
      ...(copy.screenshot ? ['data:image/jpeg;base64,' + copy.screenshot] : []),
    ];
  }

  protected readonly send = (id: string, body: CaseChange) => {
    if (!caseId(id) || id !== this.active()?.id || !this.active()?.actions.includes(body.action))
      throw new Error();
    return this.request<StaffCase>('/' + id + '/actions', {}, body);
  };

  protected update(record: Case) {
    const item = record as StaffCase;
    this.active.set(item);
    this.items.update((rows) => rows.map((row) => (row.id === item.id ? item : row)));
  }
}
