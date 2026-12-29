import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '@jagveerllc/platform/auth';
import { PageTitle } from '@jagveerllc/platform/shell';
import { CopyField, Dialog, LoadErrorComponent, saveBlob } from '@jagveerllc/platform/ui';
import {
  type Case,
  type CaseAction,
  type CaseChange,
  caseName,
  serviceName,
  statusOf,
} from '../../shared/case';
import { CaseActionForm } from '../../shared/case-action';
import { Conversation } from '../../shared/conversation';
import { Requests } from './requests';
import { supportSettings } from './settings';

const reply: CaseAction = {
  id: 'reply',
  name: $localize`Send reply`,
  label: $localize`Reply to the support team`,
  hint: $localize`Leave out passwords and private images.`,
};

const others: CaseAction[] = [
  {
    id: 'appeal',
    name: $localize`Appeal`,
    hint: $localize`Explain why the decision should change. You can submit one appeal, so include all relevant details.`,
  },
  {
    id: 'correct-contact',
    name: $localize`Correct email`,
    label: $localize`New email address`,
    hint: $localize`Enter only your new email address. This does not change your account or verify your identity.`,
  },
  {
    id: 'withdraw',
    name: $localize`Withdraw request`,
    hint: $localize`Confirm why you are withdrawing this privacy request. Withdrawal closes it and preserves the record.`,
    danger: true,
  },
];

/** One request, with what its sender may do. Leaving the page forgets it and its key. */
@Component({
  selector: 'app-request',
  imports: [CaseActionForm, Conversation, CopyField, Dialog, LoadErrorComponent, RouterLink],
  templateUrl: './request.html',
  host: { class: 'page max-w-5xl' },
})
export class RequestPage {
  private readonly requests = inject(Requests);
  private readonly auth = inject(AuthService);
  private readonly services = supportSettings().instances;
  protected readonly opened = this.requests.opened;
  protected readonly caseName = caseName;
  protected readonly statusOf = statusOf;
  protected readonly service = computed(() =>
    serviceName(this.services, this.opened()?.record.instance ?? '')
  );
  protected readonly reply = computed(() => (this.may(reply) ? reply : null));
  protected readonly actions = computed(() => others.filter((action) => this.may(action)));
  protected readonly action = signal<CaseAction | null>(null);
  protected readonly locked = signal(false);
  protected readonly busy = signal(false);
  /** It could not be read again. */
  protected readonly failed = signal(false);
  protected readonly downloadIssue = signal(false);

  constructor() {
    const title = inject(PageTitle);
    const router = inject(Router);
    effect(() => {
      const record = this.opened()?.record;
      if (record) title.set(caseName(record.kind));
      // It went with the session.
      else void router.navigateByUrl('/requests', { replaceUrl: true });
    });
    inject(DestroyRef).onDestroy(() => this.opened.set(null));
  }

  private may({ id }: CaseAction): boolean {
    return this.opened()?.record.actions.includes(id) ?? false;
  }

  protected readonly send = async (id: string, change: CaseChange): Promise<Case> => {
    const opened = this.opened();
    if (id !== opened?.record.id || !opened.record.actions.includes(change.action))
      throw new Error('Not an action of this request');
    return this.requests.find(id, opened.key, change);
  };

  protected update(record: Case): void {
    this.opened.update((opened) => opened && { ...opened, record });
    this.action.set(null);
  }

  protected async reload(): Promise<void> {
    const opened = this.opened();
    if (!opened || this.busy()) return;
    this.busy.set(true);
    this.action.set(null);
    this.locked.set(false);
    // Out of sight until it is known that the person may still read it.
    this.failed.set(true);
    try {
      this.update(await this.requests.find(opened.record.id, opened.key));
      this.failed.set(false);
    } catch {
      // The page says so.
    } finally {
      this.busy.set(false);
    }
  }

  protected async download(): Promise<void> {
    const opened = this.opened();
    if (!opened || this.busy()) return;
    this.busy.set(true);
    this.downloadIssue.set(false);
    try {
      // Whether the person may still read it, as an owner of the Team too, before it leaves this page.
      const record = await this.requests.find(opened.record.id, opened.key);
      if (this.opened()?.record.id !== record.id) return;
      const { id, instance, kind, status, reference, receivedAt } = record;
      const messages = record.messages
        .filter(({ author }) => author === 'operator' || author === 'applicant')
        .map(({ author, message, at }) => ({ author, message, at }));
      const text = JSON.stringify(
        { id, instance, kind, status, reference, receivedAt, messages },
        null,
        2
      );
      saveBlob(new Blob([text], { type: 'application/json' }), `support-${id}.json`);
    } catch {
      this.downloadIssue.set(true);
    } finally {
      this.busy.set(false);
    }
  }

  protected signIn(): void {
    void this.auth.login('/requests');
  }
}
