import { HttpErrorResponse } from '@angular/common/http';
import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorMessage } from '@jagveerllc/platform/http';
import { CopyField, Dialog } from '@jagveerllc/platform/ui';
import { Action, cell, Command, Instance, OperatorApi, Receipt, Resource, Row } from '../core/api';
import { Session } from '../core/session';

type Failure = 'uncertain' | 'rejected' | 'sign-in' | 'stale';

@Component({
  selector: 'app-review',
  imports: [Dialog, FormsModule, CopyField],
  templateUrl: './review.html',
})
export class Review {
  private readonly api = inject(OperatorApi);
  private readonly lifecycle = inject(DestroyRef);
  protected readonly session = inject(Session);
  private readonly injector = inject(Injector);
  private readonly step = viewChild<ElementRef<HTMLElement>>('step');

  readonly instance = input.required<Instance>();
  readonly resource = input.required<Resource>();
  readonly manifestSha256 = input.required<string>();
  readonly row = input.required<Row>();
  readonly closed = output<void>();
  readonly changed = output<void>();
  readonly stale = output<void>();

  protected readonly cell = cell;
  protected readonly actions = computed(() =>
    this.resource().actions.filter((a) => this.row().actions.includes(a.id))
  );
  protected readonly action = signal<Action | null>(null);
  protected readonly values = signal<Record<string, string>>({});
  protected readonly fieldsValid = computed(
    () =>
      this.action()?.fields?.every((field) => {
        const value = this.values()[field.key] ?? '';
        return (
          (!field.required || value.trim().length > 0) &&
          value.length <= field.maxLength &&
          (field.type !== 'datetime' || !value || Number.isFinite(Date.parse(value + 'Z')))
        );
      }) ?? true
  );

  protected update(key: string, value: string): void {
    if (!this.command()) this.values.update((current) => ({ ...current, [key]: value }));
  }

  protected readonly reason = signal('');
  protected readonly command = signal<Command | null>(null);
  protected readonly busy = signal(false);
  protected readonly failure = signal<Failure | null>(null);
  protected readonly issue = signal('');
  protected readonly receipt = signal<Receipt | null>(null);
  protected readonly heading = computed(() =>
    this.receipt()
      ? $localize`Change applied`
      : this.action()
        ? $localize`Confirm change`
        : $localize`Review record`
  );

  protected choose(action: Action | null): void {
    if (this.busy() || this.command()) return;
    this.values.set(
      Object.fromEntries(
        (action?.fields ?? []).map((field) => {
          const value = cell(this.row(), field.key);
          // The input always shows UTC, independent of locale or daylight saving.
          if (field.type !== 'datetime') return [field.key, value];
          const stamp = Date.parse(value);
          return [
            field.key,
            Number.isFinite(stamp) ? new Date(stamp).toISOString().slice(0, -1) : '',
          ];
        })
      )
    );
    this.action.set(action);
    this.reason.set('');
    this.focus();
  }

  protected async confirm(): Promise<void> {
    const action = this.action();
    const reason = this.reason().trim();
    if (
      !action ||
      !this.fieldsValid() ||
      !this.actions().includes(action) ||
      this.busy() ||
      this.receipt() ||
      (this.failure() && this.failure() !== 'uncertain') ||
      reason.length > 500 ||
      (action.requiresReason && !reason)
    )
      return;

    // Once sent, freeze the entire intent. A retry only resolves that request,
    // even if the first response was lost after the provider committed it.
    const command = this.command() ?? {
      requestId: crypto.randomUUID(),
      itemId: this.row().id,
      revision: this.row().revision,
      manifestSha256: this.manifestSha256(),
      reason,
      ...(action.fields?.length
        ? {
            values: Object.fromEntries(
              action.fields.map((field) => {
                const value = this.values()[field.key];
                return [
                  field.key,
                  value && field.type === 'datetime' ? new Date(value + 'Z').toISOString() : value,
                ];
              })
            ),
          }
        : {}),
    };
    this.command.set(command);
    this.busy.set(true);
    this.issue.set('');
    this.failure.set(null);
    try {
      const receipt = await this.api.apply(
        this.instance().id,
        this.resource().id,
        action.id,
        command
      );
      if (this.lifecycle.destroyed) return;
      this.receipt.set(receipt);
      this.changed.emit();
    } catch (error) {
      this.issue.set(errorMessage(error));
      if (
        error instanceof HttpErrorResponse &&
        error.status === 403 &&
        error.error?.code === 'recent-sign-in-required'
      ) {
        this.failure.set('sign-in');
      } else if (
        error instanceof HttpErrorResponse &&
        error.status === 409 &&
        error.error?.code === 'stale-manifest'
      ) {
        this.failure.set('stale');
      } else if (
        error instanceof HttpErrorResponse &&
        [400, 401, 403, 404, 409, 422].includes(error.status)
      ) {
        this.failure.set('rejected');
      } else {
        this.failure.set('uncertain');
      }
    } finally {
      this.busy.set(false);
      this.focus();
    }
  }

  protected close(): void {
    if (this.busy()) return;
    if (this.failure() === 'stale') this.stale.emit();
    else if (this.failure()) this.changed.emit();
    this.closed.emit();
  }

  private focus(): void {
    if (this.lifecycle.destroyed) return;
    afterNextRender(() => this.step()?.nativeElement.focus(), { injector: this.injector });
  }
}
