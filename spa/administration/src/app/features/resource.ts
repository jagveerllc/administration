import {
  Component,
  type ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { pagedList, LoadMore } from '@jagveerllc/platform/lists';
import { PageTitle } from '@jagveerllc/platform/shell';
import { LoadErrorComponent, TabDirective, TabListDirective } from '@jagveerllc/platform/ui';
import { type Action, OperatorApi, type Resource, type Row, cell, nameOf } from '../core/api';
import { Services } from '../core/services';
import { Record as RecordDialog } from './record';
import { ShownPipe } from './shown.pipe';
import { WaitingBadge } from './waiting';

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
    WaitingBadge,
  ],
  templateUrl: './resource.html',
})
export class ResourcePage {
  private readonly api = inject(OperatorApi);
  private readonly services = inject(Services);
  private readonly title = inject(PageTitle);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly injector = inject(Injector);
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');
  /** From the address. */
  readonly instance = input.required<string>();
  readonly resource = input.required<string>();
  readonly view = input<string>();

  protected readonly cell = cell;
  protected readonly nameOf = nameOf;
  protected readonly service = computed(() => this.services.find(this.instance()));
  protected readonly manifest = computed(() => this.service()?.manifest ?? null);
  protected readonly current = computed(
    () => this.manifest()?.resources.find(({ id }) => id === this.resource()) ?? null
  );
  protected readonly creations = computed(
    () => this.current()?.actions.filter(({ kind }) => kind === 'create') ?? []
  );
  /** The open tab: the one that the address names, or the first. */
  private readonly tab = computed(() => {
    const views = this.current()?.views;
    return views?.find(({ id }) => id === this.view()) ?? views?.[0];
  });
  protected readonly openView = computed(() => this.tab()?.id ?? '');
  protected readonly queue = computed(() => !!this.tab()?.queue);
  protected readonly term = signal('');
  protected readonly query = signal('');
  protected readonly selected = signal<Row | null>(null);
  protected readonly creating = signal<Action | null>(null);
  protected readonly records = pagedList<Row>({
    fetch: async (cursor) => {
      const [service, resource, view, query] = [
        this.instance(),
        this.resource(),
        this.openView(),
        this.query(),
      ];
      const page = await this.api.page(service, resource, { query, view, cursor });
      if (!query && !cursor) this.services.counted(service, resource, view, page);
      return page;
    },
    noun: [$localize`record`, $localize`records`],
  });
  /** The first one names the record. Of the others, those that say something in this list. A link is in the record. */
  protected readonly columns = computed(() => {
    const [name, ...others] = this.current()?.columns ?? [];
    const filled = others.filter(
      ({ key, type }) => !type && this.records.items().some((row) => cell(row, key))
    );
    return [name, ...filled]
      .slice(0, COLUMNS.length)
      .map((column, index) => ({ ...column, class: COLUMNS[index] }));
  });

  constructor() {
    let shown: Resource | null = null;
    effect(() => {
      const current = this.current();
      this.openView();
      untracked(() => {
        this.close();
        // Another part of the service, or the same one as the service now describes it. A tab keeps the search.
        if (current !== shown) {
          shown = current;
          this.records.clear();
          this.term.set('');
          this.query.set('');
        }
        if (!current) return;
        this.title.set(current.label);
        void this.records.load();
      });
    });
  }

  protected show(view: string): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { view },
      replaceUrl: true,
    });
  }

  /** After a change: the list, and what still waits. The record that had the focus may be gone from it. */
  protected async refresh(): Promise<void> {
    this.services.changed(this.instance());
    await this.records.load({ keep: true });
    afterNextRender(
      () => {
        if (document.activeElement === document.body) this.panel()?.nativeElement.focus();
      },
      { injector: this.injector }
    );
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
