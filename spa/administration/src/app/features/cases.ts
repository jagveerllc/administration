import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LoadMore, pagedList } from '@jagveerllc/platform/lists';
import { LoadErrorComponent, TabDirective, TabListDirective } from '@jagveerllc/platform/ui';
import { Cases, type StaffCase } from '../core/cases';
import { CaseRow } from './case-row';
import { QueueHealth } from './queue-health';

/** The cases of the operator's queues: what is to do, and what is done. */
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
  protected readonly tabs = [
    { id: 'attention', name: $localize`To do` },
    { id: 'closed', name: $localize`History` },
  ] as const;
  protected readonly list = pagedList<StaffCase>({
    fetch: (cursor) => this.cases.list(this.cases.status(), this.cases.queue(), cursor),
    noun: [$localize`case`, $localize`cases`],
  });

  constructor() {
    void this.list.load();
  }

  protected show(status: 'attention' | 'closed'): void {
    if (status === this.cases.status()) return;
    this.cases.status.set(status);
    void this.list.load();
  }

  protected narrow(queue: string): void {
    this.cases.queue.set(queue);
    void this.list.load();
  }
}
