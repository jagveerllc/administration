import { HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, Injectable, InjectionToken, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  type AuthProvider,
  type AuthUser,
  type LogoutOptions,
  safeReturnUrl,
} from '@jagveerllc/platform/auth';
import { PLATFORM_CONFIG } from '@jagveerllc/platform/config';
import { type User, UserManager, WebStorageStateStore } from 'oidc-client-ts';

/** How one of the two sites signs people in. */
export interface SignIn {
  scope: string;
  /** The authentication level that the identity provider has to reach. */
  acr?: string;
  /** Ask for the password at each sign-in, even with a session at the identity provider. */
  fresh?: boolean;
  /** Where somebody goes who signed in on this page. Default: back to it. */
  next?: (page: string) => string;
  /** What to call a person whose token has no name. */
  nameless: string;
  /** What to say when the session ends by itself. */
  expired: string;
}

export const SIGN_IN = new InjectionToken<SignIn>('SIGN_IN');
/** The address the page was opened with. `startSite()` takes its query out of the address bar. */
export const OPENED = new InjectionToken<URL>('OPENED');

/** What a request with somebody's data never does: get cached, carry cookies, follow a redirect or name this page. */
export const privateRequest = {
  cache: 'no-store',
  credentials: 'omit',
  redirect: 'error',
  referrerPolicy: 'no-referrer',
  timeout: 30_000,
} as const;

/** HTTPS, or a local identity provider for a page that is local itself. */
export function safeAuthority(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  const local = (host: string) => ['localhost', '127.0.0.1', '[::1]'].includes(host);
  return (
    !url.username &&
    !url.password &&
    !value.includes('?') &&
    !value.includes('#') &&
    (url.protocol === 'https:' ||
      (url.protocol === 'http:' && local(url.hostname) && local(location.hostname)))
  );
}

export function userManager(authority: string, clientId: string, signIn: SignIn): UserManager {
  const root = location.origin + '/';
  return new UserManager({
    authority,
    client_id: clientId,
    acr_values: signIn.acr,
    redirect_uri: root,
    post_logout_redirect_uri: root,
    response_type: 'code',
    scope: signIn.scope,
    disablePKCE: false,
    loadUserInfo: false,
    automaticSilentRenew: false,
    monitorSession: false,
    accessTokenExpiringNotificationTimeInSeconds: 30,
    // A sign-in belongs to its tab. The session is for all tabs, and for the next visit.
    stateStore: new WebStorageStateStore({ store: sessionStorage, prefix: 'signin.' }),
    userStore: new WebStorageStateStore({ store: localStorage }),
  });
}

/** How long to wait before each new attempt to renew a session, while the identity provider can't be reached. */
export const RETRIES = [500, 1000, 2000];

/**
 * Who is signed in on this site. The browser keeps the session, as in the apps: a reload, another tab and the next visit
 * find it, until somebody signs out or the identity provider ends it. Only that provider's refusal does: a page that is
 * offline, or a computer that slept, renews the session when it can.
 *
 * Not the apps' own provider, which can neither ask for an authentication level nor come back to `/`.
 */
@Injectable({ providedIn: 'root' })
export class Session implements AuthProvider {
  private readonly router = inject(Router);
  private readonly opened = inject(OPENED);
  private readonly options = inject(SIGN_IN);
  private readonly manager: UserManager;
  private readonly current = signal<User | null>(null);
  private started?: Promise<void>;
  private renewal?: Promise<boolean>;

  readonly loading = signal(true);
  /** While the browser is on its way to the identity provider. */
  readonly leaving = signal(false);
  /** Why there is no session, for the page that offers to sign in. */
  readonly issue = signal('');
  readonly isAuthenticated = computed(() => this.current() !== null);
  readonly user = computed<AuthUser | null>(() => {
    const profile = this.current()?.profile;
    return profile
      ? {
          sub: profile.sub,
          name: profile.name || profile.preferred_username || this.options.nameless,
          email: null,
          picture: null,
        }
      : null;
  });

  constructor() {
    const { authority, clientId } = inject(PLATFORM_CONFIG).signIn;
    this.manager = userManager(authority, clientId, this.options);
    this.manager.events.addAccessTokenExpiring(() => {
      if (this.current()?.refresh_token) void this.refreshToken();
    });
    this.manager.events.addAccessTokenExpired(() => {
      const user = this.current();
      if (user && !user.refresh_token) this.expire();
    });
    const key = `oidc.user:${authority}:${clientId}`;
    const changed = (event: StorageEvent) => {
      if (event.key === key || event.key === null) void this.follow();
    };
    addEventListener('storage', changed);
    inject(DestroyRef).onDestroy(() => removeEventListener('storage', changed));
  }

  init(): Promise<void> {
    return (this.started ??= this.start());
  }

  private async start(): Promise<void> {
    const answer = this.opened.searchParams;
    try {
      if (answer.has('code') || answer.has('error')) await this.finish();
    } catch {
      this.issue.set($localize`Sign-in could not be completed. Try again.`);
    }
    // Somebody who gave up signing in once more is still signed in.
    if (!this.current()) await this.resume();
    this.loading.set(false);
  }

  private async finish(): Promise<void> {
    const user = await this.alone(() => this.manager.signinRedirectCallback(this.opened.href));
    if (!usable(user)) {
      await this.manager.removeUser();
      throw new Error('No session');
    }
    const { returnUrl } = (user.state ?? {}) as { returnUrl?: string };
    const page = safeReturnUrl(returnUrl);
    await this.router.navigateByUrl(this.options.next?.(page) ?? page, { replaceUrl: true });
    this.current.set(user);
  }

