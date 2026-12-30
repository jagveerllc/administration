import { Component, computed, inject, input } from '@angular/core';
import { Services } from '../core/services';

/** How many records wait for an operator in a service, in one of its resources or in one tab. Nothing when none does. */
@Component({
  selector: 'app-waiting',
  template: `
    @if (number(); as number) {
      <span class="badge badge-accent" aria-hidden="true">{{ number }}</span>
      <span class="sr-only" i18n>({{ number }} waiting for you)</span>
    }
  `,
})
export class WaitingBadge {
  private readonly services = inject(Services);
  readonly service = input.required<string>();
  readonly resource = input<string>();
  readonly view = input<string>();
  protected readonly number = computed(() =>
    this.services.number(this.service(), this.resource(), this.view())
  );
}
