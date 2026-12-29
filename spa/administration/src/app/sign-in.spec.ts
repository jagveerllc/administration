import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PLATFORM_CONFIG } from '@jagveerllc/platform/config';
import { type User, UserManager } from 'oidc-client-ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPENED, SIGN_IN, Session, userManager } from '../../shared/session';
import { TestSite } from '../../shared/testing';
import { routes } from './routes';
import { signIn } from './settings';
import { consoleConfig } from './testing';

const config = consoleConfig();
const { authority, clientId } = config.signIn;
const user = {
  profile: { name: 'Alex', sub: 'operator-1' },
  access_token: 'temporary-test-token',
  id_token: 'hint',
  expires_at: Math.floor(Date.now() / 1000) + 300,
  expired: false,
} as User;

function session(opened = '/'): Session {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: PLATFORM_CONFIG, useValue: config },
      { provide: SIGN_IN, useValue: signIn(config) },
      { provide: OPENED, useValue: new URL(opened, location.origin) },
    ],
  });
  return TestBed.inject(Session);
}

describe('Signing in to the console', () => {
  afterEach(() => vi.restoreAllMocks());

  it('loads nothing before somebody is signed in', async () => {
    const site = await TestSite.open(config, routes, signIn(config), { path: '/cases' });
    expect(site.text).toContain('Sign in to Administration');
    expect(site.root.querySelector('app-shell')).toBeNull();
    site.http.verify();
    await site.press('Sign in');
    expect(site.session.login).toHaveBeenCalledExactlyOnceWith('/cases');
  });

  it('forgets the operator when the browser brings back a frozen page', async () => {
    const site = await TestSite.open(config, routes, signIn(config), { name: 'Alex' });
    site.http.expectOne('/api/instances');
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    await site.settle();
    expect(site.session.expire).toHaveBeenCalledOnce();
    expect(site.root.querySelector('app-shell')).toBeNull();
  });

  it('uses PKCE, a fixed address and the level of the installation, and keeps the person in memory only', async () => {
    const manager = userManager(authority, clientId, signIn(config));
    expect(manager.settings).toMatchObject({
      client_id: clientId,
      authority,
      acr_values: '2',
      response_type: 'code',
      disablePKCE: false,
      scope: 'openid profile',
      redirect_uri: location.origin + '/',
      post_logout_redirect_uri: location.origin + '/',
      loadUserInfo: false,
    });
    await manager.settings.userStore.set('operator-test', 'volatile');
    const other = userManager(authority, clientId, signIn(config));
    expect(await other.settings.userStore.get('operator-test')).toBeFalsy();
    for (const storage of [sessionStorage, localStorage])
      expect(Object.values(storage).join()).not.toContain('volatile');
  });

  it('asks for the password each time', async () => {
    const redirect = vi.spyOn(UserManager.prototype, 'signinRedirect').mockResolvedValue();
    await session().login('/services/east');
    expect(redirect).toHaveBeenCalledWith({
      prompt: 'login',
      max_age: 0,
      nonce: expect.any(String),
      state: { returnUrl: '/services/east' },
    });
  });

  it('finishes signing in, and signs out here even when the identity provider can’t be reached', async () => {
    const exchange = vi
      .spyOn(UserManager.prototype, 'signinRedirectCallback')
      .mockResolvedValue(user);
    const current = session('/?code=spec-code&state=spec-state');
    await current.init();
    expect(exchange).toHaveBeenCalledWith(location.origin + '/?code=spec-code&state=spec-state');
    expect(current.user()?.name).toBe('Alex');
    expect(current.authorization()).toEqual({ Authorization: 'Bearer temporary-test-token' });
    const logout = vi
      .spyOn(UserManager.prototype, 'signoutRedirect')
      .mockRejectedValue(new Error('offline'));
    await current.logout();
    expect(logout).toHaveBeenCalledWith({ id_token_hint: 'hint' });
    expect(current.user()).toBeNull();
    expect(() => current.authorization()).toThrow();
  });

  it('doesn’t repeat what the identity provider answered', async () => {
    const current = session('/?error=denied&error_description=private&state=opaque');
    await current.init();
    expect(current.isAuthenticated()).toBe(false);
    expect(current.loading()).toBe(false);
    expect(current.issue()).toContain('Sign-in could not be completed');
    expect(current.issue()).not.toContain('private');
  });

  it('starts only with a safe identity provider and a level to reach', () => {
    const changed = (values: { authority?: string; requiredAcr?: string }) => () =>
      signIn({
        ...config,
        signIn: { authority: values.authority ?? authority, clientId },
        settings: { ...config.settings, requiredAcr: values.requiredAcr ?? '2' },
      });
    expect(changed({})).not.toThrow();
    expect(changed({ authority: 'http://id.example.test' })).toThrow();
    expect(changed({ authority: 'https://user@id.example.test' })).toThrow();
    expect(changed({ authority: 'javascript:alert(1)' })).toThrow();
    expect(changed({ requiredAcr: ' ' })).toThrow();
  });
});
