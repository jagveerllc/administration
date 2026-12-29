import { DatePipe } from '@angular/common';
import { Component, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '@jagveerllc/platform/auth';
import { LoadMore, pagedList } from '@jagveerllc/platform/lists';
import { LoadErrorComponent, ToastService } from '@jagveerllc/platform/ui';
import { type Case, caseName, serviceName, statusOf } from '../../shared/case';
import { Session } from '../../shared/session';
import { Requests } from './requests';
import { supportSettings } from './settings';

/** What a signed-in person sent, and the decisions about the workspaces they own. */
@Component({
  selector: 'app-my-requests',
  imports: [DatePipe, LoadErrorComponent, LoadMore],
  host: { class: 'page' },
  template: `
    <div class="page-header">
      <div>
        <h1 class="page-title" i18n>My requests</h1>
        <p class="page-subtitle" i18n>
          Your requests, and decisions about workspaces that you own now.
        </p>
      </div>
    </div>
    @if (session.loading()) {
      <p class="card flex items-center gap-3 text-sm text-fg-2" role="status">
        <span class="spinner spinner-sm" aria-hidden="true"></span>
        <ng-container i18n>Loading…</ng-container>
      </p>
    } @else if (!session.isAuthenticated()) {
      <div class="card empty-state">
        <h2 class="empty-title" i18n>Sign in to see your requests</h2>
        <p class="empty-text" i18n>
          A request that you sent as a guest opens with its case ID and private key.
        </p>
        <button
          type="button"
          class="btn btn-primary mt-5"
          [disabled]="session.leaving()"
          (click)="signIn()"
          i18n
        >
          Sign in to continue
        </button>
      </div>
    } @else if (list.error(); as detail) {
      <app-load-error
        message="Could not load your requests."
        i18n-message
        [detail]="detail"
        (retry)="list.load()"
      />
    } @else if (list.items().length) {
      <ul class="card-flush divide-y divide-line" #rows>
        @for (item of list.items(); track item.id) {
          <li>
            <button
              type="button"
              class="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3.5 text-left text-sm transition-colors hover:bg-surface-2"
              [disabled]="!!opening()"
              (click)="open(item)"
            >
              <span class="min-w-0">
                <span class="font-medium text-fg">{{ caseName(item.kind) }}</span>
                <span class="block text-fg-3">
                  {{ serviceName(services, item.instance) }} ·
                  {{ item.receivedAt | date: 'mediumDate' }}
                </span>
              </span>
              <span class="badge" [class]="statusOf(item.status).badge">{{
                statusOf(item.status).name
              }}</span>
            </button>
          </li>
        }
      </ul>
      <app-load-more [list]="list" [within]="rows" />
    } @else if (list.loading()) {
      <p class="card flex items-center gap-3 text-sm text-fg-2" role="status">
        <span class="spinner spinner-sm" aria-hidden="true"></span>
        <ng-container i18n>Loading your requests…</ng-container>
      </p>
    } @else {
      <div class="card empty-state" role="status">
        <h2 class="empty-title" i18n>No requests yet</h2>
        <p class="empty-text" i18n>
          What you send while you are signed in appears here. A decision opens by its case ID too.
        </p>
      </div>
    }
  `,
})
export class MyRequests {
  protected readonly session = inject(Session);
  private readonly auth = inject(AuthService);
  private readonly requests = inject(Requests);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  protected readonly services = supportSettings().instances;
  protected readonly caseName = caseName;
  protected readonly serviceName = serviceName;
  protected readonly statusOf = statusOf;
  protected readonly opening = signal('');
  protected readonly list = pagedList<Case>({
    fetch: (cursor) => this.requests.list(cursor),
    noun: [$localize`request`, $localize`requests`],
  });

  constructor() {
    effect(() => {
      const member = this.session.isAuthenticated();
      untracked(() => (member ? void this.list.load() : this.list.clear()));
    });
  }

  protected signIn(): void {
    void this.auth.login('/requests');
  }

  protected async open(item: Case): Promise<void> {
    if (this.opening()) return;
    this.opening.set(item.id);
    try {
      await this.requests.open(item.id);
      await this.router.navigateByUrl('/case');
    } catch {
      this.toast.error($localize`Could not open this request. Try again.`);
    } finally {
      this.opening.set('');
    }
  }
}
