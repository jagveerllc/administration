import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { type Case, type CaseChange, caseId } from '../../shared/case';
import { Session, privateRequest } from '../../shared/session';

export interface Intake {
  instance: string;
  kind: string;
  reference: string;
  details: string;
  contact: string | null;
  representative: boolean;
  requestId: string;
  accessKey: string;
  categories: string[];
}

export interface Opened {
  record: Case;
  /** What opens it without an account. Empty for somebody who is signed in. */
  key: string;
  /** It was sent just now: the person has to keep its ID and key. */
  receipt: boolean;
}

export function newKey(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))]
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * The person's requests. The open one and its key are in memory only: neither is ever in an address or kept by the
 * browser.
 */
@Injectable({ providedIn: 'root' })
export class Requests {
  private readonly http = inject(HttpClient);
  private readonly session = inject(Session);
  readonly opened = signal<Opened | null>(null);

  constructor() {
    // What an account opened goes with its session. What a key opened stays.
    effect(() => {
      if (!this.session.isAuthenticated() && untracked(() => this.opened()?.key === ''))
        this.opened.set(null);
    });
  }

  async create(input: Intake): Promise<void> {
    const record = await this.request<Case>('', undefined, input);
    if (!caseId(record.id)) throw new Error('Not a case');
    this.opened.set({
      record,
      key: this.session.isAuthenticated() ? '' : input.accessKey,
      receipt: true,
    });
  }

  async list(cursor?: string): Promise<{ items: Case[]; nextCursor?: string | null }> {
    if (!this.session.isAuthenticated()) throw new Error('Nobody is signed in');
    const page = await this.request<{ items: Case[]; nextCursor?: string | null }>(
      cursor ? '?cursor=' + encodeURIComponent(cursor) : ''
    );
    return { ...page, nextCursor: page.nextCursor !== cursor ? page.nextCursor : null };
  }

  async open(id: string, key = ''): Promise<void> {
    this.opened.set({ record: await this.find(id, key), key, receipt: false });
  }

  async find(id: string, key: string, change?: CaseChange): Promise<Case> {
    if (!caseId(id) || (!key && !this.session.isAuthenticated())) throw new Error('No access');
    const record = await this.request<Case>('/' + id + (change ? '/messages' : ''), key, change);
    if (record.id.toLowerCase() !== id.toLowerCase()) throw new Error('Another case');
    return record;
  }

  private async request<T>(suffix: string, key?: string, body?: Intake | CaseChange): Promise<T> {
    let headers: Record<string, string> = {};
    if (key) {
      if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('Not a key');
      headers = { 'X-Case-Key': key };
    } else if (this.session.isAuthenticated()) headers = this.session.authorization();
    try {
      return await firstValueFrom(
        this.http.request<T>(body ? 'POST' : 'GET', '/api/support/cases' + suffix, {
          ...privateRequest,
          headers,
          body,
        })
      );
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 401 && !key) this.session.expire();
      throw error;
    }
  }
}
