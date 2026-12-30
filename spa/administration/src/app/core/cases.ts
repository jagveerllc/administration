import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  type Case,
  type CaseChange,
  type Service,
  caseId,
  serviceName,
} from '../../../shared/case';
import { Session, privateRequest } from '../../../shared/session';

export interface StaffCase extends Case {
  held: boolean;
  assignee: string | null;
  contact: string | null;
  representative: boolean;
  priority: string;
  hasCopies?: boolean;
  itemDecision?: {
    hidden: boolean;
    position: number;
    at: string;
    status: 'waiting' | 'acknowledged' | 'unknown';
  } | null;
}

/** What the product showed when it was reported. All of it is text from people and pictures. */
export interface Copy {
  at: string;
  copy: Partial<
    Record<'url' | 'text' | 'context' | 'path' | 'browser' | 'window' | 'language' | 'log', string>
  > & { images?: { type: string; data: string }[] | null; screenshot?: string | null };
}

export interface Health {
  dispatchConfigured: boolean;
  pending: number;
  oldestPending: string | null;
  unacknowledged: number;
  overdue: number;
  feeds: { instance: string; epoch: string; position: number; acknowledged: number }[];
}

interface CasePage {
  items: StaffCase[];
  nextCursor?: string | null;
  canReadCaseHealth?: boolean;
  /** The queues this reviewer works on. */
  queues?: Service[] | null;
}

export function pastDue(item: Case): boolean {
  return !!item.dueAt && Date.parse(item.dueAt) < Date.now();
}

/** The reviewer's queue. The signed-in frame provides it, so that it is gone with the session. */
@Injectable()
export class Cases {
  private readonly http = inject(HttpClient);
  private readonly session = inject(Session);

  /** What the list is narrowed to. It stays while a case is open. */
  readonly status = signal('attention');
  readonly queue = signal('');
  readonly queues = signal<Service[]>([]);
  readonly canReadHealth = signal(false);

  async list(status: string, queue = '', cursor?: string): Promise<CasePage> {
    const page = await this.request<CasePage>('', {
      ...(status && { status }),
      ...(queue && { instance: queue }),
      ...(cursor && { cursor }),
    });
    if (!page.items.every((item) => caseId(item.id))) throw new Error('Not a list of cases');
    this.canReadHealth.set(page.canReadCaseHealth === true);
    this.queues.set(page.queues ?? []);
    return { ...page, nextCursor: page.nextCursor !== cursor ? page.nextCursor : null };
  }

  async read(id: string): Promise<StaffCase> {
    if (!caseId(id)) throw new Error('Not a case');
    const item = await this.request<StaffCase>('/' + id);
    if (item.id !== id) throw new Error('Another case');
    return item;
  }

  copies(id: string): Promise<Copy[]> {
    return this.request('/' + id + '/copies');
  }

  act(id: string, change: CaseChange): Promise<StaffCase> {
    return this.request('/' + id + '/actions', {}, change);
  }

  health(): Promise<Health> {
    return this.request('/health');
  }

  serviceName(id: string): string {
    return serviceName(this.queues(), id);
  }

  /** Whether the case is this operator's. */
  mine(item: StaffCase): boolean {
    return !!item.assignee && item.assignee === this.session.user()?.sub;
  }

  private async request<T>(
    suffix: string,
    params: Record<string, string> = {},
    body?: CaseChange
  ): Promise<T> {
    try {
      return await firstValueFrom(
        this.http.request<T>(body ? 'POST' : 'GET', '/api/cases' + suffix, {
          ...privateRequest,
          params,
          body,
          headers: this.session.authorization(),
        })
      );
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 401) this.session.expire();
      throw error;
    }
  }
}
