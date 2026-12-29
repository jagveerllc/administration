import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import type { TestSite } from '../../shared/testing';
import { OperatorApi } from './core/api';
import { manifest, openConsole, row } from './testing';

const path = '/api/instances/east/resources/loans';
const grant = path + '/actions/grant';

describe('The services in the console', () => {
  let site: TestSite;
  afterEach(() => site.http.verify());

  async function records(
    options: Parameters<typeof openConsole>[0] = {},
    items: unknown[] = [row]
  ) {
    site = await openConsole(options);
    await site.answer(path, { items, nextCursor: null });
  }

  /** Writes the reason for the first action, and sends it twice in a row. */
  async function submit() {
    await records();
    await site.press('Open', 'tbody');
    await site.press('Grant loan');
    const confirm = () => site.control('Grant loan', '.dialog-footer');
    expect(confirm().disabled).toBe(true);
    await site.fill('#reason', '   ');
    expect(confirm().disabled).toBe(true);
    await site.fill('#reason', '  Reserved for class  ');
    confirm().click();
    confirm().click();
    await site.settle();
    return site.http.expectOne({ method: 'POST', url: grant });
  }

  it('asks each service with the operator’s token, and never in a way that could leak it', async () => {
    site = await openConsole({ path: '/' });
    await site.go('/services/east/loans');
    const { request } = site.http.expectOne(path);
    expect(request.headers.get('Authorization')).toBe('Bearer spec-token');
    expect(request.cache).toBe('no-store');
    expect(request.credentials).toBe('omit');
    expect(request.redirect).toBe('error');
  });

  it('lists what every service offers, and keeps one that is offline apart', async () => {
    site = await openConsole({ path: '/', first: { version: 9 } });
    const [east, west] = site.root.querySelectorAll('app-overview .card');
    expect(east.textContent).toContain('Try again');
    expect(west.textContent).toContain('Instruments');
    expect(west.querySelector('a')?.getAttribute('href')).toContain('/services/west/loans');
    await site.press('Try again');
    await site.answer('/api/instances/east/manifest', manifest);
    expect(east.querySelector('a')?.getAttribute('href')).toContain('/services/east/loans');
  });

  it('opens the first part of a service at the service’s own address', async () => {
    site = await openConsole({ path: '/services/east' });
    await site.answer(path, { items: [], nextCursor: null });
    expect(site.root.querySelector('h1')?.textContent).toBe('Telescope loans');
    expect(site.text).toContain('Nothing here right now');
  });

  it('shows provider text as text, and only actions of both the resource and the record', async () => {
    await records();
    expect(site.root.querySelector('main img')).toBeNull();
    await site.press('Open', 'tbody');
    const dialog = site.root.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector('img')).toBeNull();
    expect(dialog.textContent).toContain(row.values['note']);
    expect(dialog.textContent).toContain('Grant loan');
    expect(dialog.textContent).not.toContain('Mark returned');
    expect(dialog.textContent).not.toContain('unknown');
    await site.press('Grant loan');
    await site.press('Back');
    await site.press('Close', '.dialog-footer');
    expect(site.root.querySelector('[role="dialog"]')).toBeNull();
  });

  it('keeps what decides, what changes and what takes away apart', async () => {
    const [resource] = manifest.resources;
    const actions = (['approve', 'reject', 'remove', 'create', null] as const).map((kind) => ({
      ...resource.actions[0],
      id: kind ?? 'edit',
      label: 'Do ' + (kind ?? 'edit'),
      kind,
    }));
    await records({ first: { ...manifest, resources: [{ ...resource, actions }] } }, [
      { ...row, actions: ['approve', 'reject', 'remove', 'edit'] },
    ]);
    expect(site.has('Do create', '.page-actions')).toBe(true);
    await site.press('Open', 'tbody');
    expect(site.control('Do approve', '.dialog-footer').className).toContain('btn-primary');
    expect(site.control('Do reject', '.dialog-footer').className).toContain('btn-danger');
    expect(site.has('Do edit', '[aria-labelledby="changes"]')).toBe(true);
    expect(site.has('Do remove', '[aria-labelledby="changes"]')).toBe(false);
    await site.press('Do remove', '[aria-labelledby="removals"]');
    expect(site.control('Do remove', '.dialog-footer').className).toContain('btn-danger');
    await site.press('Back');
    await site.press('Close', '.dialog-footer');

    await site.press('Do create');
    await site.fill('#reason', 'New');
    await site.press('Do create', '.dialog-footer');
    const post = site.http.expectOne(path + '/actions/create');
    expect(post.request.body).toMatchObject({ itemId: 'new', revision: 'new' });
  });

  it('sorts records into the views of the service', async () => {
    const [resource] = manifest.resources;
    const views = [
      { id: 'waiting', label: 'Waiting' },
      { id: 'history', label: 'History' },
    ];
    site = await openConsole({ first: { ...manifest, resources: [{ ...resource, views }] } });
    await site.answer(path + '?view=waiting', { items: [row], nextCursor: null });
    await site.press('History');
    await site.answer(path + '?view=history', { items: [], nextCursor: null });
    expect(site.control('History').getAttribute('aria-selected')).toBe('true');
    expect(site.text).not.toContain('Reflector');
  });

  it('searches and pages without putting the words into the address', async () => {
    await records();
    await site.fill('#search', 'star & moon');
    await site.press('Search');
    await site.answer(path + '?q=star%20%26%20moon', { items: [row], nextCursor: 'x+1' });
    await site.press('Load more');
    await site.answer(path + '?q=star%20%26%20moon&cursor=x%2B1', {
      items: [{ ...row, id: 'request_2' }],
      nextCursor: null,
    });
    expect(site.root.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(location.href).not.toContain('moon');
  });

  it('drops the late answer of a service that was left', async () => {
    await records();
    await site.press('Refresh');
    const previous = site.http.expectOne(path);
    await site.press('West Observatory');
    await site.answer('/api/instances/west/resources/loans', { items: [], nextCursor: null });
    previous.flush({ items: [row], nextCursor: null });
    await site.settle();
    expect(site.text).not.toContain('Reflector');
    expect(site.text).toContain('Nothing here right now');
  });

  it('retries an unknown outcome with the same request, and shows only its own receipt', async () => {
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
    await site.settle();
    expect(site.root.querySelector('textarea')?.readOnly).toBe(true);
    await site.press('Retry request');
    const receipt = { status: 'applied', message: 'Telescope reserved.', revision: 'r-2' };
    const retry = site.http.expectOne(grant);
    expect(retry.request.body).toEqual(body);
    retry.flush({ ...receipt, requestId: 'unrelated' });
    await site.settle();
    expect(site.text).not.toContain('Telescope reserved.');
    await site.press('Retry request');
    const final = site.http.expectOne(grant);
    expect(final.request.body).toEqual(body);
    final.flush({ ...receipt, requestId: body.requestId });
    await site.settle();
    await site.answer(path, { items: [], nextCursor: null });
    expect(site.text).toContain('Telescope reserved.');
    await site.press('Close', '.dialog-footer');
    expect(site.root.querySelector('[role="dialog"]')).toBeNull();
  });

  it('asks the service again and starts over when its approved manifest changed', async () => {
    const first = await submit();
    first.flush({ code: 'stale-manifest' }, { status: 409, statusText: 'Conflict' });
    await site.settle();
    expect(site.has('Retry request')).toBe(false);
    await site.press('Reload service');
    const next = 'b'.repeat(64);
    await site.answer('/api/instances/east/manifest', { ...manifest, manifestSha256: next });
    await site.answer(path, { items: [row], nextCursor: null });
    expect(site.root.querySelector('[role="dialog"]')).toBeNull();
    site.http.expectNone(grant);
    await site.press('Open', 'tbody');
    await site.press('Grant loan');
    await site.fill('#reason', 'Reviewed new action');
    await site.press('Grant loan', '.dialog-footer');
    const updated = site.http.expectOne(grant).request.body;
    expect(updated.manifestSha256).toBe(next);
    expect(updated.requestId).not.toBe(first.request.body.requestId);
  });

  it('has the current revision reviewed after a conflict', async () => {
    const request = await submit();
    request.flush(
      { code: 'item-changed', detail: 'Changed elsewhere.' },
      { status: 409, statusText: 'Conflict' }
    );
    await site.settle();
    expect(site.text).toContain('Changed elsewhere.');
    expect(site.has('Retry request')).toBe(false);
    await site.press('Reload records');
    await site.answer(path, { items: [], nextCursor: null });
    expect(site.root.querySelector('[role="dialog"]')).toBeNull();
  });

  it('asks to sign in again without sending the change by itself', async () => {
    const request = await submit();
    request.flush({ code: 'recent-sign-in-required' }, { status: 403, statusText: 'Forbidden' });
    await site.settle();
    await site.press('Sign in again');
    expect(site.session.login).toHaveBeenCalledExactlyOnceWith('/services/east/loans');
  });

  it('takes everything away when the server no longer knows the session', async () => {
    await records();
    await site.press('Refresh');
    await site.answer(path, null, 401);
    expect(site.session.expire).toHaveBeenCalledOnce();
    expect(site.text).not.toContain('Reflector');
    expect(site.text).toContain('Sign in to Administration');
  });

  it('sends only declared fields, with times in UTC, once every required one is filled', async () => {
    const [resource] = manifest.resources;
    const fields = [
      { key: 'instrumentName', label: 'Instrument', type: 'text', required: true, maxLength: 40 },
      { key: 'starts', label: 'Starts', type: 'datetime', required: true, maxLength: 35 },
      { key: 'optional', label: 'Note', type: 'textarea', required: false, maxLength: 400 },
    ];
    await records(
      {
        first: {
          ...manifest,
          resources: [
            {
              ...resource,
              columns: [...resource.columns, { key: 'starts', label: 'Starts' }],
              actions: [{ ...resource.actions[0], fields }],
            },
          ],
        },
      },
      [{ ...row, values: { ...row.values, starts: '2030-01-01T02:00:00Z' } }]
    );
    expect(site.root.querySelector('tbody')?.textContent).not.toContain('2030-01-01T02:00:00Z');
    await site.press('Open', 'tbody');
    await site.press('Grant loan');
    expect(site.root.querySelector<HTMLInputElement>('#change-instrumentName')?.value).toBe(
      'Reflector'
    );
    await site.fill('#reason', 'Reviewed');
    await site.fill('#change-instrumentName', ' ');
    expect(site.control('Grant loan', '.dialog-footer').disabled).toBe(true);
    await site.fill('#change-instrumentName', 'New name');
    await site.press('Grant loan', '.dialog-footer');
    expect(site.http.expectOne(grant).request.body.values).toEqual({
      instrumentName: 'New name',
      starts: '2030-01-01T02:00:00.000Z',
      optional: '',
    });
  });

  it('refuses identifiers and searches that can’t be right before asking', async () => {
    await records();
    const api = TestBed.inject(OperatorApi);
    await expect(api.manifest('../admin')).rejects.toThrow();
    await expect(api.page('east', 'a/../../b', {})).rejects.toThrow();
    await expect(api.page('east', 'loans', { query: 'x'.repeat(101) })).rejects.toThrow();
    await expect(api.page('east', 'loans', { cursor: 'y'.repeat(513) })).rejects.toThrow();
    await expect(api.page('east', 'loans', { view: '../all' })).rejects.toThrow();
  });

  it('refuses the manifest of another service or of another version', async () => {
    await records();
    const api = TestBed.inject(OperatorApi);
    const [resource] = manifest.resources;
    for (const invalid of [
      { ...manifest, instanceId: 'west' },
      { ...manifest, version: 2 },
      { ...manifest, manifestSha256: undefined },
      { ...manifest, manifestSha256: 'X'.repeat(64) },
      { ...manifest, resources: [{ ...resource, id: '../malformed' }] },
      { ...manifest, resources: [{ ...resource, group: ' ' }] },
      { ...manifest, resources: [{ ...resource, views: [{ id: 'only', label: 'One' }] }] },
      {
        ...manifest,
        resources: [{ ...resource, actions: [{ ...resource.actions[0], kind: 'purge' }] }],
      },
    ]) {
      const operation = api.manifest('east');
      site.http.expectOne('/api/instances/east/manifest').flush(invalid);
      await expect(operation).rejects.toThrow();
    }
  });
});
