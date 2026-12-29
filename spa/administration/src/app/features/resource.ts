import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { pagedList, LoadMore } from '@jagveerllc/platform/lists';
import { PageTitle } from '@jagveerllc/platform/shell';
import { LoadErrorComponent, TabDirective, TabListDirective } from '@jagveerllc/platform/ui';
import { type Action, OperatorApi, type Row, cell } from '../core/api';
import { Services } from '../core/services';
import { Record as RecordDialog } from './record';
import { ShownPipe } from './shown.pipe';

/** The narrower the window, the fewer columns. The record itself has all of them. */
const COLUMNS = [
  '',
  'hidden sm:table-cell',
  'hidden md:table-cell',
  'hidden xl:table-cell',
  'hidden xl:table-cell',
];

/** The records of one part of a service: what can be created, searched, and opened to be changed. */
@Component({
  selector: 'app-resource',
  imports: [
    FormsModule,
    LoadErrorComponent,
    LoadMore,
    RecordDialog,
    ShownPipe,
    TabDirective,
    TabListDirective,
  ],
  templateUrl: './resource.html',
})
export class ResourcePage {
  private readonly api = inject(OperatorApi);
  private readonly services = inject(Services);
  private readonly title = inject(PageTitle);
  /** From the address. */
  readonly instance = input.required<string>();
  readonly resource = input.required<string>();

  protected readonly cell = cell;
  protected readonly service = computed(() => this.services.find(this.instance()));
  protected readonly manifest = computed(() => this.service()?.manifest ?? null);
  protected readonly current = computed(
    () => this.manifest()?.resources.find(({ id }) => id === this.resource()) ?? null
  );
  protected readonly creations = computed(
    () => this.current()?.actions.filter(({ kind }) => kind === 'create') ?? []
  );
  protected readonly view = signal('');
  protected readonly term = signal('');
  protected readonly query = signal('');
  protected readonly selected = signal<Row | null>(null);
  protected readonly creating = signal<Action | null>(null);
  protected readonly records = pagedList<Row>({
    fetch: (cursor) =>
      this.api.page(this.instance(), this.resource(), {
        query: this.query(),
        view: this.view(),
        cursor,
      }),
    noun: [$localize`record`, $localize`records`],
  });
  /** The first one names the record. Of the others, those that say something in this list. */
  protected readonly columns = computed(() => {
    const [name, ...others] = this.current()?.columns ?? [];
    const filled = others.filter(({ key }) => this.records.items().some((row) => cell(row, key)));
    return [name, ...filled]
      .slice(0, COLUMNS.length)
      .map((column, index) => ({ ...column, class: COLUMNS[index] }));
  });

  constructor() {
    // Another part of the service, or the same one as the service now describes it.
    effect(() => {
      const current = this.current();
      untracked(() => {
        this.selected.set(null);
        this.creating.set(null);
        this.records.clear();
        if (!current) return;
        this.title.set(current.label);
        this.view.set(current.views?.[0].id ?? '');
        this.term.set('');
        this.query.set('');
        void this.records.load();
      });
    });
  }

  protected show(view: string): void {
    this.view.set(view);
    void this.records.load();
  }

  protected search(value: string): void {
    this.term.set(value.trim());
    this.query.set(this.term());
    void this.records.load();
  }

  protected close(): void {
    this.selected.set(null);
    this.creating.set(null);
  }

  /** The service offers something else than this page has shown. */
  protected refreshService(): void {
    void this.services.connect(this.instance());
  }
}
