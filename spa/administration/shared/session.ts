import { Injectable, InjectionToken, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  type AuthProvider,
  type AuthUser,
  type LogoutOptions,
  safeReturnUrl,
} from '@jagveerllc/platform/auth';
import { PLATFORM_CONFIG } from '@jagveerllc/platform/config';
import { InMemoryWebStorage, type User, UserManager, WebStorageStateStore } from 'oidc-client-ts';

/** How one of the two sites signs people in. */
export interface SignIn {
  scope: string;
  /** The authentication level that the identity provider has to reach. */
  acr?: string;
  /** Ask for the password each time, even with a session at the identity provider. */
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
    // Only the short-lived redirect transaction survives navigation. Never keep the person's identity, access token or
    // refresh token on disk.
    stateStore: new WebStorageStateStore({ store: sessionStorage, prefix: 'signin.' }),
    userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
  });
}

/**
 * Who is signed in on this page, in memory only: a reload signs out. The shared provider keeps its session for the next
 * visit, which these two sites must not do.
 */
@Injectable({ providedIn: 'root' })
export class Session implements AuthProvider {
  private readonly router = inject(Router);
  private readonly opened = inject(OPENED);
  private readonly options = inject(SIGN_IN);
  private readonly manager: UserManager;
  private readonly current = signal<User | null>(null);
  private started?: Promise<void>;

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
    this.manager.events.addAccessTokenExpiring(() => void this.refreshToken());
    this.manager.events.addAccessTokenExpired(() => this.expire());
  }

  init(): Promise<void> {
    return (this.started ??= this.start());
  }

  private async start(): Promise<void> {
    const answer = this.opened.searchParams;
    try {
      if (!answer.has('code') && !answer.has('error')) return;
      const user = await this.manager.signinRedirectCallback(this.opened.href);
      if (!usable(user)) throw new Error('No session');
      const { returnUrl } = (user.state ?? {}) as { returnUrl?: string };
      const page = safeReturnUrl(returnUrl);
      await this.router.navigateByUrl(this.options.next?.(page) ?? page, { replaceUrl: true });
      this.current.set(user);
    } catch {
      this.issue.set($localize`Sign-in could not be completed. Try again.`);
    } finally {
      this.loading.set(false);
    }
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
    this.current.set(null);
    if (!endSession) return this.manager.removeUser();
    this.leaving.set(true);
    try {
      await this.manager.signoutRedirect({ id_token_hint: hint });
    } catch {
      await this.manager.removeUser();
      this.leaving.set(false);
      this.issue.set(
        $localize`You are signed out here. Sign out at your identity provider too, to close the remaining session.`
      );
    }
  }

  /** The bearer header for a request in the person's name. Throws when the session has ended. */
  authorization(): { Authorization: string } {
    const user = this.current();
    if (!user || user.expired) {
      this.expire();
      throw new Error('The session expired');
    }
    return { Authorization: 'Bearer ' + user.access_token };
  }

  getAccessToken(): Promise<string | null> {
    const user = this.current();
    return Promise.resolve(user && !user.expired ? user.access_token : null);
  }

  tokenReplaced(token: string): Promise<boolean> {
    return Promise.resolve(this.current()?.access_token !== token);
  }

  /** Forgets the person at once. What the page shows of theirs goes with it. */
  expire(): void {
    if (this.current()) this.issue.set(this.options.expired);
    this.current.set(null);
    void this.manager.removeUser();
  }

  async refreshToken(): Promise<boolean> {
    const previous = this.current();
    if (!previous?.refresh_token) return false;
    try {
      const renewed = await this.manager.signinSilent();
      if (this.current() !== previous) return false;
      if (!usable(renewed) || renewed.profile.sub !== previous.profile.sub)
        throw new Error('Another session');
      this.current.set(renewed);
      return true;
    } catch {
      if (this.current() === previous) this.expire();
      return false;
    }
  }
}

function usable(user: User | null): user is User {
  return !!user?.access_token && !!user.profile.sub && !!user.expires_at && !user.expired;
}
