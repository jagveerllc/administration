import { Component, computed, inject } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '@jagveerllc/platform/auth';
import { AppLogo, PLATFORM_CONFIG } from '@jagveerllc/platform/config';
import { AppShell, InstanceFooter, type NavItem } from '@jagveerllc/platform/shell';
import { Session } from '../../../shared/session';
import { Cases } from '../core/cases';
import { Services } from '../core/services';
import type { Settings } from '../settings';

/** The frame around every page of a signed-in operator. What it provides is gone with the session. */
@Component({
  selector: 'app-signed-in',
  imports: [AppShell],
  providers: [Services, Cases],
  template: `<app-shell [nav]="nav()" homeLink="/" />`,
})
class SignedIn {
  private readonly services = inject(Services);
  private readonly settings = inject(PLATFORM_CONFIG).settings as Settings;

  protected readonly nav = computed<NavItem[]>(() => [
    { label: $localize`Overview`, link: '/', key: 'overview', exact: true },
    ...(this.settings.casesEnabled ? [{ label: $localize`Cases`, link: '/cases' }] : []),
    ...this.services.list().map(({ id, name }) => ({
      label: name,
      link: ['/services', id],
      badge: parseInt(this.services.number(id)) || 0,
      badgeLabel: $localize`waiting for you`,
    })),
  ]);
}

/** Every page of the console: for a signed-in operator in the frame, for anybody else the way to sign in. */
@Component({
  selector: 'app-frame',
  imports: [AppLogo, InstanceFooter, SignedIn],
  template: `
    @if (session.isAuthenticated()) {
      <app-signed-in />
    } @else {
      <div
        class="flex min-h-screen flex-col items-center justify-center bg-[radial-gradient(ellipse_60%_45%_at_50%_0%,var(--color-accent-soft),transparent)] px-4 py-16"
      >
        <main id="main-content" tabindex="-1" class="w-full max-w-sm">
          <div class="card p-8 text-center">
            <app-logo class="mx-auto size-11" />
            <h1 class="mt-5 font-display text-xl font-semibold text-fg" i18n>
              Sign in to {{ app.name }}
            </h1>
            <p class="mt-2 text-sm text-fg-2" i18n>
              For operators. Review reports and manage the services assigned to you.
            </p>
            @if (session.issue(); as issue) {
              <p class="notice notice-danger mt-5 text-left" role="alert">{{ issue }}</p>
            }
            <button
              type="button"
              class="btn btn-primary btn-lg mt-8 w-full"
              [disabled]="waiting()"
              (click)="signIn()"
              data-testid="sign-in"
            >
              @if (waiting()) {
                <span class="spinner spinner-sm" aria-hidden="true"></span>
                <ng-container i18n>Connecting…</ng-container>
              } @else {
                <ng-container i18n>Sign in</ng-container>
              }
            </button>
          </div>
        </main>
        <footer
          class="mt-8 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-fg-3"
        >
          <app-instance-footer />
        </footer>
      </div>
    }
  `,
  host: { '(window:pageshow)': 'resumed($event)' },
})
export class Frame {
  protected readonly session = inject(Session);
  protected readonly app = inject(PLATFORM_CONFIG).app;
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  protected readonly waiting = computed(() => this.session.loading() || this.session.leaving());

  protected signIn(): void {
    void this.auth.login(this.router.url);
  }

  // Back and forward can bring back a whole frozen page, also after signing out.
  protected resumed(event: PageTransitionEvent): void {
    if (event.persisted) void this.session.returned();
  }
}