  /** Takes up the session that the browser kept. */
  private async resume(): Promise<void> {
    const kept = await this.stored();
    if (!kept) return;
    if (usable(kept)) this.current.set(kept);
    else if (!(await this.renew(kept)) && (await this.stored()))
      this.issue.set(
        $localize`Could not reach the sign-in service. Check the connection and reload this page.`
      );
  }

  /** The browser brought this page back as somebody left it, perhaps to sign out. */
  returned(): Promise<void> {
    this.leaving.set(false);
    return this.follow();
  }

  /** Looks again at the session that all tabs share. A page never shows one person's data to another. */
  private async follow(): Promise<void> {
    const before = this.current();
    const kept = await this.stored();
    if (this.current() !== before) return;
    if (before && kept?.profile.sub !== before.profile.sub) this.end();
    else if (usable(kept)) {
      this.issue.set('');
      this.current.set(kept);
    }
  }

  private stored(): Promise<User | null> {
    return this.manager.getUser().catch(() => null);
  }

  async login(returnUrl: string): Promise<void> {
    if (this.leaving()) return;
    this.leaving.set(true);
    this.issue.set('');
    try {
      await this.manager.signinRedirect({
        ...(this.options.fresh && { prompt: 'login', max_age: 0 }),
        nonce: crypto.randomUUID(),
        state: { returnUrl },
      });
    } catch (error) {
      this.leaving.set(false);
      // Whoever is signed in is on a page of theirs, which doesn't show the issue. The app tells them.
      if (this.isAuthenticated()) throw error;
      this.issue.set(
        $localize`Could not open the sign-in page. Check the connection and try again.`
      );
    }
  }

  async logout({ endSession = true }: LogoutOptions = {}): Promise<void> {
    const hint = this.current()?.id_token;
    this.leaving.set(endSession);
    this.current.set(null);
    // Once more after a renewal that was under way, which brings the session back.
    await this.alone(async () => {
      await this.manager.removeUser();
      this.current.set(null);
    });
    if (!endSession) return;
    try {
      await this.manager.signoutRedirect({ id_token_hint: hint });
    } catch {
      this.leaving.set(false);
      this.issue.set(
        $localize`You are signed out here. Sign out at your identity provider too, to close the remaining session.`
      );
    }
  }

  /**
   * Sends a request in the person's name. One that the server refuses to take from anybody goes out again with a renewed
   * session. Throws when there is none.
   */
  async request<T>(send: (headers: { Authorization: string }) => Promise<T>): Promise<T> {
    const refused = (error: unknown) => error instanceof HttpErrorResponse && error.status === 401;
    try {
      return await send(await this.authorization());
    } catch (error) {
      if (!refused(error) || !(await this.refreshToken())) throw error;
    }
    try {
      return await send(await this.authorization());
    } catch (error) {
      if (refused(error)) this.expire();
      throw error;
    }
  }

  private async authorization(): Promise<{ Authorization: string }> {
    const token = await this.getAccessToken();
    if (!token) throw new Error('No session');
    return { Authorization: 'Bearer ' + token };
  }

  async getAccessToken(): Promise<string | null> {
    if (this.current()?.expired) await this.refreshToken();
    const user = this.current();
    return user && !user.expired ? user.access_token : null;
  }

  tokenReplaced(token: string): Promise<boolean> {
    return Promise.resolve(this.current()?.access_token !== token);
  }

  /** Forgets the person at once, in every tab. What the pages show of theirs goes with it. */
  expire(): void {
    this.end();
    void this.manager.removeUser();
  }

  private end(): void {
    if (this.current()) this.issue.set(this.options.expired);
    this.current.set(null);
  }

  refreshToken(): Promise<boolean> {
    const user = this.current();
    return user ? this.renew(user) : Promise.resolve(false);
  }

  /** One renewal at a time: a refresh token works once. */
  private renew(previous: User): Promise<boolean> {
    return (this.renewal ??= this.alone(() => this.renewed(previous)).finally(
      () => (this.renewal = undefined)
    ));
  }

  /** Does something to the session while no other tab does. */
  private alone<T>(work: () => Promise<T>): Promise<T> {
    const locks = navigator.locks as LockManager | undefined;
    return locks ? (locks.request('session', work) as Promise<T>) : work();
  }

  private async renewed(previous: User): Promise<boolean> {
    for (let attempt = 0; ; attempt++) {
      const kept = await this.stored();
      // Somebody signed out, or in as another person, while this waited.
      if (kept?.profile.sub !== previous.profile.sub) {
        this.end();
        return false;
      }
      // Another tab was first.
      if (usable(kept) && kept.access_token !== previous.access_token) {
        this.current.set(kept);
        return true;
      }
      if (!kept.refresh_token) {
        this.expire();
        return false;
      }
      try {
        const user = await this.manager.signinSilent();
        if (!usable(user) || user.profile.sub !== previous.profile.sub)
          throw Object.assign(new Error('Another session'), { error: 'invalid_grant' });
        this.current.set(user);
        return true;
      } catch (error) {
        if (
          ['invalid_grant', 'login_required'].includes((error as { error?: string }).error ?? '')
        ) {
          this.expire();
          return false;
        }
        if (attempt === RETRIES.length) return false;
        await new Promise((resolve) => setTimeout(resolve, RETRIES[attempt]));
      }
    }
  }
}

function usable(user: User | null): user is User {
  return !!user?.access_token && !!user.profile.sub && !!user.expires_at && !user.expired;
}
