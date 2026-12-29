import { NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  type OnInit,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '@jagveerllc/platform/auth';
import { errorMessage } from '@jagveerllc/platform/http';
import { CopyField, Dialog } from '@jagveerllc/platform/ui';
import { Session } from '../../../shared/session';
import {
  type Action,
  type Command,
  type Instance,
  OperatorApi,
  type Receipt,
  type Resource,
  type Row,
  cell,
} from '../core/api';
import { ShownPipe } from './shown.pipe';

type Failure = 'uncertain' | 'rejected' | 'sign-in' | 'stale';

/** What a new record is called until the service has given it an ID and a revision. */
const NEW = 'new';

/**
 * One record: what the service says about it, and what the operator may do. Each action is confirmed on a page of its
 * own, with its reason, and what decides or takes away stands apart from what changes.
 */
@Component({
  selector: 'app-record',
  imports: [CopyField, Dialog, FormsModule, NgTemplateOutlet, ShownPipe],
  templateUrl: './record.html',
})
export class Record implements OnInit {
  private readonly api = inject(OperatorApi);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly lifecycle = inject(DestroyRef);
  private readonly injector = inject(Injector);
  protected readonly session = inject(Session);
  private readonly step = viewChild<ElementRef<HTMLElement>>('step');

  readonly service = input.required<Instance>();
  readonly resource = input.required<Resource>();
  readonly manifestSha256 = input.required<string>();
  /** The record to open. Null to make a new one. */
  readonly row = input.required<Row | null>();
  /** What makes the new one. */
  readonly create = input<Action | null>(null);
  readonly closed = output<void>();
  readonly changed = output<void>();
  readonly stale = output<void>();

  protected readonly cell = cell;
  protected readonly item = computed<Row>(
    () => this.row() ?? { id: NEW, revision: NEW, values: {}, actions: [this.create()!.id] }
  );
  protected readonly name = computed(
    () => cell(this.item(), this.resource().columns[0].key) || this.item().id
  );
  private readonly actions = computed(() =>
    this.resource().actions.filter((action) => this.item().actions.includes(action.id))
  );
  protected readonly decisions = computed(() => ({
    approve: this.actions().filter(({ kind }) => kind === 'approve'),
    reject: this.actions().filter(({ kind }) => kind === 'reject'),
  }));
  protected readonly changes = computed(() =>
    this.actions().filter(({ kind }) => !kind || kind === 'create')
  );
  protected readonly removals = computed(() =>
    this.actions().filter(({ kind }) => kind === 'remove')
  );

  protected readonly action = signal<Action | null>(null);
  protected readonly values = signal<{ [key: string]: string }>({});
  protected readonly reason = signal('');
  protected readonly command = signal<Command | null>(null);
  protected readonly busy = signal(false);
  protected readonly failure = signal<Failure | null>(null);
  protected readonly issue = signal('');
  protected readonly receipt = signal<Receipt | null>(null);
  protected readonly heading = computed(() =>
    this.receipt() ? $localize`Done` : (this.action()?.label ?? this.name())
  );
  protected readonly red = computed(() => this.action()?.kind === 'remove');
  protected readonly ready = computed(() => {
    const action = this.action();
    const reason = this.reason().trim();
    return (
      !!action &&
      reason.length <= 500 &&
      (!action.requiresReason || !!reason) &&
      (action.fields ?? []).every((field) => {
        const value = this.values()[field.key] ?? '';
        return (
          (!field.required || !!value.trim()) &&
          value.length <= field.maxLength &&
          (field.type !== 'datetime' || !value || Number.isFinite(Date.parse(value + 'Z')))
        );
      })
    );
  });

  ngOnInit(): void {
    if (!this.row()) this.choose(this.create());
  }

  protected update(key: string, value: string): void {
    if (!this.command()) this.values.update((current) => ({ ...current, [key]: value }));
  }

  protected choose(action: Action | null): void {
    if (this.busy() || this.command()) return;
    this.values.set(
      Object.fromEntries(
        (action?.fields ?? []).map((field) => {
          const value = cell(this.item(), field.key);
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

  /** Back to the record, or away from what was to be a new one. */
  protected back(): void {
    if (this.row()) this.choose(null);
    else this.close();
  }

  protected async confirm(): Promise<void> {
    const action = this.action();
    if (
      !action ||
      !this.ready() ||
      !this.item().actions.includes(action.id) ||
      this.busy() ||
      this.receipt() ||
      (this.failure() && this.failure() !== 'uncertain')
    )
      return;

    // Once sent, freeze the entire intent. A retry only resolves that request, even if the first response was lost after
    // the provider committed it.
    const command = this.command() ?? {
      requestId: crypto.randomUUID(),
      itemId: this.item().id,
      revision: this.item().revision,
      manifestSha256: this.manifestSha256(),
      reason: this.reason().trim(),
      ...(action.fields?.length && {
        values: Object.fromEntries(
          action.fields.map((field) => {
            const value = this.values()[field.key] ?? '';
            return [
              field.key,
              value && field.type === 'datetime' ? new Date(value + 'Z').toISOString() : value,
            ];
          })
        ),
      }),
    };
    this.command.set(command);
    this.busy.set(true);
    this.issue.set('');
    this.failure.set(null);
    try {
      const receipt = await this.api.apply(
        this.service().id,
        this.resource().id,
        action.id,
        command
      );
      if (this.lifecycle.destroyed) return;
      this.receipt.set(receipt);
      this.changed.emit();
    } catch (error) {
      this.issue.set(errorMessage(error));
      this.failure.set(kindOf(error));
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

  protected signIn(): void {
    void this.auth.login(this.router.url);
  }

  private focus(): void {
    if (this.lifecycle.destroyed) return;
    afterNextRender(() => this.step()?.nativeElement.focus(), { injector: this.injector });
  }
}

function kindOf(error: unknown): Failure {
  if (!(error instanceof HttpErrorResponse)) return 'uncertain';
  const code = error.error?.code;
  if (error.status === 403 && code === 'recent-sign-in-required') return 'sign-in';
  if (error.status === 409 && code === 'stale-manifest') return 'stale';
  return [400, 401, 403, 404, 409, 422].includes(error.status) ? 'rejected' : 'uncertain';
}
