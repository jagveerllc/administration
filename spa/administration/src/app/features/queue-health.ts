import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { ToastService } from '@jagveerllc/platform/ui';
import { caseId } from '../../../shared/case';
import { Cases, type Health } from '../core/cases';

// A malformed or incomplete answer must not look like an empty queue.
function valid(snapshot: Health): boolean {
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

/** What waits in all queues of the operator, and whether each product has taken its decisions. Read when it is opened. */
@Component({
  selector: 'app-queue-health',
  imports: [DatePipe],
  templateUrl: './queue-health.html',
})
export class QueueHealth {
  protected readonly cases = inject(Cases);
  private readonly lifecycle = inject(DestroyRef);
  private readonly toast = inject(ToastService);
  protected readonly snapshot = signal<Health | null>(null);
  protected readonly issue = signal('');

  constructor() {
    void this.refresh();
  }

  protected async refresh(): Promise<void> {
    this.snapshot.set(null);
    this.issue.set('');
    try {
      const snapshot = await this.cases.health();
      if (this.lifecycle.destroyed) return;
      if (valid(snapshot)) this.snapshot.set(snapshot);
      else this.issue.set($localize`The answer was incomplete. Refresh to try again.`);
    } catch (error) {
      this.issue.set($localize`Could not load the queue health. Try again.`);
      // Not this operator's any more: its tab goes, and with it this page.
      if (error instanceof HttpErrorResponse && [403, 404].includes(error.status)) {
        this.cases.canReadHealth.set(false);
        this.toast.error($localize`You don’t watch over the queues any more.`);
      }
    }
  }
}
