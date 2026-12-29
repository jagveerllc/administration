import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LoadMore, pagedList } from '@jagveerllc/platform/lists';
import { LoadErrorComponent, TabDirective, TabListDirective } from '@jagveerllc/platform/ui';
import { statuses } from '../../../shared/case';
import { Cases, type StaffCase } from '../core/cases';
import { CaseRow } from './case-row';
import { QueueHealth } from './queue-health';

/** The cases of the operator's queues, and how the queues are doing for those who watch over them. */
@Component({
  selector: 'app-cases',
  imports: [
    CaseRow,
    FormsModule,
    LoadErrorComponent,
    LoadMore,
    QueueHealth,
    TabDirective,
    TabListDirective,
  ],
  templateUrl: './cases.html',
  host: { class: 'page' },
})
export class CasesPage {
  protected readonly cases = inject(Cases);
  protected readonly statuses = statuses;
  protected readonly tab = signal<'cases' | 'health'>('cases');
  /** Gone at once when the server stops granting it. */
  protected readonly health = computed(() => this.cases.canReadHealth() && this.tab() === 'health');
  protected readonly list = pagedList<StaffCase>({
    fetch: (cursor) => this.cases.list(this.cases.status(), this.cases.queue(), cursor),
    noun: [$localize`case`, $localize`cases`],
  });

  constructor() {
    void this.list.load();
  }

  protected narrow(filter: { status?: string; queue?: string }): void {
    if (filter.status !== undefined) this.cases.status.set(filter.status);
    if (filter.queue !== undefined) this.cases.queue.set(filter.queue);
    void this.list.load();
  }
}
