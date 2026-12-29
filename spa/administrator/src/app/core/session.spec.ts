import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { UserManager, type User } from 'oidc-client-ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { operatorManager, Session, validateConfig } from './session';

const config = {
  authority: 'https://id.example.test/realms/testing',
  clientId: 'night-watch',
  requiredAcr: '2',
  sourceUrl: 'https://source.example.test',
  supportUrl: null,
};

describe('Operator authentication', () => {
  let session: Session;
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    session = TestBed.inject(Session);
  });
  afterEach(() => {
    history.replaceState(null, '', '/');
    vi.restoreAllMocks();
    http.verify();
  });

  it('uses PKCE, a fixed redirect, and the installation’s authentication level', async () => {
    const manager = operatorManager(config);
    expect(manager.settings).toMatchObject({
      client_id: config.clientId,
      authority: config.authority,
      acr_values: config.requiredAcr,
      response_type: 'code',
      disablePKCE: false,
      scope: 'openid profile',
      redirect_uri: location.origin + '/',
      post_logout_redirect_uri: location.origin + '/',
      loadUserInfo: false,
    });
    await manager.settings.userStore.set('operator-test', 'volatile');
    expect(await operatorManager(config).settings.userStore.get('operator-test')).toBeFalsy();
    expect(sessionStorage.getItem('oidc.operator-test')).toBeNull();
    expect(localStorage.getItem('oidc.operator-test')).toBeNull();
  });

  it('requests a fresh login and does not attach a bearer token to public config', async () => {
    const redirect = vi.spyOn(UserManager.prototype, 'signinRedirect').mockResolvedValue();
    const start = session.start();
    const request = http.expectOne('/api/config');
    expect(request.request.headers.has('Authorization')).toBe(false);
    expect(request.request.cache).toBe('no-store');
    request.flush(config);
    await start;
    await session.login();
    expect(redirect).toHaveBeenCalledWith({
      prompt: 'login',
      max_age: 0,
      nonce: expect.any(String),
    });
  });

  it('clears callback parameters immediately and clears access on logout even if the issuer is unavailable', async () => {
    history.replaceState(null, '', '/?code=spec-code&state=spec-state');
    const callback = location.href;
    const exchange = vi.spyOn(UserManager.prototype, 'signinRedirectCallback').mockResolvedValue({
      profile: { name: 'Alex', sub: 'operator-1' },
      access_token: 'temporary-test-token',
      id_token: 'hint',
      expires_at: Math.floor(Date.now() / 1000) + 300,
      expired: false,
    } as User);
    const start = session.start();
    expect(location.search).toBe('');
    http.expectOne('/api/config').flush(config);
    await start;
    expect(exchange).toHaveBeenCalledWith(callback);
    expect(session.operator()).toBe('Alex');
    expect(session.access()).toBe('temporary-test-token');
    const logout = vi
      .spyOn(UserManager.prototype, 'signoutRedirect')
      .mockRejectedValue(new Error('offline'));
    await session.logout();
    expect(logout).toHaveBeenCalledWith({ id_token_hint: 'hint' });
    expect(session.operator()).toBeNull();
    expect(() => session.access()).toThrow();
  });

  it('does not echo OAuth errors or make private calls when a callback fails', async () => {
    history.replaceState(null, '', '/?error=denied&state=opaque');
    const start = session.start();
    http.expectOne('/api/config').flush(config);
    await start;
    expect(location.search).toBe('');
    expect(session.operator()).toBeNull();
    expect(session.issue()).toContain('Sign-in');
    expect(session.issue()).not.toContain('opaque');
  });

  it('rejects unsafe installation links or missing authentication policy', () => {
    expect(() => validateConfig({ ...config, authority: 'http://id.example.test' })).toThrow();
    expect(() => validateConfig({ ...config, sourceUrl: 'javascript:alert(1)' })).toThrow();
    expect(() => validateConfig({ ...config, supportUrl: 'https://user@example.test' })).toThrow();
    expect(() => validateConfig({ ...config, requiredAcr: '' })).toThrow();
  });
});
