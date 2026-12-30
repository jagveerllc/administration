import { HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { PageTitle } from '@jagveerllc/platform/shell';
import { kinds } from '../../shared/case';
import { type Intake, Requests, newKey } from './requests';
import { linkedRequest, supportSettings } from './settings';

/** The form for one topic. A request whose answer was lost is sent again exactly as it was, so that it counts once. */
@Component({
  selector: 'app-new-request',
  imports: [FormsModule, RouterLink],
  templateUrl: './new-request.html',
  host: { class: 'page max-w-3xl' },
})
export class NewRequest {
  private readonly requests = inject(Requests);
  private readonly router = inject(Router);
  private readonly lifecycle = inject(DestroyRef);
  private readonly linked = linkedRequest();
  /** From the address. */
  readonly kind = input.required<string>();

  protected readonly settings = supportSettings();
  protected readonly topic = computed(() => kinds.find(({ id }) => id === this.kind())!);
  protected readonly others = computed(() => kinds.filter(({ id }) => id !== this.kind()));
  protected readonly instance = signal(this.linked.instance);
  protected readonly reference = signal(this.linked.reference);
  protected readonly details = signal('');
  protected readonly contact = signal('');
  protected readonly representative = signal(false);
  protected readonly additional = signal<string[]>([]);
  protected readonly danger = computed(
    () =>
      this.topic().group === 'safety' ||
      this.others().some(({ group, id }) => group === 'safety' && this.additional().includes(id))
  );
  protected readonly busy = signal(false);
  protected readonly pending = signal<Intake | null>(null);
  protected readonly issue = signal('');

  constructor() {
    const title = inject(PageTitle);
    effect(() => title.set(this.topic().name));
  }

  protected toggle(kind: string): void {
    this.additional.update((items) =>
      items.includes(kind) ? items.filter((id) => id !== kind) : [...items, kind]
    );
  }

  protected async submit(): Promise<void> {
    if (this.busy() || !this.details().trim()) return;
    const request = this.pending() ?? {
      kind: this.kind(),
      instance: this.instance(),
      reference: this.reference().trim(),
      contact: this.contact().trim() || null,
      representative: this.representative(),
      details: this.details().trim(),
      categories: this.additional().filter((id) => id !== this.kind()),
      requestId: crypto.randomUUID(),
      accessKey: newKey(),
    };
    this.issue.set('');
    this.pending.set(request);
    this.busy.set(true);
    try {
      await this.requests.create(request);
      // Somebody who left meanwhile gets no page that they didn't ask for.
      if (this.lifecycle.destroyed) this.requests.opened.set(null);
      else await this.router.navigateByUrl('/case', { replaceUrl: true });
    } catch (error) {
      if (error instanceof HttpErrorResponse && [400, 403, 404, 413, 422].includes(error.status)) {
        this.pending.set(null);
        this.issue.set($localize`Check your service, email and description before trying again.`);
      } else
        this.issue.set(
          $localize`We couldn’t confirm delivery. Retry this same request or use the support email below.`
        );
    } finally {
      this.busy.set(false);
    }
  }
}
