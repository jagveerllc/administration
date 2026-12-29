import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { errorMessage } from '@jagveerllc/platform/http';
import { type Instance, type Manifest, OperatorApi, type Resource } from './api';

export interface Service extends Instance {
  /** Null while it is on its way, and when the service didn't answer. */
  manifest: Manifest | null;
  issue: string;
}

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
 * The services this operator may manage, each with what it offers. One that is offline doesn't keep the others away. The
 * signed-in frame provides it, so that it is gone with the session.
 */
@Injectable()
export class Services {
  private readonly api = inject(OperatorApi);
  private readonly lifecycle = inject(DestroyRef);
  readonly list = signal<readonly Service[]>([]);
  readonly loading = signal(true);
  readonly issue = signal('');
  readonly none = computed(() => !this.loading() && !this.issue() && !this.list().length);

  constructor() {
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
      this.list.set(items.map((item) => ({ ...item, manifest: null, issue: '' })));
    } catch (error) {
      this.issue.set(errorMessage(error));
    } finally {
      this.loading.set(false);
    }
    await Promise.all(this.list().map(({ id }) => this.connect(id)));
  }

  /** Asks one service again what it offers. */
  async connect(id: string): Promise<void> {
    this.change(id, { manifest: null, issue: '' });
    try {
      const manifest = await this.api.manifest(id);
      this.change(id, { manifest });
    } catch (error) {
      this.change(id, { issue: errorMessage(error) });
    }
  }

  private change(id: string, state: Partial<Service>): void {
    this.list.update((list) => list.map((item) => (item.id === id ? { ...item, ...state } : item)));
  }
}
