import type { PlatformConfig } from '@jagveerllc/platform/config';
import { testConfig } from '@jagveerllc/platform/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestSite } from '../../shared/testing';
import { routes } from './routes';
import { type Settings, linked, signIn } from './settings';

const id = '12222333-0000-4232-8888-123456789abc';
const key = 'c'.repeat(64);
const api = '/api/support/cases';
const at = '2028-03-04T08:00:00Z';
const settings: Settings = {
  members: false,
  fallbackEmail: 'support@example.test',
  instances: [
    { id: 'general', name: 'General' },
    { id: 'board', name: 'Notices' },
  ],
};
const ticket = {
  id,
  instance: 'general',
  kind: 'report',
  status: 'review',
  receivedAt: at,
  revision: 1,
  actions: ['reply', 'restrict'],
  categories: ['report'],
  reference: 'test',
  messages: [
    { author: 'internal', message: 'Staff only', at },
    { author: 'applicant', message: '<img src="bad">', at },
  ],
};

const config = (changes: Partial<Settings> = {}): PlatformConfig<Settings> => ({
  ...testConfig({ app: { name: 'Support', version: '1.2.3' } }),
  settings: { ...settings, ...changes },
});

describe('Support', () => {
  let site: TestSite;
  afterEach(() => {
    site.http.verify();
    vi.restoreAllMocks();
  });

  /** Support as a link opens it, for a guest or with somebody signed in. */
  async function open(address = '/', changes: Partial<Settings> = {}, name: string | null = null) {
    const opened = new URL(address, location.origin);
    const path = linked(opened) ?? opened.pathname;
    const settings = config(changes);
    site = await TestSite.open(settings, routes, signIn(settings), {
      name,
      path,
      opened: opened.href,
    });
  }

  async function track() {
    await site.fill('#ticket', id);
    await site.fill('#key', key);
    await site.press('Open request');
  }

  const value = (selector: string) => site.root.querySelector<HTMLInputElement>(selector)?.value;

  it('offers every topic without an account, and an email address beside them', async () => {
    await open();
    expect(site.root.querySelectorAll('app-topics li a')).toHaveLength(9);
    expect(site.root.querySelector('#safety')?.textContent).toBe('Safety');
    expect(site.root.querySelector('#data')?.textContent).toBe('Data');
    expect(site.text).not.toContain('immediate danger');
    expect(site.has('support@example.test')).toBe(true);
    expect(site.has('My requests')).toBe(false);
    expect(site.has('Sign in')).toBe(false);
    await site.press('Technical issue', 'app-topics');
    expect(site.root.querySelector('h1')?.textContent).toBe('Technical issue');
    expect(site.text).not.toContain('immediate danger');
    expect(value('#service')).toBe('general');
  });

  it.each(['Report content', 'Intimate images', 'Child safety', 'Threat of harm'])(
    'shows the emergency warning inside the %s form',
    async (topic) => {
      await open();
      await site.press(topic, '[aria-labelledby="safety"]');
      expect(site.text).toContain('immediate danger');
      expect(site.text).toContain('contact local emergency services now');
      expect(site.text).toContain('not monitored in real time');
      expect(site.text).toContain('Do not download or share images of abuse');
    }
  );

  it('shows the warning on other forms only while a safety topic is selected', async () => {
    await open('/new/privacy');
    const topic = [...site.root.querySelectorAll('details label')].find((label) =>
      label.textContent.includes('Child safety')
    );
    const checkbox = topic!.querySelector('input')!;
    expect(site.text).not.toContain('immediate danger');
    checkbox.click();
    await site.settle();
    expect(site.text).toContain('immediate danger');
    checkbox.click();
    await site.settle();
    expect(site.text).not.toContain('immediate danger');
  });

  it('treats what a link brings as text, and never takes a key from it', async () => {
    await open('/?kind=report&instance=board&reference=%3Cimg%3E&key=' + key);
    expect(value('#reference')).toBe('<img>');
    expect(value('#service')).toBe('board');
    await site.fill('#details', 'Need assistance');
    await site.press('Submit request');
    const { request } = site.http.expectOne(api);
    expect(request.body).toMatchObject({
      kind: 'report',
      instance: 'board',
      reference: '<img>',
      details: 'Need assistance',
      contact: null,
      accessKey: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(request.body.accessKey).not.toBe(key);
    expect(request.headers.has('Authorization')).toBe(false);
  });

  it('ignores the topics and services of a link that aren’t there', async () => {
    await open('/?kind=staff&instance=missing');
    expect(site.root.querySelector('h1')?.textContent).toBe('How can we help?');
    await site.go('/new/staff');
    expect(site.root.querySelector('h1')?.textContent).toBe('How can we help?');
    await site.go('/new/bug');
    expect(value('#service')).toBe('general');
  });

  it.each(['intimate-imagery', 'report'])(
    'allows incomplete intimate image reports via %s',
    async (kind) => {
      await open('/new/' + kind);
      if (kind === 'report') {
        expect(site.text).not.toContain('believe in good faith');
        const topic = [...site.root.querySelectorAll('details label')].find((label) =>
          label.textContent.includes('Intimate images')
        );
        topic!.querySelector('input')!.click();
        await site.settle();
      }
      expect(site.text).toContain('believe in good faith');
      expect(site.text).toContain('full name as a signature');
      expect(site.text).toContain('Do not send the picture or video');
      expect(site.root.querySelector('input[type="file"]')).toBeNull();
      await site.fill('#details', 'Please help');
      await site.press('Submit request');
      expect(site.http.expectOne(api).request.body).toMatchObject({
        kind,
        categories: kind === 'report' ? ['intimate-imagery'] : [],
        contact: null,
        reference: '',
      });
    }
  );

  it('sends a request again exactly as it was, and shows its receipt and nothing of the staff', async () => {
    await open('/?kind=report');
    await site.fill('#details', 'Need assistance');
    await site.press('Submit request');
    const first = site.http.expectOne(api);
    first.flush(null, { status: 503, statusText: 'Unavailable' });
    await site.settle();
    expect(site.text).toContain('couldn’t confirm delivery');
    await site.press('Retry request');
    const retry = site.http.expectOne(api);
    expect(retry.request.body).toEqual(first.request.body);
    retry.flush({
      ...ticket,
      actions: [
        ...ticket.actions,
        'confirm/service-records',
        'confirm/external-copies',
        'earlier-receipt',
      ],
      itemDecision: { hidden: true, status: 'waiting', at, position: 42 },
    });
    await site.settle();
    expect(site.text).toContain('Request received');
    expect(site.text).toContain(id);
    expect(site.text).not.toContain('Staff only');
    expect(site.text).not.toContain('service records');
    expect(site.text).not.toContain('external copies');
    expect(site.text).not.toContain('Record earlier receipt');
    expect(site.text).not.toContain('Hide requested');
    expect(site.text).toContain('<img src="bad">');
    expect(site.root.querySelector('img[src="bad"]')).toBeNull();
    expect(site.text.toLowerCase()).not.toContain('restrict');

    await site.fill('app-case-action textarea', 'An update');
    await site.press('Send reply');
    const reply = site.http.expectOne(`${api}/${id}/messages`);
    expect(reply.request.headers.get('X-Case-Key')).toBe(first.request.body.accessKey);
    expect(reply.request.body).toMatchObject({
      action: 'reply',
      message: 'An update',
      revision: 1,
    });
    reply.flush({ ...ticket, revision: 2 });
    await site.settle();
    expect(value('app-case-action textarea')).toBe('');

    await site.press('Close request');
    expect(site.text).not.toContain(id);
    await site.go('/case');
    expect(site.root.querySelector('h1')?.textContent).toBe('Track a request');
  });

  it('lets a refused request be corrected', async () => {
    await open('/new/bug');
    await site.fill('#details', 'Broken');
    await site.fill('#contact', 'robin@refused.test');
    await site.press('Submit request');
    const first = site.http.expectOne(api);
    first.flush(null, { status: 422, statusText: 'Refused' });
    await site.settle();
    await site.fill('#contact', '');
    await site.press('Submit request');
    const { body } = site.http.expectOne(api).request;
    expect(body.contact).toBeNull();
    expect(body.requestId).not.toBe(first.request.body.requestId);
  });

  it('sends a private key only as a header, and hides whether a request exists', async () => {
    await open('/track');
    await track();
    const { request } = site.http.expectOne(`${api}/${id}`);
    expect(request.headers.get('X-Case-Key')).toBe(key);
    expect(request.headers.has('Authorization')).toBe(false);
    expect(request.redirect).toBe('error');
    expect(request.cache).toBe('no-store');
    expect(request.credentials).toBe('omit');
    expect(location.href).not.toContain(key);
  });

  it('says the same for a wrong key as for a request that isn’t there', async () => {
    await open('/track');
    await track();
    await site.answer(`${api}/${id}`, { detail: 'Wrong key for existing record' }, 404);
    expect(site.text).toContain('couldn’t open');
    expect(site.text).not.toContain('Wrong key');
  });

  it('takes one appeal, and reads the request again when it changed meanwhile', async () => {
    await open('/track');
    await track();
    await site.answer(`${api}/${id}`, { ...ticket, status: 'closed', actions: ['appeal'] });
    await site.press('Appeal');
    await site.fill('[role="dialog"] textarea', 'Please review');
    await site.press('Appeal', '.dialog-footer');
    const post = site.http.expectOne(`${api}/${id}/messages`);
    expect(post.request.body).toMatchObject({ action: 'appeal', message: 'Please review' });
    post.flush(null, { status: 409, statusText: 'Conflict' });
    await site.settle();
    await site.press('Reload case');
    await site.answer(`${api}/${id}`, { ...ticket, actions: [] });
    expect(site.root.querySelector('[role="dialog"]')).toBeNull();
    expect(site.has('Appeal')).toBe(false);
  });

  it('hides a request that can’t be read any more, and doesn’t hand it out', async () => {
    const saved = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    await open('/track');
    await track();
    await site.answer(`${api}/${id}`, ticket);
    await site.press('Download my messages');
    await site.answer(`${api}/${id}`, null, 404);
    expect(site.text).toContain('Your access could not be confirmed.');
    expect(saved).not.toHaveBeenCalled();
    await site.press('Download my messages');
    await site.answer(`${api}/${id}`, ticket);
    const text = await (saved.mock.calls[0][0] as Blob).text();
    expect(text).toContain('<img src=\\"bad\\">');
    expect(text).not.toContain('Staff only');
    await site.press('Refresh');
    await site.answer(`${api}/${id}`, null, 404);
    expect(site.text).not.toContain('<img src="bad">');
    expect(site.text).toContain('couldn’t open');
  });

  it('forgets everything when the browser brings back a frozen page', async () => {
    await open('/track');
    await track();
    await site.answer(`${api}/${id}`, ticket);
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    await site.settle();
    expect(site.text).not.toContain(id);
  });

  describe('with an account', () => {
    it('asks to sign in for the list, and only for that', async () => {
      await open('/requests', { members: true });
      await site.press('Sign in to continue');
      expect(site.session.login).toHaveBeenCalledExactlyOnceWith('/requests');
    });

    it('lists the person’s requests and opens one without a key', async () => {
      await open('/requests', { members: true }, 'Robin');
      const list = site.http.expectOne(api);
      expect(list.request.headers.get('Authorization')).toBe('Bearer spec-token');
      list.flush({ items: [{ ...ticket, messages: [] }], nextCursor: 'a+b' });
      await site.settle();
      await site.press('Load more');
      await site.answer(api + '?cursor=a%2Bb', { items: [], nextCursor: null });
      await site.press('Reported content');
      const one = site.http.expectOne(`${api}/${id}`);
      expect(one.request.headers.get('Authorization')).toBe('Bearer spec-token');
      expect(one.request.headers.has('X-Case-Key')).toBe(false);
      one.flush(ticket);
      await site.settle();
      expect(site.text).toContain('<img src="bad">');

      await site.press('Refresh');
      await site.answer(`${api}/${id}`, null, 401);
      expect(site.session.expire).toHaveBeenCalledOnce();
      expect(site.text).not.toContain(id);
      expect(site.text).toContain('Sign in to see your requests');
    });

    it('opens what was sent as a guest with its key, not with the account', async () => {
      await open('/track', { members: true }, 'Robin');
      await track();
      const { request } = site.http.expectOne(`${api}/${id}`);
      expect(request.headers.get('X-Case-Key')).toBe(key);
      expect(request.headers.has('Authorization')).toBe(false);
    });

    it('gives no key for what an account sent', async () => {
      await open('/new/bug', { members: true }, 'Robin');
      await site.fill('#details', 'Broken');
      await site.press('Submit request');
      await site.answer(api, ticket);
      expect(site.text).toContain('Request received');
      expect(site.text).not.toContain('Private key');
    });
  });

  it('starts only with services to write about and a safe identity provider', async () => {
    await open();
    const start = (changes: Partial<Settings>, authority = 'https://id.example.test') => {
      const site = config(changes);
      return () => signIn({ ...site, signIn: { authority, clientId: 'support' } });
    };
    expect(start({})).not.toThrow();
    expect(start({ instances: [] })).toThrow();
    expect(start({ instances: [{ id: '../a', name: 'A' }] })).toThrow();
    expect(start({ fallbackEmail: 'a@b.test?bcc=c@d.test' })).toThrow();
    expect(start({ members: true }, 'http://id.example.test')).toThrow();
    expect(start({ members: false }, '')).not.toThrow();
  });
});
