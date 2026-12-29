import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed, ComponentFixture } from '@angular/core/testing';
import { describe, it, beforeEach, afterEach, expect, vi } from 'vitest';
import { SupportApp } from './app';

const id = '12222333-0000-4232-8888-123456789abc';
const key = 'c'.repeat(64);
const config = {
  sourceUrl: 'https://src.example.test',
  instances: [
    { id: 'general', name: 'General' },
    { id: 'board', name: 'Notices' },
  ],
  fallbackEmail: 'support@example.test',
  privacyUrl: 'https://example.test/privacy',
  clientId: null,
};
const ticket = {
  id,
  instance: 'general',
  kind: 'report',
  status: 'review',
  receivedAt: new Date().toISOString(),
  revision: 1,
  actions: ['reply', 'restrict'],
  categories: ['report'],
  reference: 'test',
  messages: [
    { author: 'internal', message: 'Staff only', at: new Date().toISOString() },
    { author: 'applicant', message: '<img src="bad">', at: new Date().toISOString() },
  ],
};
const api = '/api/support/cases';
describe('Guest support', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<SupportApp>;
  let root: HTMLElement;
  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    TestBed.configureTestingModule({
      imports: [SupportApp],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    http.verify();
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    history.replaceState(null, '', '/');
  });
  async function render() {
    await new Promise((r) => setTimeout(r, 0));
    await fixture.whenStable();
    fixture.detectChanges();
  }
  async function start(query = '') {
    history.replaceState(null, '', '/' + query);
    fixture = TestBed.createComponent(SupportApp);
    root = fixture.nativeElement;
    fixture.detectChanges();
    http.expectOne('/api/support/config').flush(config);
    await render();
  }
  async function click(label: string) {
    const button = [...root.querySelectorAll('button')].find((b) =>
      b.textContent.trim().startsWith(label)
    );
    expect(button).toBeDefined();
    button!.click();
    await render();
  }
  async function input(selector: string, value: string) {
    const field = root.querySelector<HTMLInputElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await render();
  }
  it('treats referral values as text, clears navigation and never uses a key from the URL', async () => {
    await start('?kind=report&instance=board&reference=%3Cimg%3E&key=' + key);
    expect([...root.querySelectorAll('footer a')].map((a) => a.textContent)).toEqual([
      'support@example.test',
      'Privacy',
      'Source code',
    ]);
    expect(location.search).toBe('');
    expect(root.querySelector<HTMLInputElement>('#reference')?.value).toBe('<img>');
    expect(root.querySelector<HTMLSelectElement>('#service')?.value).toBe('board');
    await input('#details', 'Need assistance');
    await click('Submit request');
    const request = http.expectOne(api);
    const payload = request.request.body;
    expect(payload.accessKey).toMatch(/^[0-9a-f]{64}$/);
    expect(payload.accessKey).not.toBe(key);
    expect(payload.kind).toBe('report');
    expect(request.request.headers.has('Authorization')).toBe(false);
    request.flush(null, { status: 503, statusText: 'Unavailable' });
    await render();
    await click('Retry request');
    const retry = http.expectOne(api);
    expect(retry.request.body).toEqual(payload);
    retry.flush(ticket);
    await render();
    expect(root.textContent).toContain('Request received');
    expect(root.textContent).not.toContain('Staff only');
    expect(root.textContent).toContain('<img src="bad">');
    expect(root.querySelector('img[src="bad"]')).toBeNull();
    expect(root.textContent).not.toContain('Restrict');
    await click('Reply');
    await input('#message', 'An update');
    await click('Confirm');
    const reply = http.expectOne(api + '/' + id + '/messages');
    expect(reply.request.headers.get('X-Case-Key')).toBe(payload.accessKey);
    expect(reply.request.body.message).toBe('An update');
    expect(reply.request.body.revision).toBe(1);
    reply.flush({ ...ticket, revision: 2 });
    await render();
    expect(root.textContent).toContain('Case updated');
    await click('Close case view');
    expect(root.textContent).not.toContain(id);
  });

  it('ignores unknown topics, sends a private key only as a header and hides whether a case exists', async () => {
    await start('?kind=staff&instance=missing');
    await click('Track a request');
    await input('#ticket', id);
    await input('#key', key);
    await click('Open case');
    const req = http.expectOne(api + '/' + id);
    expect(req.request.headers.get('X-Case-Key')).toBe(key);
    expect(req.request.redirect).toBe('error');
    req.flush(
      { detail: 'Wrong key for existing record' },
      { status: 404, statusText: 'Not found' }
    );
    await render();
    expect(root.textContent).not.toContain('Wrong key');
    expect(root.textContent).toContain('couldn’t open');
    expect(location.href).not.toContain(key);
    await click('Open case');
    http.expectOne(api + '/' + id).flush({ ...ticket, status: 'closed', actions: ['appeal'] });
    await render();
    await click('Appeal');
    await input('#message', 'Please review');
    await click('Confirm');
    const post = http.expectOne(api + '/' + id + '/messages');
    expect(post.request.body.action).toBe('appeal');
    post.flush(null, { status: 409, statusText: 'Conflict' });
    await render();
    await click('Reload case');
    http.expectOne(api + '/' + id).flush({ ...ticket, actions: [] });
    await render();
    expect(root.textContent).not.toContain('Appeal');
  });
});
