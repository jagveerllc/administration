import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { InMemoryWebStorage, UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';
import { firstValueFrom } from 'rxjs';

export interface OperatorConfig {
  casesEnabled?: boolean;
  authority: string;
  clientId: string;
  requiredAcr: string;
  sourceUrl: string | null;
  supportUrl: string | null;
}

export const privateRequest = {
  cache: 'no-store',
  credentials: 'omit',
  redirect: 'error',
  referrerPolicy: 'no-referrer',
  timeout: 30_000,
} as const;

// Only the installation can supply links. Provider responses are always text.
function safeOrigin(value: string): boolean {
  const url = new URL(value);
  const local = (u: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  return (
    !url.username &&
    !url.password &&
    (url.protocol === 'https:' ||
      (url.protocol === 'http:' && local(url) && local(new URL(location.href))))
  );
}

export function validateConfig(config: OperatorConfig): OperatorConfig {
  if (
    !safeOrigin(config.authority) ||
    !config.clientId?.trim() ||
    !config.requiredAcr?.trim() ||
    config.authority.includes('?') ||
    config.authority.includes('#') ||
    (config.sourceUrl != null && !safeOrigin(config.sourceUrl)) ||
    (config.supportUrl != null && !safeOrigin(config.supportUrl))
  ) {
    throw new Error('Invalid operator configuration');
  }
  return config;
}

export function operatorManager(config: OperatorConfig): UserManager {
  const root = location.origin + '/';
  return new UserManager({
    authority: config.authority,
    client_id: config.clientId,
    acr_values: config.requiredAcr,
    redirect_uri: root,
    post_logout_redirect_uri: root,
    response_type: 'code',
    scope: 'openid profile',
    disablePKCE: false,
    loadUserInfo: false,
    automaticSilentRenew: false,
    monitorSession: false,
    accessTokenExpiringNotificationTimeInSeconds: 30,
    // Only the short-lived redirect transaction survives navigation. Never
    // persist the operator's identity, access token or refresh token on disk.
    stateStore: new WebStorageStateStore({ store: sessionStorage, prefix: 'operator.oidc.' }),
    userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
  });
}

@Injectable({ providedIn: 'root' })
export class Session {
  private readonly http = inject(HttpClient);
  readonly config = signal<OperatorConfig | null>(null);
  readonly busy = signal(false);
  readonly issue = signal('');
  readonly operator = signal<string | null>(null);

  private manager?: UserManager;
  private user?: User;

  async start(): Promise<void> {
    const callback = new URL(location.href);
    // Don't leave authorization parameters in the address bar, even on errors.
    if (callback.search || callback.hash) history.replaceState(null, '', '/');
    this.issue.set('');
    this.busy.set(true);
    try {
      const config = validateConfig(
        await firstValueFrom(this.http.get<OperatorConfig>('/api/config', privateRequest))
      );
      const manager = operatorManager(config);
      this.manager = manager;
      this.config.set(config);
      manager.events.addAccessTokenExpiring(() => this.renew());
      manager.events.addAccessTokenExpired(() => this.expire());
      if (callback.searchParams.has('code') || callback.searchParams.has('error')) {
        const user = await manager.signinRedirectCallback(callback.href);
        if (!user.access_token || !user.profile.sub || !user.expires_at || user.expired)
          throw new Error('No operator session');
        this.user = user;
        this.operator.set(
          user.profile.name || user.profile.preferred_username || $localize`Operator`
        );
      }
    } catch {
      this.issue.set(
        this.manager
          ? $localize`Sign-in could not be completed. Try again.`
          : $localize`The console configuration could not be loaded.`
      );
    } finally {
      this.busy.set(false);
    }
  }

  async login(): Promise<void> {
    if (this.busy() || !this.manager) return;
    this.busy.set(true);
    this.issue.set('');
    try {
      await this.manager.signinRedirect({
        prompt: 'login',
        max_age: 0,
        nonce: crypto.randomUUID(),
      });
    } catch {
      this.expire();
      this.issue.set($localize`Could not open sign-in. Check the connection and try again.`);
      this.busy.set(false);
    }
  }

  async logout(): Promise<void> {
    const hint = this.user?.id_token;
    this.user = undefined;
    this.operator.set(null);
    this.busy.set(true);
    try {
      await this.manager?.signoutRedirect({ id_token_hint: hint });
    } catch {
      await this.manager?.removeUser();
      this.issue.set(
        $localize`This console is signed out. Sign out at your identity provider to close the remaining session.`
      );
      this.busy.set(false);
    }
  }

  access(): string {
    if (!this.user || this.user.expired) {
      this.expire();
      throw new Error('Operator session expired');
    }
    return this.user.access_token;
  }

  expire(): void {
    this.user = undefined;
    this.operator.set(null);
    this.issue.set($localize`Your operator session expired. Sign in again.`);
    void this.manager?.removeUser();
  }

  private async renew(): Promise<void> {
    const previous = this.user;
    if (!previous?.refresh_token || !this.manager) return;
    try {
      const renewed = await this.manager.signinSilent();
      if (this.user !== previous) return;
      if (
        !renewed?.access_token ||
        !renewed.expires_at ||
        renewed.profile.sub !== previous.profile.sub ||
        renewed.expired
      ) {
        this.expire();
        return;
      }
      this.user = renewed;
    } catch {
      if (this.user === previous) this.expire();
    }
  }
}
