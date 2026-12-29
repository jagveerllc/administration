import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Case, CaseAction, CaseChange, kindName } from './case';

@Component({
  selector: 'app-thread',
  imports: [FormsModule, DatePipe],
  templateUrl: './thread.html',
  host: { class: 'block min-w-0' },
})
export class Thread {
  readonly record = input.required<Case>();
  readonly actions = input.required<CaseAction[]>();
  readonly staff = input(false);
  readonly send = input.required<(id: string, command: CaseChange) => Promise<Case>>();
  readonly updated = output<Case>();
  readonly reload = output<void>();
  readonly login = output<void>();
  readonly saving = output<boolean>();

  protected readonly kindName = kindName;
  protected readonly options = computed(() =>
    this.actions().filter((a) => this.record().actions.includes(a.id))
  );
  protected readonly messages = computed(() =>
    this.record().messages.filter(
      (m) =>
        m.author === 'operator' ||
        m.author === 'applicant' ||
        (this.staff() && m.author === 'internal')
    )
  );
  protected readonly targetKind = signal('');
  protected readonly targetId = signal('');
  protected readonly duty = signal('');
  protected readonly deadline = signal('');
  protected readonly deadlines = computed(() =>
    this.record().actions.filter((id) => id.startsWith('deadline/'))
  );
  protected readonly action = signal<CaseAction | null>(null);
  protected readonly message = signal('');
  protected readonly busy = signal(false);
  protected readonly pending = signal<CaseChange | null>(null);
  protected readonly failure = signal<'refresh' | 'sign-in' | 'retry' | 'invalid' | null>(null);
  protected readonly saved = signal(false);

  protected choose(action: CaseAction | null) {
    if (this.busy() || this.pending()) return;
    this.action.set(action);
    this.targetKind.set(this.record().verifiableKinds?.[0] ?? '');
    this.targetId.set('');
    this.deadline.set('');
    this.duty.set(this.deadlines()[0] ?? '');
    this.message.set('');
    this.saved.set(false);
    this.failure.set(null);
  }

  protected async submit() {
    const { id, revision } = this.record();
    const action = this.action();
    const message = this.message().trim();
    if (
      !action ||
      !this.options().includes(action) ||
      !message ||
      message.length > 2000 ||
      this.busy() ||
      this.failure() === 'refresh' ||
      this.failure() === 'sign-in'
    )
      return;
    const linking = this.staff() && action.id === 'link-item';
    const scheduling = this.staff() && action.id.startsWith('deadline/');
    const due = new Date(this.deadline());
    if (
      !this.pending() &&
      ((scheduling &&
        (!this.deadlines().includes(this.duty()) || !Number.isFinite(due.getTime()))) ||
        (linking && (!this.targetKind() || !this.targetId().trim())))
    )
      return;
    const command = this.pending() ?? {
      requestId: crypto.randomUUID(),
      action: scheduling ? this.duty() : action.id,
      ...(scheduling ? { deadline: due.toISOString() } : {}),
      ...(linking
        ? { itemKind: this.targetKind(), itemId: this.targetId().trim().toLowerCase() }
        : {}),
      revision,
      message,
    };
    this.pending.set(command);
    this.busy.set(true);
    this.saving.emit(true);
    this.failure.set(null);
    try {
      const updated = await this.send()(id, command);
      if (updated.id !== id) throw new Error();
      this.pending.set(null);
      this.action.set(null);
      this.message.set('');
      this.saved.set(true);
      this.updated.emit(updated);
    } catch (error) {
      const status = error instanceof HttpErrorResponse ? error.status : 0;
      if (
        status === 401 ||
        (error instanceof HttpErrorResponse &&
          status === 403 &&
          error.error?.code === 'recent-sign-in-required')
      ) {
        this.failure.set('sign-in');
      } else if ([403, 404, 409].includes(status)) {
        this.failure.set('refresh');
      } else if ([400, 413, 422].includes(status)) {
        this.failure.set('invalid');
        this.pending.set(null);
      } else {
        this.failure.set('retry');
      }
    } finally {
      this.busy.set(false);
      this.saving.emit(false);
    }
  }
}
