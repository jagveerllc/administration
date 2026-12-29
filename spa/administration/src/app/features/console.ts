import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorMessage } from '@jagveerllc/platform/http';
import { LoadMore, pagedList } from '@jagveerllc/platform/lists';
import { LoadErrorComponent } from '@jagveerllc/platform/ui';
import { cell, Instance, OperatorApi, Resource, Row } from '../core/api';
import { Review } from './review';

@Component({
  selector: 'app-console',
  imports: [FormsModule, LoadMore, LoadErrorComponent, Review],
  templateUrl: './console.html',
  host: { class: 'mx-auto block w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-10' },
})
export class Console {
  private readonly api = inject(OperatorApi);
  private readonly lifecycle = inject(DestroyRef);
  protected readonly cell = cell;
  protected readonly instances = signal<Instance[]>([]);
  protected readonly instance = signal<Instance | null>(null);
  protected readonly manifestSha256 = signal('');
  protected readonly resources = signal<Resource[]>([]);
  protected readonly resource = signal<Resource | null>(null);
  protected readonly columns = computed(() => this.resource()?.columns.slice(0, 3) ?? []);
  protected readonly loading = signal(false);
  protected readonly issue = signal('');
  protected readonly selected = signal<Row | null>(null);
  protected readonly term = signal('');
  protected readonly query = signal('');
  private selection = 0;

  protected readonly records = pagedList<Row>({
    fetch: (cursor) =>
      this.api.page(this.instance()!.id, this.resource()!.id, this.query(), cursor),
    noun: [$localize`record`, $localize`records`],
  });

  constructor() {
    void this.connect();
  }

  // Keep the instance switcher available even when a provider is offline.
  protected async connect(): Promise<void> {
    this.loading.set(true);
    this.issue.set('');
    try {
      const instances = await this.api.instances();
      if (this.lifecycle.destroyed) return;
      this.instances.set(instances);
      if (instances.length) await this.choose(instances[0].id);
      else this.loading.set(false);
    } catch (error) {
      this.issue.set(errorMessage(error));
      this.loading.set(false);
    }
  }

  protected async choose(id: string): Promise<void> {
    const instance = this.instances().find((item) => item.id === id);
    if (!instance) return;
    const current = ++this.selection;
    this.instance.set(instance);
    this.manifestSha256.set('');
    this.resources.set([]);
    this.open(null);
    this.loading.set(true);
    this.issue.set('');
    try {
      const manifest = await this.api.manifest(id);
      if (this.lifecycle.destroyed || current !== this.selection) return;
      this.manifestSha256.set(manifest.manifestSha256);
      this.resources.set(manifest.resources);
      this.open(manifest.resources[0] ?? null);
    } catch (error) {
      if (current === this.selection) this.issue.set(errorMessage(error));
    } finally {
      if (current === this.selection) this.loading.set(false);
    }
  }

  protected open(resource: Resource | null): void {
    this.selected.set(null);
    this.resource.set(resource);
    this.term.set('');
    this.query.set('');
    this.records.clear();
    if (resource) void this.records.load();
  }

  protected search(value: string): void {
    this.term.set(value.trim());
    this.query.set(this.term());
    void this.records.load();
  }
}
