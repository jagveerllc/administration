import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PLATFORM_CONFIG } from '@jagveerllc/platform/config';
import { pagedList } from '@jagveerllc/platform/lists';
import { LoadErrorComponent } from '@jagveerllc/platform/ui';
import { nameOf } from '../core/api';
import { Cases, type StaffCase } from '../core/cases';
import { type Waiting, Services, grouped } from '../core/services';
import type { Settings } from '../settings';
import { CaseRow } from './case-row';
import { WaitingBadge } from './waiting';

const SHOWN = 5;
const NAMED = 3;

/** What is to do, and the way to everything an operator can change. */
@Component({
  selector: 'app-overview',
  imports: [CaseRow, LoadErrorComponent, RouterLink, WaitingBadge],
  templateUrl: './overview.html',
  host: { class: 'page' },
})
export class Overview {
  protected readonly services = inject(Services);
  private readonly cases = inject(Cases);
  protected readonly casesEnabled = (inject(PLATFORM_CONFIG).settings as Settings).casesEnabled;
  protected readonly grouped = grouped;

  protected readonly attention = pagedList<StaffCase>({
    fetch: () => this.cases.list('attention'),
    noun: [$localize`case`, $localize`cases`],
  });
  /** The server lists what is due first. */
  protected readonly first = computed(() => this.attention.items().slice(0, SHOWN));

  /** The tabs in which something waits, or that couldn't be asked. */
  protected readonly queues = computed(() =>
    this.services
      .waiting()
      .filter(({ rows, issue }) => rows?.length || issue)
      .flatMap((queue) => this.describe(queue))
  );
  protected readonly asking = computed(
    () =>
      (this.casesEnabled && this.attention.loading()) ||
      this.services.waiting().some(({ rows }) => rows === null)
  );

  constructor() {
    if (this.casesEnabled) void this.attention.load();
    // What was decided elsewhere since. On the first visit there is no service yet, and each is counted as it answers.
    void this.services.count();
  }

  private describe(queue: Waiting) {
    const service = this.services.find(queue.service);
    const resource = service?.manifest?.resources.find(({ id }) => id === queue.resource);
    const view = resource?.views?.find(({ id }) => id === queue.view);
    if (!service || !resource || !view) return [];
    const names = (queue.rows ?? []).slice(0, NAMED).map((row) => nameOf(resource, row));
    const rest = (queue.rows?.length ?? 0) > NAMED || queue.more;
    return {
      ...queue,
      title: `${resource.label}: ${view.label}`,
      detail: `${service.name} · ${queue.issue || names.join(', ') + (rest ? ', …' : '')}`,
    };
  }
}
