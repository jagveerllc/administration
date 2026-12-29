import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app';
import { Manifest, OperatorApi, Row } from './core/api';
import { Session } from './core/session';

// Fictional fixtures. Nothing here is compiled into the production application.
const manifest: Manifest = {
  version: 1,
  instanceId: 'east',
  manifestSha256: 'a'.repeat(64),
  resources: [
    {
      id: 'loans',
      label: 'Telescope loans',
      description: 'Review requests for instruments.',
      columns: [
        { key: 'instrumentName', label: 'Instrument' },
        { key: 'note', label: 'Note' },
      ],
      actions: [
        {
          id: 'grant',
          label: 'Grant loan',
          description: 'Reserve the instrument.',
          requiresReason: true,
        },
        { id: 'return', label: 'Mark returned', description: '', requiresReason: false },
      ],
    },
  ],
};
const row: Row = {
  id: 'request_1',
  revision: 'r-1',
  values: { instrumentName: 'Reflector', note: '<img src="https://invalid.test/action">' },
  actions: ['grant', 'unknown'],
};
const path = '/api/instances/east/resources/loans';
const session = {
  operator: signal<string | null>('Night shift'),
  start: vi.fn(),
  login: vi.fn(),
  busy: signal(false),
  config: signal({}),
  issue: signal(''),
  expire: vi.fn(() => session.operator.set(null)),
  access: () => 'spec-token',
};

