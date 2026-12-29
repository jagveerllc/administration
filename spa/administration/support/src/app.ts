import {
  Component,
  signal,
  inject,
  effect,
  afterNextRender,
  Injector,
  viewChild,
  ElementRef,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { CopyField } from '@jagveerllc/platform/ui';
import {
  Case,
  CaseAction,
  CaseChange,
  caseId,
  kinds,
  kindName,
  serviceName,
} from '../../shared/case';
import { Thread } from '../../shared/thread';
import { ServiceApi, Intake, newKey } from './service';

type View = 'home' | 'create' | 'find' | 'history' | 'case';

@Component({
  selector: 'app-root',
  imports: [FormsModule, DatePipe, Thread, CopyField],
  templateUrl: './app.html',
  host: { class: 'flex min-h-dvh flex-col', '(window:pageshow)': 'resume($event)' },
})
export class SupportApp {
  protected readonly api = inject(ServiceApi);
  protected readonly fallback = document.documentElement.dataset['fallback'];
  private readonly injector = inject(Injector);
  private readonly main = viewChild<ElementRef<HTMLElement>>('main');
  protected readonly kinds = kinds;
  protected readonly kindName = kindName;
  protected readonly serviceName = serviceName;
  protected readonly actions: CaseAction[] = [
    {
      id: 'reply',
      name: $localize`Reply`,
      hint: $localize`Share an update with the support team. Leave out passwords and private images.`,
    },
    {
      id: 'correct-contact',
      name: $localize`Correct email`,
      hint: $localize`Enter only your new email address. This does not change your account or verify your identity.`,
    },
    {
      id: 'withdraw',
      name: $localize`Withdraw request`,
      hint: $localize`Confirm why you are withdrawing this privacy request. Withdrawal closes it and preserves the record.`,
    },
    {
      id: 'appeal',
      name: $localize`Appeal`,
      hint: $localize`Explain why the decision should change. You can submit one appeal, so include all relevant details.`,
    },
  ];
  protected readonly view = signal<View>('home');
  protected readonly loading = signal(true);
  protected readonly busy = signal(false);
  protected readonly problem = signal('');
  protected readonly cases = signal<Case[]>([]);
  protected readonly cursor = signal<string | null>(null);
  protected readonly selected = signal<Case | null>(null);
  protected readonly kind = signal('');
  protected readonly instance = signal('');
  protected readonly reference = signal('');
  protected readonly details = signal('');
  protected readonly representative = signal(false);
  protected readonly contact = signal('');
  protected readonly additional = signal<string[]>([]);
  protected readonly id = signal('');
  protected readonly key = signal('');
  protected readonly receipt = signal(false);
  protected readonly pending = signal<Intake | null>(null);
  private wasMember = false;
  private prefill?: { kind: string; instance: string; reference: string };
  private epoch = 0;

  constructor() {
    effect(() => {
      const member = this.api.member();
      if (this.wasMember && !member) {
        this.clear();
        this.problem.set($localize`This session ended. Sign in to see your requests again.`);
      }
      this.wasMember = member;
    });
    void this.start();
  }

  protected resume(event: PageTransitionEvent) {
    if (event.persisted) {
      this.clear();
      this.api.expire();
    }
  }

  protected async start() {
    const url = new URL(location.href);
    if (url.search || url.hash) history.replaceState(null, '', '/');
    this.loading.set(true);
    this.problem.set('');
    try {
      await this.api.start(url);
      const instances = this.api.config()!.instances;
      const kind = url.searchParams.get('kind') ?? '';
      const instance =
        instances.find((i) => i.id === url.searchParams.get('instance'))?.id ??
        instances.find((i) => i.id === 'general')?.id ??
        instances[0].id;
      this.prefill = {
        instance,
        kind,
        reference: (url.searchParams.get('reference') ?? '').slice(0, 500),
      };
      if (this.api.member()) await this.history();
      else if (kinds.some((k) => k.id === kind)) this.begin(kind);
    } catch {
      this.problem.set(
        this.api.config()
          ? $localize`Sign-in was unsuccessful. Try again or submit a request without an account.`
          : $localize`We couldn’t load the support form.`
      );
    } finally {
      this.loading.set(false);
    }
  }

  protected async account(logout = false) {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      if (logout) {
        this.clear();
        await this.api.logout();
      } else await this.api.login();
    } catch {
      this.problem.set(
        logout
          ? $localize`Signed out here. Sign out of the account provider to close the remaining session.`
          : $localize`Couldn’t start sign-in. Try again or use the form as a guest.`
      );
    } finally {
      this.busy.set(false);
    }
  }

  private clear() {
    ++this.epoch;
    this.busy.set(false);
    this.prefill = undefined;
    this.home();
  }

  protected home(to: View = 'home') {
    if (this.busy()) return;
    ++this.epoch;
    this.cases.set([]);
    this.cursor.set(null);
    this.key.set('');
    this.id.set('');
    this.selected.set(null);
    this.receipt.set(false);
    this.reference.set('');
    this.details.set('');
    this.contact.set('');
    this.additional.set([]);
    this.representative.set(false);
    this.pending.set(null);
    this.go(to);
  }

  private go(to: View) {
    this.problem.set('');
    this.view.set(to);
    afterNextRender(
      () => {
        this.main()?.nativeElement.focus();
        window.scrollTo(0, 0);
      },
      { injector: this.injector }
    );
  }

  protected begin(kind: string) {
    this.home('create');
    this.kind.set(kind);
    const services = this.api.config()!.instances;
    this.instance.set(
      this.prefill?.instance ?? services.find((i) => i.id === 'general')?.id ?? services[0].id
    );
    this.reference.set(this.prefill?.reference ?? '');
    this.prefill = undefined;
  }

  protected toggle(kind: string) {
    this.additional.update((items) =>
      items.includes(kind) ? items.filter((k) => k !== kind) : [...items, kind]
    );
  }

  protected async submit() {
    if (this.busy() || !this.details().trim()) return;
    const epoch = this.epoch;
    const request = this.pending() ?? {
      kind: this.kind(),
      instance: this.instance(),
      reference: this.reference().trim(),
      contact: this.contact().trim() || null,
      representative: this.representative(),
      details: this.details().trim(),
      categories: [...this.additional()],
      requestId: crypto.randomUUID(),
      accessKey: newKey(),
    };
    this.problem.set('');
    this.pending.set(request);
    this.busy.set(true);
    try {
      const record = await this.api.create(request);
      if (this.epoch !== epoch) return;
      if (!caseId(record.id)) throw new Error();
      this.selected.set(record);
      this.id.set(record.id);
      this.key.set(this.api.member() ? '' : request.accessKey);
      this.receipt.set(true);
      this.pending.set(null);
      this.details.set('');
      this.contact.set('');
      this.go('case');
    } catch (error) {
      if (this.epoch !== epoch) return;
      if (error instanceof HttpErrorResponse && [400, 403, 404, 413, 422].includes(error.status)) {
        this.pending.set(null);
        this.problem.set($localize`Check your service, email and description before trying again.`);
      } else {
        this.problem.set(
          $localize`We couldn't confirm delivery. Retry this same request or use the support email below.`
        );
      }
    } finally {
      if (this.epoch === epoch) this.busy.set(false);
    }
  }

  protected async history(append = false) {
    if (this.busy() || !this.api.member()) return;
    if (!append) this.home('history');
    this.problem.set('');
    const epoch = this.epoch;
    this.busy.set(true);
    try {
      const cursor = this.cursor();
      const history = await this.api.history(cursor ?? undefined);
      if (this.epoch === epoch) {
        this.cases.update((items) => [
          ...items,
          ...history.items.filter((i) => !items.some((other) => other.id === i.id)),
        ]);
        this.cursor.set(
          history.nextCursor && history.nextCursor !== cursor ? history.nextCursor : null
        );
      }
    } catch {
      this.problem.set(
        $localize`We couldn’t load your requests. Sign in again or use your private key.`
      );
    } finally {
      if (this.epoch === epoch) this.busy.set(false);
    }
  }

  protected async open(id: string, key?: string) {
    if (this.busy()) return;
    const epoch = this.epoch;
    this.problem.set('');
    this.selected.set(null);
    this.busy.set(true);
    try {
      const record = await this.api.find(id.trim(), key?.trim() || undefined);
      if (this.epoch !== epoch) return;
      this.selected.set(record);
      this.id.set(record.id);
      this.key.set(key?.trim() ?? '');
      this.go('case');
    } catch {
      if (this.epoch !== epoch) return;
      this.problem.set(
        $localize`We couldn’t open this request. Check your case ID and private key or try again.`
      );
      if (this.view() === 'case') this.view.set('find');
    } finally {
      if (this.epoch === epoch) this.busy.set(false);
    }
  }

  protected async download() {
    const selected = this.selected();
    if (!selected || this.busy()) return;
    const epoch = this.epoch;
    this.busy.set(true);
    this.problem.set('');
    try {
      // Recheck access, including current Team ownership, before producing a portable copy.
      const item = await this.api.find(selected.id, this.key() || undefined);
      if (this.epoch !== epoch || this.selected()?.id !== item.id) return;
      const { id, instance, kind, status, reference, receivedAt } = item;
      const messages = item.messages
        .filter((m) => ['operator', 'applicant'].includes(m.author))
        .map(({ author, message, at }) => ({ author, message, at }));
      const data = JSON.stringify(
        { id, instance, kind, status, reference, receivedAt, messages },
        null,
        2
      );
      const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'support-' + id + '.json';
        link.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      if (this.epoch === epoch)
        this.problem.set(
          $localize`Access could not be confirmed. Reload this request before downloading.`
        );
    } finally {
      if (this.epoch === epoch) this.busy.set(false);
    }
  }

  protected readonly send = (id: string, change: CaseChange) => {
    if (id !== this.selected()?.id || !this.actions.some((action) => action.id === change.action))
      throw new Error();
    return this.api.find(id, this.key() || undefined, change);
  };
}
