import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { UserManager, InMemoryWebStorage, WebStorageStateStore, type User } from 'oidc-client-ts';
import { firstValueFrom } from 'rxjs';
import { Case, CaseChange, Service, caseId, privateRequest } from '../../shared/case';

export interface SupportConfig {
  sourceUrl: string;
  fallbackEmail: string;
  termsUrl?: string | null;
  privacyUrl?: string | null;
  instances: Service[];
  authority: string;
  clientId: string | null;
}

export interface Intake {
  instance: string;
  kind: string;
  reference: string;
  details: string;
  contact: string | null;
  representative: boolean;
  requestId: string;
  accessKey: string;
  categories: string[];
}

function safeUrl(value: string) {
  const url = new URL(value);
  return (
    !url.username &&
    !url.password &&
    (url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
        location.protocol === 'http:'))
  );
}

export function newKey() {
  return [...crypto.getRandomValues(new Uint8Array(32))]
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('');
}

@Injectable({ providedIn: 'root' })
export class ServiceApi {
  private readonly http = inject(HttpClient);
  readonly config = signal<SupportConfig | null>(null);
  readonly member = signal(false);
  private manager?: UserManager;
  private user?: User;

  async start(url: URL) {
    const config = await firstValueFrom(
      this.http.get<SupportConfig>('/api/support/config', privateRequest)
    );
    if (
      ![config.sourceUrl, config.termsUrl, config.privacyUrl].every(
        (u) => u == null || safeUrl(u)
      ) ||
      !Array.isArray(config.instances) ||
      !config.instances.length ||
      !config.instances.every((i) => /^[a-z][a-z0-9-]{0,62}$/.test(i.id) && !!i.name) ||
      !/^[^@\s?&#]+@[^@\s?&#]+$/.test(config.fallbackEmail)
    )
      throw new Error();
    this.config.set(config);
    if (!config.clientId) return;
    if (!safeUrl(config.authority) || config.clientId === 'administrator') throw new Error();
    const root = location.origin + '/';
    const manager = new UserManager({
      authority: config.authority,
      client_id: config.clientId,
      response_type: 'code',
      scope: 'openid',
      redirect_uri: root,
      post_logout_redirect_uri: root,
      disablePKCE: false,
      loadUserInfo: false,
      automaticSilentRenew: false,
      monitorSession: false,
      stateStore: new WebStorageStateStore({ store: sessionStorage, prefix: 'support.oidc.' }),
      userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
    });
    this.manager = manager;
    if (url.searchParams.has('code') || url.searchParams.has('error')) {
      const user = await manager.signinRedirectCallback(url.href);
      if (!user.access_token || !user.profile.sub || !user.expires_at || user.expired)
        throw new Error();
      this.user = user;
      this.member.set(true);
      manager.events.addAccessTokenExpired(() => this.expire());
    }
  }

  async login() {
    if (!this.manager) throw new Error();
    await this.manager.signinRedirect({ nonce: crypto.randomUUID() });
  }

  async logout() {
    const token = this.user?.id_token;
    this.expire();
    await this.manager?.signoutRedirect({ id_token_hint: token });
  }

  expire() {
    this.user = undefined;
    this.member.set(false);
    void this.manager?.removeUser();
  }

  create(input: Intake) {
    return this.request<Case>('', undefined, input);
  }

  async history(cursor?: string) {
    if (!this.member()) throw new Error();
    return this.request<{ items: Case[]; nextCursor?: string | null }>(
      cursor ? '?cursor=' + encodeURIComponent(cursor) : ''
    );
  }

  async find(id: string, key?: string, body?: CaseChange) {
    if (!caseId(id) || (!key && !this.member())) throw new Error();
    const result = await this.request<Case>('/' + id + (body ? '/messages' : ''), key, body);
    if (result.id.toLowerCase() !== id.toLowerCase()) throw new Error();
    return result;
  }

  private async request<T>(suffix: string, key?: string, body?: Intake | CaseChange) {
    const headers: Record<string, string> = {};
    if (key) {
      if (!/^[0-9a-f]{64}$/.test(key)) throw new Error();
      headers['X-Case-Key'] = key;
    } else if (this.member()) {
      if (!this.user?.access_token || this.user.expired) {
        this.expire();
        throw new Error();
      }
      headers['Authorization'] = 'Bearer ' + this.user.access_token;
    }
    try {
      return await firstValueFrom(
        this.http.request<T>(body ? 'POST' : 'GET', '/api/support/cases' + suffix, {
          ...privateRequest,
          headers,
          body,
        })
      );
    } catch (e) {
      if (e instanceof HttpErrorResponse && e.status === 401 && !key) this.expire();
      throw e;
    }
  }
}