describe('Operator console', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<App>;
  let root: HTMLElement;
  let api: OperatorApi;
  beforeEach(() => {
    session.operator.set('Night shift');
    TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: Session, useValue: session },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    api = TestBed.inject(OperatorApi);
  });
  afterEach(() => {
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
    vi.clearAllMocks();
  });

  async function render() {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    fixture.detectChanges();
  }
  function button(label: string) {
    const match = [...root.querySelectorAll('button')].find((b) =>
      b.textContent.trim().startsWith(label)
    );
    if (!match) throw new Error('Button missing: ' + label);
    return match;
  }
  async function click(label: string) {
    button(label).click();
    await render();
  }
  function input(selector: string, value: string) {
    const field = root.querySelector<HTMLInputElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  async function start() {
    fixture = TestBed.createComponent(App);
    root = fixture.nativeElement;
    fixture.detectChanges();
    const listing = http.expectOne('/api/instances');
    const request = listing.request;
    expect(request.headers.get('Authorization')).toBe('Bearer spec-token');
    expect(request.cache).toBe('no-store');
    expect(request.credentials).toBe('omit');
    expect(request.redirect).toBe('error');
    return listing;
  }
  async function list() {
    const listing = await start();
    listing.flush({
      items: [
        { id: 'east', name: 'East Observatory' },
        { id: 'west', name: 'West Observatory' },
      ],
    });
    await render();
    http.expectOne('/api/instances/east/manifest').flush(manifest);
    await render();
    http.expectOne(path).flush({ items: [row], nextCursor: null });
    await render();
  }

  async function submit() {
    await list();
    await click('Review');
    await click('Grant loan');
    expect(button('Confirm change').disabled).toBe(true);
    input('#reason', '   ');
    await render();
    expect(button('Confirm change').disabled).toBe(true);
    input('#reason', '  Reserved for class  ');
    await render();
    const confirm = button('Confirm change');
    confirm.click();
    confirm.click();
    await render();
    return http.expectOne({ method: 'POST', url: path + '/actions/grant' });
  }

  it('never loads instances on the public gate', async () => {
    session.operator.set(null);
    fixture = TestBed.createComponent(App);
    root = fixture.nativeElement;
    fixture.detectChanges();
    await click('Sign in');
    expect(session.login).toHaveBeenCalledOnce();
  });

  it('only renders provider text and offers actions present on both resource and record', async () => {
    await list();
    await click('Review');
    const dialog = root.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector('img')).toBeNull();
    expect(dialog.textContent).toContain(row.values['note']);
    expect(dialog.textContent).toContain('Grant loan');
    expect(dialog.textContent).not.toContain('Mark returned');
    expect(dialog.textContent).not.toContain('unknown');
    await click('Grant loan');
    await click('Back');
    await click('Close');
  });

  it('searches and paginates without putting sensitive text in browser navigation', async () => {
    await list();
    input('#search', 'star & moon');
    await render();
    await click('Search');
    http.expectOne(path + '?q=star%20%26%20moon').flush({ items: [row], nextCursor: 'x+1' });
    await render();
    await click('Load more');
    http
      .expectOne(path + '?q=star%20%26%20moon&cursor=x%2B1')
      .flush({ items: [{ ...row, id: 'request_2' }], nextCursor: null });
    await render();
    expect(root.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(location.search).toBe('');
  });

  it('ignores a late response from an instance after switching', async () => {
    await list();
    await click('Refresh');
    const previous = http.expectOne(path);
    const select = root.querySelector('select')!;
    select.value = 'west';
    select.dispatchEvent(new Event('change'));
    await render();
    http.expectOne('/api/instances/west/manifest').flush({ ...manifest, instanceId: 'west' });
    await render();
    http.expectOne('/api/instances/west/resources/loans').flush({ items: [], nextCursor: null });
    previous.flush({ items: [row], nextCursor: null });
    await render();
    expect(root.textContent).not.toContain('Reflector');
    expect(root.textContent).toContain('No records to review');
  });

  it('retries an unknown outcome with exactly the same id and shows only a matching receipt', async () => {
    const first = await submit();
    const body = first.request.body;
    expect(body).toEqual({
      itemId: row.id,
      revision: row.revision,
      manifestSha256: manifest.manifestSha256,
      reason: 'Reserved for class',
      requestId: expect.stringMatching(/^[a-f0-9-]{36}$/),
    });
    first.flush(
      { code: 'provider-unavailable', detail: 'Lost connection.' },
      { status: 503, statusText: 'Unavailable' }
    );
    await render();
    expect(root.querySelector('textarea')?.readOnly).toBe(true);
    await click('Retry request');
    const retry = http.expectOne(path + '/actions/grant');
    expect(retry.request.body).toEqual(body);
    const receipt = { status: 'applied', message: 'Telescope reserved.', revision: 'r-2' };
    retry.flush({ ...receipt, requestId: 'unrelated' });
    await render();
    expect(root.textContent).not.toContain('Change applied');
    await click('Retry request');
    const final = http.expectOne(path + '/actions/grant');
    expect(final.request.body).toEqual(body);
    final.flush({ ...receipt, requestId: body.requestId });
    await render();
    http.expectOne(path).flush({ items: [], nextCursor: null });
    await render();
    expect(root.textContent).toContain('Change applied');
    expect(root.textContent).toContain('Telescope reserved.');
    await click('Done');
    expect(root.querySelector('[role="dialog"]')).toBeNull();
  });

  it('reloads discovery and requires fresh review when the approved manifest changes', async () => {
    const first = await submit();
    expect(first.request.body.manifestSha256).toBe(manifest.manifestSha256);
    first.flush({ code: 'stale-manifest' }, { status: 409, statusText: 'Conflict' });
    await render();
    expect(root.textContent).not.toContain('Retry request');
    await click('Reload service');
    const next = 'b'.repeat(64);
    http.expectOne('/api/instances/east/manifest').flush({ ...manifest, manifestSha256: next });
    await render();
    http.expectOne(path).flush({ items: [row], nextCursor: null });
    await render();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    http.expectNone(path + '/actions/grant');
    await click('Review');
    await click('Grant loan');
    input('#reason', 'Reviewed new action');
    await render();
    await click('Confirm change');
    const updated = http.expectOne(path + '/actions/grant');
    expect(updated.request.body.manifestSha256).toBe(next);
    expect(updated.request.body.requestId).not.toBe(first.request.body.requestId);
    updated.flush(null, { status: 403, statusText: 'Forbidden' });
    await render();
  });

  it('requires review of the current revision after conflict', async () => {
    const request = await submit();
    request.flush(
      { code: 'item-changed', detail: 'Changed elsewhere.' },
      { status: 409, statusText: 'Conflict' }
    );
    await render();
    expect(root.textContent).toContain('Changed elsewhere.');
    expect(root.textContent).not.toContain('Retry request');
    await click('Reload records');
    http.expectOne(path).flush({ items: [], nextCursor: null });
    await render();
    expect(root.querySelector('[role="dialog"]')).toBeNull();
  });

  it('requests fresh login without silently resending a command', async () => {
    const request = await submit();
    request.flush({ code: 'recent-sign-in-required' }, { status: 403, statusText: 'Forbidden' });
    await render();
    await click('Sign in again');
    expect(session.login).toHaveBeenCalledOnce();
  });

  it('discards the operator view when restored from the browser history cache', async () => {
    await list();
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    await render();
    expect(session.expire).toHaveBeenCalledOnce();
    expect(root.textContent).not.toContain('Reflector');
  });

  it('discards the signed-in view on a 401', async () => {
    await list();
    await click('Refresh');
    http.expectOne(path).flush(null, { status: 401, statusText: 'Unauthorized' });
    await render();
    expect(session.expire).toHaveBeenCalledOnce();
    expect(root.textContent).not.toContain('Reflector');
    expect(root.textContent).toContain('Operator sign-in');
  });

  it('collects only declared fields, preserves dates in UTC and requires every mandatory field', async () => {
    const listing = await start();
    listing.flush({ items: [{ id: 'east', name: 'East' }] });
    await render();
    const resource = manifest.resources[0];
    const fields = [
      { key: 'instrumentName', label: 'Instrument', type: 'text', required: true, maxLength: 40 },
      { key: 'starts', label: 'Starts', type: 'datetime', required: true, maxLength: 35 },
      { key: 'optional', label: 'Note', type: 'textarea', required: false, maxLength: 400 },
    ];
    http.expectOne('/api/instances/east/manifest').flush({
      ...manifest,
      resources: [
        {
          ...resource,
          columns: [...resource.columns, { key: 'starts', label: 'Starts' }],
          actions: [{ ...resource.actions[0], fields }],
        },
      ],
    });
    await render();
    http.expectOne(path).flush({
      items: [{ ...row, values: { ...row.values, starts: '2030-01-01T02:00:00Z' } }],
      nextCursor: null,
    });
    await render();
    await click('Review');
    await click('Grant loan');
    expect(root.querySelector<HTMLInputElement>('#change-instrumentName')?.value).toBe('Reflector');
    input('#reason', 'Reviewed');
    input('#change-instrumentName', ' ');
    await render();
    expect(button('Confirm change').disabled).toBe(true);
    input('#change-instrumentName', 'New name');
    await render();
    await click('Confirm change');
    const post = http.expectOne(path + '/actions/grant');
    expect(post.request.body.values).toEqual({
      instrumentName: 'New name',
      starts: '2030-01-01T02:00:00.000Z',
      optional: '',
    });
    post.flush(null, { status: 400, statusText: 'Invalid' });
    await render();
  });

  it('loads only authorized cases and refreshes on a stale revision', async () => {
    session.config.set({ casesEnabled: true });
    await list();
    await click('Cases');
    const id = '12345678-0000-4000-8000-abc123abc123';
    const record = {
      id,
      kind: 'privacy',
      status: 'review',
      instance: 'east',
      categories: ['privacy'],
      revision: 4,
      messages: [],
      receivedAt: new Date().toISOString(),
      actions: ['hold', 'unknown'],
      priority: 'specialist',
      held: false,
    };
    http.expectOne('/api/cases').flush({ items: [record] });
    await render();
    await click('Privacy request');
    http.expectOne('/api/cases/' + id).flush(record);
    await render();
    expect(root.textContent).not.toContain('unknown');
    await click('Place hold');
    input('#message', 'Pending review');
    await render();
    await click('Confirm');
    const post = http.expectOne('/api/cases/' + id + '/actions');
    expect(post.request.headers.get('Authorization')).toBe('Bearer spec-token');
    expect(post.request.body.action).toBe('hold');
    expect(post.request.body.revision).toBe(4);
    post.flush(null, { status: 409, statusText: 'Conflict' });
    await render();
    await click('Reload case');
    http.expectOne('/api/cases/' + id).flush({ ...record, actions: ['release'], held: true });
    await render();
    expect(root.textContent).toContain('Preservation hold active');
    expect(root.textContent).toContain('Release hold');
    session.config.set({});
  });

  it('rejects path injection and oversized search inputs before transport', async () => {
    await expect(api.manifest('../admin')).rejects.toThrow();
    await expect(api.page('east', 'a/../../b', '')).rejects.toThrow();
    await expect(api.page('east', 'loans', 'x'.repeat(101))).rejects.toThrow();
    await expect(api.page('east', 'loans', '', 'y'.repeat(513))).rejects.toThrow();
  });

  it('rejects a foreign or incompatible manifest', async () => {
    for (const invalid of [
      { ...manifest, instanceId: 'west' },
      { ...manifest, version: 2 },
      { ...manifest, manifestSha256: undefined },
      { ...manifest, manifestSha256: 'X'.repeat(64) },
      { ...manifest, resources: [{ ...manifest.resources[0], id: '../malformed' }] },
    ]) {
      const operation = api.manifest('east');
      http.expectOne('/api/instances/east/manifest').flush(invalid);
      await expect(operation).rejects.toThrow();
    }
  });
});
