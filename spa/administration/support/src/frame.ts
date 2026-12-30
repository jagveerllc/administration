import { Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import { AppShell, type NavItem } from '@jagveerllc/platform/shell';
import { Session } from '../../shared/session';
import { Requests } from './requests';
import { supportSettings } from './settings';

/** The frame around every page. It works the same with and without an account. */
@Component({
  selector: 'app-frame',
  imports: [AppShell],
  template: `
    <app-shell [nav]="nav" homeLink="/" [offerSignIn]="settings.members">
      @if (!session.isAuthenticated() && session.issue(); as issue) {
        <div pageNotice class="mx-auto w-full max-w-6xl px-4 pt-4 sm:px-6">
          <p class="notice notice-warning" role="alert">{{ issue }}</p>
        </div>
      }
      <aside
        class="px-4 pb-8 text-center text-sm text-fg-3"
        aria-label="Contact by email"
        i18n-aria-label
      >
        <ng-container i18n>Prefer email?</ng-container>&ngsp;
        <a class="link wrap-anywhere" [href]="'mailto:' + settings.fallbackEmail">{{
          settings.fallbackEmail
        }}</a>
      </aside>
    </app-shell>
  `,
  host: { '(window:pageshow)': 'resumed($event)' },
})
export class Frame {
  protected readonly session = inject(Session);
  private readonly requests = inject(Requests);
  private readonly router = inject(Router);
  protected readonly settings = supportSettings();
  protected readonly nav: NavItem[] = [
    { label: $localize`Topics`, link: '/', key: 'topics', exact: true },
    { label: $localize`Track a request`, link: '/track' },
    ...(this.settings.members ? [{ label: $localize`My requests`, link: '/requests' }] : []),
  ];

  // Back and forward can bring back a whole frozen page, with what somebody wrote and their key.
  protected resumed(event: PageTransitionEvent): void {
    if (!event.persisted) return;
    this.requests.opened.set(null);
    void this.session.returned();
    void this.router.navigateByUrl('/');
  }
}
