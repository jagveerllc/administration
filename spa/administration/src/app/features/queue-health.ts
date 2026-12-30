import { formatDate } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, LOCALE_ID, computed, inject, signal } from '@angular/core';
import { Cases, type Health } from '../core/cases';

// A malformed or incomplete answer must not look like an empty queue.
function valid(snapshot: Health): boolean {
  const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
  const time = (at: string | null) => at === null || Number.isFinite(Date.parse(at));
  return (
    typeof snapshot?.dispatchConfigured === 'boolean' &&
    count(snapshot.pending) &&
    time(snapshot.oldestPending) &&
    Array.isArray(snapshot.feeds) &&
    snapshot.feeds.every(
      (f) =>
        !!f &&
        typeof f.instance === 'string' &&
        /^[a-z][a-z0-9-]{0,62}$/.test(f.instance) &&
        count(f.position) &&
        count(f.acknowledged) &&
        f.acknowledged <= f.position &&
        time(f.waitingSince)
    ) &&
    new Set(snapshot.feeds.map((f) => f.instance)).size === snapshot.feeds.length
  );
}

/** A notice or a decision that waits longer than this didn't arrive. */
const LATE = 15 * 60_000;
const late = (since: string | null): since is string =>
  since !== null && Date.now() - Date.parse(since) > LATE;

/** Says so when notices to people or decisions for a service don't arrive, and nothing while they do. */
@Component({
  selector: 'app-queue-health',
  templateUrl: './queue-health.html',
})
export class QueueHealth {
  private readonly cases = inject(Cases);
  private readonly lifecycle = inject(DestroyRef);
  private readonly locale = inject(LOCALE_ID);
  private readonly snapshot = signal<Health | null>(null);
  protected readonly issue = signal('');
  protected readonly problems = computed(() => {
    const health = this.snapshot();
    if (!health) return [];
    const { pending, oldestPending, dispatchConfigured, feeds } = health;
    return [
      ...(!dispatchConfigured
        ? [
            $localize`Notices about cases aren’t set up: nobody gets an email about a new case or an answer.`,
          ]
        : late(oldestPending)
          ? [
              $localize`${pending} notices about cases couldn’t be sent, the first from ${this.time(oldestPending)}.`,
            ]
          : []),
      ...feeds.flatMap(({ instance, waitingSince }) =>
        late(waitingSince)
          ? $localize`${this.cases.serviceName(instance)} hasn’t taken over any decision to hide or show an item since ${this.time(waitingSince)}.`
          : []
      ),
    ];
  });

  constructor() {
    void this.check();
  }

  protected async check(): Promise<void> {
    this.issue.set('');
    try {
      const snapshot = await this.cases.health();
      if (this.lifecycle.destroyed) return;
      if (!valid(snapshot)) throw new Error('Not the state of the queues');
      this.snapshot.set(snapshot);
    } catch (error) {
      this.snapshot.set(null);
      // Not this operator's any more.
      if (error instanceof HttpErrorResponse && [401, 403, 404].includes(error.status))
        this.cases.canReadHealth.set(false);
      else this.issue.set($localize`Could not check whether notices and decisions arrive.`);
    }
  }

  private time(at: string): string {
    return formatDate(at, 'medium', this.locale);
  }
}
