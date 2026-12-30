import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  Component,
  booleanAttribute,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Announcer } from '@jagveerllc/platform/ui';
import type { Case, CaseAction, CaseChange } from './case';

let nextForm = 0;

/**
 * The form of one action on a case, in a dialog or below the conversation. A request whose answer was lost is sent again
 * exactly as it was, so that it counts once.
 */
@Component({
  selector: 'app-case-action',
  imports: [FormsModule, DatePipe],
  templateUrl: './case-action.html',
})
export class CaseActionForm {
  private readonly announcer = inject(Announcer);
  readonly record = input.required<Case>();
  readonly action = input.required<CaseAction>();
  /** What the same message can do as well, with a button of its own: answer and close. */
  readonly closing = input<CaseAction | null>(null);
  /** Below the conversation, where there is nothing to cancel. */
  readonly inline = input(false, { transform: booleanAttribute });
  readonly staff = input(false, { transform: booleanAttribute });
  readonly send = input.required<(id: string, change: CaseChange) => Promise<Case>>();
  readonly updated = output<Case>();
  readonly cancelled = output<void>();
  readonly reload = output<void>();
  readonly login = output<void>();
  /** Whether a request is on its way or its outcome unknown: nothing else may be started. */
  readonly locked = output<boolean>();

  protected readonly form = `case-action-${++nextForm}`;
  protected readonly targetKind = linkedSignal(() => this.record().verifiableKinds?.[0] ?? '');
  protected readonly targetId = signal('');
  protected readonly deadlines = computed(() =>
    this.record().actions.filter((id) => id.startsWith('deadline/'))
  );
  protected readonly duty = linkedSignal(() => this.deadlines()[0] ?? '');
  protected readonly deadline = signal('');
  protected readonly outcome = signal<CaseChange['removalOutcome']>(undefined);
  private readonly text = computed(() => this.action().text ?? '');
  protected readonly message = linkedSignal(() => this.text());
  protected readonly busy = signal(false);
  protected readonly pending = signal<CaseChange | null>(null);
  protected readonly failure = signal<'refresh' | 'sign-in' | 'retry' | 'invalid' | null>(null);
  protected readonly linking = computed(() => this.staff() && this.action().id === 'link-item');
  protected readonly scheduling = computed(
    () => this.staff() && this.action().id.startsWith('deadline/')
  );
  protected readonly earlier = computed(
    () => this.staff() && this.action().id === 'earlier-receipt'
  );
  protected readonly removing = computed(
    () => this.staff() && this.action().id === 'complete/removal'
  );
  protected readonly ready = computed(() => {
    const message = this.message().trim();
    return (
      !!this.pending() ||
      (!!message &&
        message.length <= 2000 &&
        (!this.removing() || !!this.outcome()) &&
        (!this.earlier() || Date.parse(this.deadline()) < Date.parse(this.record().receivedAt)) &&
        (!this.linking() || (!!this.targetKind() && !!this.targetId().trim())) &&
        (!this.scheduling() ||
          (this.deadlines().includes(this.duty()) && Number.isFinite(Date.parse(this.deadline())))))
    );
  });

  protected async submit(action = this.action()): Promise<void> {
    const { id, revision, actions } = this.record();
    if (
      this.busy() ||
      !this.ready() ||
      !actions.includes(this.pending()?.action ?? action.id) ||
      this.failure() === 'refresh' ||
      this.failure() === 'sign-in'
    )
      return;
    const change = this.pending() ?? {
      requestId: crypto.randomUUID(),
      action: this.scheduling() ? this.duty() : action.id,
      ...(this.removing() && { removalOutcome: this.outcome() }),
      ...((this.scheduling() || this.earlier()) && {
        deadline: new Date(this.deadline()).toISOString(),
      }),
      ...(this.linking() && {
        itemKind: this.targetKind(),
        itemId: this.targetId().trim().toLowerCase(),
      }),
      revision,
      message: this.message().trim(),
    };
    this.pending.set(change);
    this.busy.set(true);
    this.locked.emit(true);
    this.failure.set(null);
    try {
      const updated = await this.send()(id, change);
      if (updated.id !== id) throw new Error('Another case');
      this.pending.set(null);
      this.message.set('');
      this.announcer.announce($localize`Case updated.`);
      this.locked.emit(false);
      this.updated.emit(updated);
    } catch (error) {
      this.failure.set(kindOf(error));
      if (this.failure() === 'invalid') {
        this.pending.set(null);
        this.locked.emit(false);
      }
    } finally {
      this.busy.set(false);
    }
  }
}

function kindOf(error: unknown): 'refresh' | 'sign-in' | 'retry' | 'invalid' {
  const { status, error: problem } =
    error instanceof HttpErrorResponse ? error : { status: 0, error: null };
  if (status === 401 || (status === 403 && problem?.code === 'recent-sign-in-required'))
    return 'sign-in';
  if ([403, 404, 409].includes(status)) return 'refresh';
  return [400, 413, 422].includes(status) ? 'invalid' : 'retry';
}
