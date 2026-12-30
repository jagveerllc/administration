import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { PLATFORM_CONFIG } from '@jagveerllc/platform/config';
import { HttpErrorResponse } from '@angular/common/http';
import { ErrorResponse, User, UserManager } from 'oidc-client-ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPENED, RETRIES, SIGN_IN, Session, userManager } from '../../shared/session';
import { TestSite } from '../../shared/testing';
import { routes } from './routes';
import { signIn } from './settings';
import { consoleConfig } from './testing';

const config = consoleConfig();
const { authority, clientId } = config.signIn;
const user = person('temporary-test-token');
/** Where the browser keeps the session. */
const kept = `oidc.user:${authority}:${clientId}`;

function person(token: string, { lasts = 300, sub = 'operator-1', renews = true } = {}): User {
  return new User({
    profile: { name: 'Alex', sub, iss: authority, aud: clientId, exp: 0, iat: 0 },
    access_token: token,
    refresh_token: renews ? 'renews-' + token : undefined,
    id_token: 'hint',
    token_type: 'Bearer',
    session_state: null,
    expires_at: Math.floor(Date.now() / 1000) + lasts,
  });
}

function keep(session: User): void {
  localStorage.setItem(kept, session.toStorageString());
}

/** What another tab did to the session. */
async function elsewhere(session: User | null): Promise<void> {
  if (session) keep(session);
  else localStorage.removeItem(kept);
  dispatchEvent(new StorageEvent('storage', { key: kept }));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The identity provider's answers to a renewal, one after another. It keeps what the library would. */
function renewals(...answers: (User | Error)[]) {
  return vi.spyOn(UserManager.prototype, 'signinSilent').mockImplementation(() => {
    const answer = answers.shift() ?? new Error('Nothing more to answer');
    if (answer instanceof Error) return Promise.reject(answer);
    keep(answer);
    return Promise.resolve(answer);
  });
}

const refusal = () => new ErrorResponse({ error: 'invalid_grant' });
const tokenOf = (current: Session) => current.request((headers) => Promise.resolve(headers));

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
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('loads nothing before somebody is signed in', async () => {
    const site = await TestSite.open(config, routes, signIn(config), { path: '/cases' });
    expect(site.text).toContain('Sign in to Administration');
    expect(site.root.querySelector('app-shell')).toBeNull();
    site.http.verify();
    await site.press('Sign in');
    expect(site.session.login).toHaveBeenCalledExactlyOnceWith('/cases');
  });

  it('looks at the session again when the browser brings back a frozen page', async () => {
    const site = await TestSite.open(config, routes, signIn(config), { name: 'Alex' });
    site.http.expectOne('/api/instances');
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    await site.settle();
    expect(site.session.returned).toHaveBeenCalledOnce();
    expect(site.root.querySelector('app-shell')).not.toBeNull();
  });

  it('uses PKCE, a fixed address and the level of the installation', () => {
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
    expect(await tokenOf(current)).toEqual({ Authorization: 'Bearer temporary-test-token' });
    const logout = vi
      .spyOn(UserManager.prototype, 'signoutRedirect')
      .mockRejectedValue(new Error('offline'));
    await current.logout();
    expect(logout).toHaveBeenCalledWith({ id_token_hint: 'hint' });
    expect(current.user()).toBeNull();
    await expect(tokenOf(current)).rejects.toThrow();
  });

  it('doesn’t repeat what the identity provider answered', async () => {
    const current = session('/?error=denied&error_description=private&state=opaque');
    await current.init();
    expect(current.isAuthenticated()).toBe(false);
    expect(current.loading()).toBe(false);
    expect(current.issue()).toContain('Sign-in could not be completed');
    expect(current.issue()).not.toContain('private');
  });

  it('stays signed in after a reload, in another tab and at the next visit', async () => {
    keep(user);
    const silent = renewals();
    const current = session('/');
    expect(current.loading()).toBe(true);
    await current.init();
    expect(current.loading()).toBe(false);
    expect(current.user()?.name).toBe('Alex');
    expect(silent).not.toHaveBeenCalled();
  });

  it('is still signed in after giving up to sign in once more', async () => {
    keep(user);
    const current = session('/?error=access_denied&state=opaque');
    await current.init();
    expect(current.isAuthenticated()).toBe(true);
  });

  it('renews a session that the browser kept for longer than its token lasts', async () => {
    keep(person('old', { lasts: -3600 }));
    renewals(person('new'));
    const current = session();
    await current.init();
    expect(await tokenOf(current)).toEqual({ Authorization: 'Bearer new' });
  });

  it('forgets a session that the identity provider ended', async () => {
    keep(person('old', { lasts: -3600 }));
    renewals(refusal());
    const current = session();
    await current.init();
    expect(current.isAuthenticated()).toBe(false);
    expect(current.issue()).toBe('');
    expect(localStorage.getItem(kept)).toBeNull();
  });

  it('keeps the session while the identity provider can’t be reached', async () => {
    vi.useFakeTimers();
    try {
      keep(person('old', { lasts: -3600 }));
      const silent = renewals(
        ...RETRIES.map(() => new TypeError('offline')),
        new TypeError('offline')
      );
      const current = session();
      const started = current.init();
      await vi.advanceTimersByTimeAsync(RETRIES.reduce((all, wait) => all + wait, 0) + 10);
      await started;
      expect(silent).toHaveBeenCalledTimes(RETRIES.length + 1);
      expect(current.isAuthenticated()).toBe(false);
      expect(current.issue()).toContain('Could not reach the sign-in service');
      expect(localStorage.getItem(kept)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a request again with a renewed session, once, when the server refuses the token', async () => {
    keep(user);
    renewals(person('second'), person('third'));
    const current = session();
    await current.init();
    const sent: string[] = [];
    const server = (accepted: string) =>
      current.request(({ Authorization }) => {
        sent.push(Authorization);
        return Authorization === 'Bearer ' + accepted
          ? Promise.resolve('answer')
          : Promise.reject(new HttpErrorResponse({ status: 401 }));
      });
    expect(await server('second')).toBe('answer');
    expect(current.isAuthenticated()).toBe(true);
    await expect(server('none')).rejects.toMatchObject({ status: 401 });
    expect(sent).toEqual([
      'Bearer temporary-test-token',
      'Bearer second',
      'Bearer second',
      'Bearer third',
    ]);
    expect(current.isAuthenticated()).toBe(false);
    expect(current.issue()).toContain('Your session ended');
  });

  it('renews once for everything that waits, and takes what another tab renewed', async () => {
    keep(user);
    const silent = renewals(person('second'));
    const current = session();
    await current.init();
    expect(await Promise.all([current.refreshToken(), current.refreshToken()])).toEqual([
      true,
      true,
    ]);
    expect(silent).toHaveBeenCalledOnce();
    keep(person('of-another-tab'));
    expect(await current.refreshToken()).toBe(true);
    expect(silent).toHaveBeenCalledOnce();
    expect(await tokenOf(current)).toEqual({ Authorization: 'Bearer of-another-tab' });
  });

  it('signs in and out with the other tabs, and never shows a page to another person', async () => {
    const current = session();
    await current.init();
    await elsewhere(user);
    expect(current.isAuthenticated()).toBe(true);
    await elsewhere(person('renewed'));
    expect(await tokenOf(current)).toEqual({ Authorization: 'Bearer renewed' });
    await elsewhere(null);
    expect(current.isAuthenticated()).toBe(false);
    await elsewhere(user);
    await elsewhere(person('other', { sub: 'operator-2' }));
    expect(current.isAuthenticated()).toBe(false);
  });

  it('stays signed out when somebody signs out during a renewal', async () => {
    let last = Promise.resolve<unknown>(undefined);
    const request = (_: string, work: () => Promise<unknown>) => (last = last.then(work));
    vi.stubGlobal('navigator', { locks: { request } });
    keep(user);
    const current = session();
    await current.init();
    vi.spyOn(UserManager.prototype, 'signoutRedirect').mockResolvedValue();
    renewals(person('renewed'));
    const renewal = current.refreshToken();
    await current.logout();
    expect(await renewal).toBe(true);
    expect(current.isAuthenticated()).toBe(false);
    expect(localStorage.getItem(kept)).toBeNull();
  });

  it('ends with its token when the identity provider gives nothing to renew it with', async () => {
    keep(person('only', { lasts: -5, renews: false }));
    const silent = renewals();
    const current = session();
    await current.init();
    expect(current.isAuthenticated()).toBe(false);
    expect(silent).not.toHaveBeenCalled();
    expect(localStorage.getItem(kept)).toBeNull();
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
