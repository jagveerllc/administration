import { HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { errorMessage } from '@jagveerllc/platform/http';
import { type Instance, type Manifest, OperatorApi, type Resource, type Row } from './api';

export interface Service extends Instance {
  /** Null while it is on its way, and when the service didn't answer. */
  manifest: Manifest | null;
  issue: string;
  /** It has a new version that this installation doesn't know yet. That passes by itself. */
  updating: boolean;
}

/** What waits for an operator in one tab of a service. */
export interface Waiting {
  service: string;
  resource: string;
  view: string;
  /** Null while they are on their way. */
  rows: Row[] | null;
  /** There are more than these. */
  more: boolean;
  /** Why they couldn't be counted. */
  issue: string;
}

/** How long until a service that is being updated is asked again. */
const AGAIN = 30_000;
/** How long after a change its consequences are there too, such as what a payment provider confirms. */
export const SETTLED = 5_000;

/** The resources of a service under their headings, in the order the service gives them. */
export function grouped(resources: readonly Resource[]): { name: string; items: Resource[] }[] {
  const groups = new Map<string, Resource[]>();
  for (const resource of resources) {
    const name = resource.group ?? '';
    groups.set(name, [...(groups.get(name) ?? []), resource]);
  }
  return [...groups].map(([name, items]) => ({ name, items }));
}

/**
 * The services this operator may manage, each with what it offers and what waits there. One that is offline doesn't keep
 * the others away. The signed-in frame provides it, so that it is gone with the session.
 */
@Injectable()
export class Services {
  private readonly api = inject(OperatorApi);
  private readonly lifecycle = inject(DestroyRef);
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly list = signal<readonly Service[]>([]);
  readonly loading = signal(true);
  readonly issue = signal('');
  readonly none = computed(() => !this.loading() && !this.issue() && !this.list().length);
  /** Every tab that a service calls a queue. */
  readonly waiting = signal<readonly Waiting[]>([]);

  constructor() {
    this.lifecycle.onDestroy(() => this.timers.forEach((timer) => clearTimeout(timer)));
    void this.load();
  }

  find(id: string): Service | null {
    return this.list().find((service) => service.id === id) ?? null;
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.issue.set('');
    try {
      const items = await this.api.instances();
      if (this.lifecycle.destroyed) return;
      this.list.set(items.map((item) => ({ ...item, manifest: null, issue: '', updating: false })));
    } catch (error) {
      this.issue.set(errorMessage(error));
    } finally {
      this.loading.set(false);
    }
    await Promise.all(this.list().map(({ id }) => this.connect(id)));
  }

  /** Asks one service again what it offers. */
  async connect(id: string): Promise<void> {
    clearTimeout(this.timers.get(id));
    // What it says while it is being updated stays until there is something new to say.
    if (!this.find(id)?.updating) this.change(id, { manifest: null, issue: '' });
    try {
      const manifest = await this.api.manifest(id);
      this.change(id, { manifest, issue: '', updating: false });
      void this.count(id);
    } catch (error) {
      const updating =
        error instanceof HttpErrorResponse && error.error?.code === 'manifest-changed';
      this.change(id, { manifest: null, issue: errorMessage(error), updating });
      this.waiting.update((all) => all.filter(({ service }) => service !== id));
      if (updating && !this.lifecycle.destroyed) this.later(id, AGAIN, () => this.connect(id));
    }
  }

  /**
   * Looks again at everything that waits in a service after a change, now and once more a little later: a decision about one
   * record can settle others, and what an outside provider has to confirm takes a moment.
   */
  changed(id: string): void {
    void this.count(id);
    this.later(`${id} changed`, SETTLED, () => this.count(id));
  }

  /** What waits in one tab, as its list has just been read. */
  counted(service: string, resource: string, view: string, page: Page): void {
    this.found({ service, resource, view }, waitingIn(page));
  }

  /** Looks again at what waits: in one service or everywhere. */
  async count(id?: string): Promise<void> {
    const queues = this.list()
      .filter((service) => !id || service.id === id)
      .flatMap(({ id: service, manifest }) =>
        (manifest?.resources ?? []).flatMap(({ id: resource, views }) =>
          (views ?? [])
            .filter(({ queue }) => queue)
            .map(({ id: view }) => ({
              service,
              resource,
              view,
              rows: null,
              more: false,
              issue: '',
            }))
        )
      );
    this.waiting.update((known) => [
      ...known.filter(({ service }) => id && service !== id),
      // What was counted before stays until the new answer is there.
      ...queues.map((queue) => known.find((other) => same(queue, other)) ?? queue),
    ]);
    await Promise.all(
      queues.map(async (queue) => {
        try {
          this.found(
            queue,
            waitingIn(await this.api.page(queue.service, queue.resource, { view: queue.view }))
          );
        } catch (error) {
          this.found(queue, { rows: [], more: false, issue: errorMessage(error) });
        }
      })
    );
  }

  /** How many wait there: '' for none, and '20+' when there are more than were counted. */
  number(service: string, resource?: string, view?: string): string {
    const here = this.waiting().filter(
      (queue) =>
        queue.service === service &&
        (!resource || queue.resource === resource) &&
        (!view || queue.view === view)
    );
    const count = here.reduce((total, { rows }) => total + (rows?.length ?? 0), 0);
    return count ? count + (here.some(({ more }) => more) ? '+' : '') : '';
  }

  private found(tab: Tab, state: Found): void {
    this.waiting.update((all) =>
      all.map((other) => (same(tab, other) ? { ...other, ...state } : other))
    );
  }

  private later(name: string, after: number, run: () => Promise<void>): void {
    clearTimeout(this.timers.get(name));
    this.timers.set(
      name,
      setTimeout(() => void run(), after)
    );
  }

  private change(id: string, state: Partial<Service>): void {
    this.list.update((list) => list.map((item) => (item.id === id ? { ...item, ...state } : item)));
  }
}

type Page = Awaited<ReturnType<OperatorApi['page']>>;
type Tab = Pick<Waiting, 'service' | 'resource' | 'view'>;
type Found = Pick<Waiting, 'rows' | 'more' | 'issue'>;

function waitingIn({ items, nextCursor }: Page): Found {
  return {
    rows: items.filter(({ actions }) => actions.length),
    more: nextCursor !== null,
    issue: '',
  };
}

function same(a: Tab, b: Tab): boolean {
  return a.service === b.service && a.resource === b.resource && a.view === b.view;
}
