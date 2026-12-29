import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PLATFORM_CONFIG } from '@jagveerllc/platform/config';
import { pagedList } from '@jagveerllc/platform/lists';
import { LoadErrorComponent } from '@jagveerllc/platform/ui';
import { Cases, type StaffCase } from '../core/cases';
import { Services, grouped } from '../core/services';
import type { Settings } from '../settings';
import { CaseRow } from './case-row';

const SHOWN = 5;

/** What needs attention, and the way to everything an operator can change. */
@Component({
  selector: 'app-overview',
  imports: [CaseRow, LoadErrorComponent, RouterLink],
  templateUrl: './overview.html',
  host: { class: 'page' },
})
export class Overview {
  protected readonly services = inject(Services);
  private readonly cases = inject(Cases);
  protected readonly casesEnabled = (inject(PLATFORM_CONFIG).settings as Settings).casesEnabled;
  protected readonly grouped = grouped;

  protected readonly open = pagedList<StaffCase>({
    fetch: () => this.cases.list('open'),
    noun: [$localize`case`, $localize`cases`],
  });
  /** The server lists what is due first. */
  protected readonly first = computed(() => this.open.items().slice(0, SHOWN));

  constructor() {
    if (this.casesEnabled) void this.open.load();
  }
}
