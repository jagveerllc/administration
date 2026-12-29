import { DatePipe } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { Subscription, defer } from 'rxjs';
import { caseId, privateRequest } from '../../../shared/case';
import { Session } from '../core/session';

interface Health {
  dispatchConfigured: boolean;
  pending: number;
  oldestPending: string | null;
  unacknowledged: number;
  overdue: number;
  feeds: { instance: string; epoch: string; position: number; acknowledged: number }[];
}

// Do not display a malformed or incomplete snapshot as an empty queue.
function valid(snapshot: Health) {
  const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
  return (
    typeof snapshot?.dispatchConfigured === 'boolean' &&
    [snapshot.pending, snapshot.unacknowledged, snapshot.overdue].every(count) &&
    (snapshot.oldestPending === null ||
      (typeof snapshot.oldestPending === 'string' &&
        Number.isFinite(Date.parse(snapshot.oldestPending)))) &&
    Array.isArray(snapshot.feeds) &&
    snapshot.feeds.every(
      (f) =>
        !!f &&
        typeof f.instance === 'string' &&
        /^[a-z][a-z0-9-]{0,62}$/.test(f.instance) &&
        typeof f.epoch === 'string' &&
        caseId(f.epoch) &&
        count(f.position) &&
        count(f.acknowledged) &&
        f.acknowledged <= f.position
    ) &&
    new Set(snapshot.feeds.map((f) => f.instance)).size === snapshot.feeds.length
  );
}

@Component({
  selector: 'app-queue-health',
  imports: [DatePipe],
  templateUrl: './queue-health.html',
  host: { class: 'mb-5 block' },
})
export class QueueHealth {
  private readonly http = inject(HttpClient);
  private readonly session = inject(Session);
  private request?: Subscription;
  protected readonly expanded = signal(false);
  protected readonly snapshot = signal<Health | null>(null);
  protected readonly issue = signal('');
  protected readonly denied = signal(false);

  constructor() {
    inject(DestroyRef).onDestroy(() => this.request?.unsubscribe());
  }

  protected toggle() {
    this.expanded.update((value) => !value);
    if (this.expanded()) this.refresh();
    else {
      this.request?.unsubscribe();
      this.snapshot.set(null);
      if (!this.denied()) this.issue.set('');
    }
  }

  protected refresh() {
    if (!this.expanded() || this.denied()) return;
    this.request?.unsubscribe();
    this.snapshot.set(null);
    this.issue.set('');
    this.request = defer(() =>
      this.http.get<Health>('/api/cases/health', {
        ...privateRequest,
        headers: { Authorization: 'Bearer ' + this.session.access() },
      })
    ).subscribe({
      next: (snapshot) => {
        if (!valid(snapshot)) {
          this.issue.set($localize`Incomplete queue data. Refresh to try again.`);
          return;
        }
        this.snapshot.set(snapshot);
      },
      error: (error: unknown) => {
        if (error instanceof HttpErrorResponse && error.status === 401) this.session.expire();
        else if (error instanceof HttpErrorResponse && [403, 404].includes(error.status)) {
          this.denied.set(true);
          this.issue.set(
            $localize`Queue health is unavailable. Refresh the case list to check access.`
          );
        } else this.issue.set($localize`Couldn’t load queue health. Try again.`);
      },
    });
  }
}
