import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '@jagveerllc/platform/auth';
import { errorMessage } from '@jagveerllc/platform/http';
import { PageTitle } from '@jagveerllc/platform/shell';
import {
  Dialog,
  LoadErrorComponent,
  TabDirective,
  TabListDirective,
} from '@jagveerllc/platform/ui';
import {
  type Case,
  type CaseAction,
  type CaseChange,
  caseName,
  statusOf,
} from '../../../shared/case';
import { CaseActionForm } from '../../../shared/case-action';
import { Conversation } from '../../../shared/conversation';
import { Cases, type Copy, type StaffCase, pastDue } from '../core/cases';
import { placed } from './case-actions';

/**
 * One case. The conversation, with the answer below it, is on the left. What decides and what the law asks for are in cards
 * of their own beside it, each with its own buttons. What is seldom needed is folded away.
 */
@Component({
  selector: 'app-case',
  imports: [
    CaseActionForm,
    Conversation,
    DatePipe,
    Dialog,
    LoadErrorComponent,
    NgTemplateOutlet,
    RouterLink,
    TabDirective,
    TabListDirective,
  ],
  templateUrl: './case.html',
  host: { class: 'page' },
})
export class CasePage {
  protected readonly cases = inject(Cases);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly title = inject(PageTitle);
  private readonly lifecycle = inject(DestroyRef);
  /** From the address. */
  readonly id = input.required<string>();

  protected readonly caseName = caseName;
  protected readonly statusOf = statusOf;
  protected readonly pastDue = pastDue;
  protected readonly item = signal<StaffCase | null>(null);
  protected readonly loading = signal(false);
  protected readonly issue = signal('');
  protected readonly copies = signal<Copy[] | null>(null);
  protected readonly copyIssue = signal('');
  protected readonly copying = signal(false);
  protected readonly actions = computed(() => placed(this.item()));
  /** The messages that can be written: to the person, or for the review team. */
  protected readonly messages = computed(() => {
    const { reply, close, note } = this.actions();
    return [
      ...reply.map((action) => ({ action, closing: close[0] ?? null, tab: $localize`Reply` })),
      ...note.map((action) => ({ action, closing: null, tab: $localize`Private note` })),
    ];
  });
  private readonly wanted = signal('reply');
  protected readonly writing = computed(
    () =>
      (this.messages().find(({ action }) => action.id === this.wanted()) ?? this.messages()[0])
        ?.action.id
  );
  protected readonly action = signal<CaseAction | null>(null);
  /** A change is on its way or its outcome unknown: nothing else may start. */
  protected readonly locked = signal(false);
  private revision = 0;

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  protected async load(): Promise<void> {
    const revision = ++this.revision;
    this.item.set(null);
    this.copies.set(null);
    this.copyIssue.set('');
    this.copying.set(false);
    this.action.set(null);
    this.locked.set(false);
    this.issue.set('');
    this.loading.set(true);
    try {
      const item = await this.cases.read(this.id());
      if (revision !== this.revision || this.lifecycle.destroyed) return;
      this.item.set(item);
      this.title.set(caseName(item.kind));
    } catch (error) {
      if (revision !== this.revision) return;
      this.issue.set(
        error instanceof HttpErrorResponse && error.status !== 404
          ? errorMessage(error)
          : $localize`It doesn’t exist, or it isn’t in one of your queues.`
      );
    } finally {
      if (revision === this.revision) this.loading.set(false);
    }
  }

  /** Only when asked for: a report can be private or hard to look at, and that it was opened is recorded. */
  protected async showCopies(id: string): Promise<void> {
    if (this.copying()) return;
    const revision = this.revision;
    this.copyIssue.set('');
    this.copying.set(true);
    try {
      const copies = await this.cases.copies(id);
      if (revision === this.revision && !this.lifecycle.destroyed) this.copies.set(copies);
    } catch {
      if (revision === this.revision)
        this.copyIssue.set($localize`Could not load what was reported. Try again.`);
    } finally {
      if (revision === this.revision) this.copying.set(false);
    }
  }

  protected pictures({ copy }: Copy): string[] {
    return [
      ...(copy.images ?? []).map((image) => `data:${image.type};base64,${image.data}`),
      ...(copy.screenshot ? ['data:image/jpeg;base64,' + copy.screenshot] : []),
    ];
  }

  protected write(id: string): void {
    if (!this.locked()) this.wanted.set(id);
  }

  protected readonly send = async (id: string, change: CaseChange): Promise<Case> => {
    if (id !== this.item()?.id || !this.item()?.actions.includes(change.action))
      throw new Error('Not an action of this case');
    return this.cases.act(id, change);
  };

  protected update(record: Case): void {
    this.item.set(record as StaffCase);
    this.action.set(null);
  }

  protected signIn(): void {
    void this.auth.login(this.router.url);
  }
}
