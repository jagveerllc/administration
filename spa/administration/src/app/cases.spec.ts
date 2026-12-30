import { afterEach, describe, expect, it } from 'vitest';
import type { TestSite } from '../../shared/testing';
import { openConsole } from './testing';

const id = '12345678-0000-4000-8000-abc123abc123';
const list = '/api/cases?status=attention';
const one = '/api/cases/' + id;
const act = one + '/actions';
const receivedAt = '2028-03-04T08:00:00Z';
const record = {
  id,
  kind: 'report',
  status: 'open',
  instance: 'east',
  categories: ['report'],
  revision: 1,
  messages: [] as unknown[],
  receivedAt,
  dueAt: null as string | null,
  actions: [] as string[],
  priority: 'routine',
  held: false,
  assignee: null as string | null,
  contact: null,
  representative: false,
  reference: 'a user supplied URL',
};
const queues = [
  { id: 'east', name: 'East Observatory' },
  { id: 'west', name: 'West Observatory' },
];

describe('The cases in the console', () => {
  let site: TestSite;
  afterEach(() => site.http.verify());

  async function cases(page: object = { items: [] }) {
    site = await openConsole({ casesEnabled: true, path: '/cases' });
    await site.answer(list, { queues, ...page });
  }

  async function open(item: object) {
    await cases({ items: [{ ...record, ...item }] });
    site.root.querySelector<HTMLElement>('app-case-row a')!.click();
    await site.settle();
    await site.answer(one, { ...record, ...item });
  }

  it('isn’t there when the installation has no cases', async () => {
    site = await openConsole({ path: '/' });
    expect(site.has('Cases', 'header')).toBe(false);
    expect(site.text).not.toContain('To do');
  });

  it('are on the overview with what waits, closed ones with a task left too', async () => {
    site = await openConsole({ casesEnabled: true, path: '/' });
    await site.answer(list, {
      items: [{ ...record, status: 'closed', dueAt: '2020-01-01T00:00:00Z' }],
    });
    expect(site.root.querySelector('[aria-labelledby="todo"]')?.textContent).toContain('Overdue');
  });

  it('have what is to do in one tab and what is done in the other', async () => {
    const dueAt = '2031-04-05T09:00:00Z';
    const left = '2020-01-01T00:00:00Z';
    await cases({
      items: [
        { ...record, dueAt, assignee: 'person-1' },
        { ...record, id: id.slice(0, -1) + '4', instance: 'west', status: 'closed', dueAt: left },
        { ...record, id: id.slice(0, -1) + '5', priority: 'urgent', reports: 3 },
      ],
    });
    const rows = () => [...site.root.querySelectorAll('app-case-row')].map((r) => r.textContent);
    expect(site.root.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
      'To do'
    );
    const [first, second, third] = rows();
    expect(first).toContain('East Observatory');
    expect(first).toContain('Assigned to you');
    expect(first).toContain('Due Apr 5');
    expect(second).toContain('West Observatory');
    expect(second).toContain('Closed');
    expect(second).toContain('Overdue: ');
    expect(third).toContain('Received Mar 4');
    expect(third).toContain('Urgent');
    expect(third).toContain('3 people reported it');
    await site.fill('#queue', 'west');
    await site.answer(list + '&instance=west', { items: [], queues });
    expect(site.text).toContain('Nothing to do');
    await site.press('History', '[role="tablist"]');
    await site.answer('/api/cases?status=closed&instance=west', {
      items: [
        { ...record, status: 'closed', priority: 'urgent', closedAt: '2028-03-05T08:00:00Z' },
      ],
      queues,
    });
    expect(rows()[0]).toContain('Closed Mar 5');
    expect(rows()[0]).not.toContain('Urgent');
  });

  it('refuses a list with something that isn’t a case', async () => {
    await cases({ items: [{ ...record, id: '../admin' }] });
    expect(site.text).toContain('Could not load the cases.');
  });

  it('tells the owner from the applicant, and shows a deadline after the case was closed', async () => {
    const dueAt = '2031-04-05T09:00:00Z';
    const message = (author: string, audience: string, revision: number, text: string) => ({
      author,
      audience,
      revision,
      message: text,
      at: receivedAt,
    });
    await open({
      status: 'closed',
      dueAt,
      duties: [{ duty: 'notice', dueAt }],
      messages: [
        message('applicant', 'applicant', 1, 'Report'),
        message('applicant', 'owner', 3, 'Appeal'),
        message('operator', 'owner', 4, 'Reviewed'),
        message('operator', 'applicant', 5, '<b>Done</b>'),
      ],
    });
    const messages = [...site.root.querySelectorAll('app-conversation li')].map(
      (item) => item.textContent
    );
    expect(messages[0]).toContain('Applicant');
    expect(messages[1]).toContain('Content owner');
    expect(messages[1]).not.toContain('Applicant');
    expect(messages[2]).toContain('Support, to the content owner');
    expect(messages[2]).not.toContain('Revision');
    expect(messages[3]).toContain('Support, to the applicant');
    expect(messages[3]).toContain('<b>Done</b>');
    const duty = site.root.querySelector('[aria-labelledby="tasks"] time');
    expect(duty?.getAttribute('datetime')).toBe(dueAt);
  });

  it('warns who reads the answer', async () => {
    await open({ actions: ['reply', 'note'], replyAudience: 'owner' });
    expect(site.text).toContain('Reply to the content owner');
    expect(site.text).toContain('Never identify the reporter.');
    expect(site.text).not.toContain('The applicant will see this message.');
  });

  it('says how the item is now, whatever this case decided', async () => {
    const decision = { hidden: true, at: receivedAt, position: 42, status: 'waiting' };
    const now = () => site.root.querySelector('[aria-labelledby="item"]')?.textContent;
    await open({ status: 'closed', itemDecision: decision });
    expect(now()).toContain('Hidden');
    expect(now()).toContain('hasn’t taken this decision over yet');
    await site.press('Refresh');
    await site.answer(one, {
      ...record,
      itemDecision: { ...decision, hidden: false, status: 'acknowledged' },
    });
    expect(now()).toContain('Visible');
    expect(now()).not.toContain('yet');
    await site.press('Refresh');
    await site.answer(one, record);
    expect(now()).toBeUndefined();
  });

  it('answers and closes with one message, and tells everybody who reported it', async () => {
    await open({ actions: ['reply', 'resolve', 'note'], reports: 3 });
    expect(site.root.querySelector('[aria-labelledby="details"]')?.textContent).toContain(
      '3 people'
    );
    expect(site.root.querySelector('[aria-labelledby="decision"]')).toBeNull();
    expect(site.text).toContain('Reply to everyone who reported it');
    expect(site.control('Send and close').disabled).toBe(true);
    await site.fill('#write-reply textarea', 'It works again');
    await site.press('Send and close');
    const first = site.http.expectOne(act);
    expect(first.request.body).toMatchObject({ action: 'resolve', message: 'It works again' });
    first.flush(null, { status: 503, statusText: 'Unavailable' });
    await site.settle();
    // What is sent again is what was sent, and nothing else can be meanwhile.
    expect(site.has('Send and close')).toBe(false);
    await site.press('Retry request');
    const retry = site.http.expectOne(act);
    expect(retry.request.body).toEqual(first.request.body);
    retry.flush({ ...record, revision: 2, status: 'closed' });
    await site.settle();
    expect(site.root.querySelector('#write-reply')).toBeNull();
  });

  it('has the words for the reporters ready when the item can stay', async () => {
    await open({ actions: ['restrict', 'restore'] });
    await site.press('Leave it visible');
    const field = site.root.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!;
    expect(field.value).toContain('it can stay');
    await site.press('Leave it visible', '.dialog-footer');
    const post = site.http.expectOne(act);
    expect(post.request.body).toMatchObject({ action: 'restore', message: field.value });
    post.flush({ ...record, revision: 2, status: 'closed' });
    await site.settle();
    expect(site.has('Leave it visible')).toBe(false);
  });

  it('records an earlier email receipt in UTC with a reason and no duty selector', async () => {
    await open({ actions: ['earlier-receipt', 'deadline/filing', 'complete/notice'] });
    expect(site.text).toContain('Review this report today');
    await site.press('Record earlier receipt');
    expect(site.root.querySelector('[role="dialog"] select')).toBeNull();
    const due = '[role="dialog"] input[name="due"]';
    const submit = site.control('Record earlier receipt', '.dialog-footer');
    await site.fill(due, '2028-03-06T09:00');
    await site.fill('[role="dialog"] textarea', 'Confirmed in mailbox');
    expect(submit.disabled).toBe(true);
    const earlier = '2028-03-01T09:00';
    await site.fill(due, earlier);
    await site.press('Record earlier receipt', '.dialog-footer');
    const post = site.http.expectOne(act);
    expect(post.request.body).toMatchObject({
      action: 'earlier-receipt',
      deadline: new Date(earlier).toISOString(),
      message: 'Confirmed in mailbox',
    });
    post.flush({ ...record, actions: ['complete/notice'], revision: 2 });
    await site.settle();
    await site.press('Close notice task');
    expect(site.text).toContain('Contact guests manually');
  });

  it.each([
    ['serving-checked', 'All paths returned 404'],
    ['not-applicable', 'Item belongs to a different service'],
  ])(
    'requires a %s outcome and private findings to close removal',
    async (removalOutcome, message) => {
      await open({ actions: ['complete/removal'] });
      await site.press('Close removal task');
      const submit = site.control('Close removal task', '.dialog-footer');
      await site.fill('[role="dialog"] textarea', message);
      expect(submit.disabled).toBe(true);
      await site.fill('[role="dialog"] select', removalOutcome);
      await site.press('Close removal task', '.dialog-footer');
      expect(site.http.expectOne(act).request.body).toMatchObject({
        action: 'complete/removal',
        message,
        removalOutcome,
      });
    }
  );

  it('explains both private checks and keeps their configured processor IDs', async () => {
    await open({
      kind: 'privacy',
      actions: ['confirm/service-records', 'confirm/external-copies'],
    });
    await site.press('Confirm service records');
    expect(site.text).toContain('ErasedAt separately from identity cleanup');
    await site.fill('[role="dialog"] textarea', 'Checked export ref 12');
    await site.press('Confirm service records', '.dialog-footer');
    const post = site.http.expectOne(act);
    expect(post.request.body.action).toBe('confirm/service-records');
    post.flush({ ...record, kind: 'privacy', actions: ['confirm/external-copies'], revision: 2 });
    await site.settle();
    await site.press('Confirm external copies');
    expect(site.text).toContain('processors, backups, holds and exceptions');
    expect(site.text).toContain('explain exclusions');
    await site.fill('[role="dialog"] textarea', 'Excluded under retention rule 8');
    await site.press('Confirm external copies', '.dialog-footer');
    expect(site.http.expectOne(act).request.body.action).toBe('confirm/external-copies');
  });

  it('keeps a draft of the answer out of the private note', async () => {
    await open({ actions: ['reply', 'note'], replyAudience: 'applicant' });
    await site.fill('#write-reply textarea', 'To the person');
    await site.press('Private note');
    const note = site.root.querySelector<HTMLTextAreaElement>('#write-note textarea')!;
    expect(note.value).toBe('');
    await site.fill('#write-note textarea', 'For us');
    await site.press('Add private note', '#write-note');
    const post = site.http.expectOne(act);
    expect(post.request.body).toMatchObject({ action: 'note', message: 'For us', revision: 1 });
    post.flush({ ...record, revision: 2, actions: ['reply', 'note'] });
    await site.settle();
    expect(note.value).toBe('');
    await site.press('Reply', '[role="tablist"]');
    expect(site.root.querySelector<HTMLTextAreaElement>('#write-reply textarea')?.value).toBe(
      'To the person'
    );
  });

  it('groups what the server allows by what it is for, and leaves out what it doesn’t know', async () => {
    await open({
      actions: ['restrict', 'dismiss', 'assign', 'hold', 'complete/notice', 'link-item', 'unknown'],
    });
    const names = (section: string) =>
      [...site.root.querySelectorAll(`${section} button`)].map((item) => item.textContent.trim());
    expect(names('[aria-labelledby="decision"]')).toEqual(['Hide the item', 'Refuse the request']);
    expect(site.control('Hide the item').className).toContain('btn-danger');
    expect(names('[aria-labelledby="tasks"]')).toEqual(['Close notice task']);
    expect(names('#more')).toEqual(['Assign to me', 'Verify and link item', 'Place hold']);
    expect(site.root.querySelector<HTMLDetailsElement>('#more')?.open).toBe(false);
    expect(site.text).not.toContain('unknown');
  });

  it('checks the product’s own ID separately, and sends deadlines in UTC', async () => {
    const target = '9514d060-0123-4000-baba-000000000a01';
    await open({ actions: ['link-item', 'deadline/notice'], verifiableKinds: ['title'] });
    await site.press('Verify and link item');
    const field = '[role="dialog"] input[name="itemId"]';
    expect(site.root.querySelector<HTMLInputElement>(field)?.value).toBe('');
    await site.fill(field, target.toUpperCase());
    await site.fill('[role="dialog"] textarea', 'Matched');
    await site.press('Verify and link item', '.dialog-footer');
    const link = site.http.expectOne(act);
    expect(link.request.body).toMatchObject({
      itemKind: 'title',
      itemId: target,
      revision: 1,
      action: 'link-item',
    });
    link.flush({ ...record, revision: 2, actions: ['deadline/notice', 'deadline/restoration'] });
    await site.settle();
    expect(site.root.querySelector('[role="dialog"]')).toBeNull();

    await site.press('Record deadline');
    await site.fill('[role="dialog"] select', 'deadline/restoration');
    const when = '2030-01-01T12:00';
    await site.fill('[role="dialog"] input[name="due"]', when);
    await site.fill('[role="dialog"] textarea', 'Approved by counsel');
    await site.press('Record deadline', '.dialog-footer');
    const due = site.http.expectOne(act);
    expect(due.request.body).toMatchObject({
      action: 'deadline/restoration',
      deadline: new Date(when).toISOString(),
      revision: 2,
    });
    expect(due.request.body.itemId).toBeUndefined();
  });

  it('reads the case again after somebody else changed it', async () => {
    await open({ kind: 'privacy', revision: 4, actions: ['hold'] });
    await site.press('Place hold');
    await site.fill('[role="dialog"] textarea', 'Pending review');
    await site.press('Place hold', '.dialog-footer');
    const post = site.http.expectOne(act);
    expect(post.request.headers.get('Authorization')).toBe('Bearer spec-token');
    expect(post.request.body).toMatchObject({ action: 'hold', revision: 4 });
    post.flush(null, { status: 409, statusText: 'Conflict' });
    await site.settle();
    expect(site.root.querySelector('[data-testid="close-dialog"]')).toBeNull();
    await site.press('Reload case');
    await site.answer(one, { ...record, actions: ['release'], held: true });
    expect(site.root.querySelector('[role="dialog"]')).toBeNull();
    expect(site.text).toContain('does not pause deletion in other services');
    expect(site.has('Release hold')).toBe(true);
  });

  it('retries an unknown outcome with the same request, and lets nothing else start meanwhile', async () => {
    await open({ actions: ['restrict', 'reply'] });
    await site.press('Hide the item');
    await site.fill('[role="dialog"] textarea', 'It breaks a rule');
    await site.press('Hide the item', '.dialog-footer');
    const first = site.http.expectOne(act);
    first.flush(null, { status: 503, statusText: 'Unavailable' });
    await site.settle();
    expect(site.control('Hide the item', 'aside').disabled).toBe(true);
    await site.press('Retry request');
    const retry = site.http.expectOne(act);
    expect(retry.request.body).toEqual(first.request.body);
    retry.flush({ ...record, revision: 2, actions: ['restrict', 'reply'] });
    await site.settle();
    expect(site.control('Hide the item', 'aside').disabled).toBe(false);
  });

  it('doesn’t say why a case can’t be opened', async () => {
    site = await openConsole({ casesEnabled: true, path: '/cases/' + id });
    await site.answer(one, { detail: 'private text' }, 404);
    expect(site.text).toContain('This case is unavailable.');
    expect(site.text).not.toContain('private text');
    await site.go('/cases/not-a-case');
    expect(site.text).toContain('This case is unavailable.');
  });

  it('shows a copy of the report only when asked, as text and pictures', async () => {
    const copies = one + '/copies';
    await open({ hasCopies: true });
    site.http.expectNone(copies);
    expect(site.root.querySelector('main img')).toBeNull();
    await site.press('Show what was reported');
    await site.answer(copies, null, 503);
    expect(site.text).toContain('Could not load what was reported');
    await site.press('Show what was reported');
    await site.answer(copies, [
      {
        at: receivedAt,
        copy: {
          url: 'javascript:alert(1)',
          text: '<img src="https://invalid.test/action">',
          images: [{ type: 'image/png', data: 'iVBORw0KGgo=' }],
          log: 'TypeError: x',
        },
      },
    ]);
    expect(site.text).toContain('<img src="https://invalid.test/action">');
    expect(site.root.querySelector('pre')?.textContent).toBe('TypeError: x');
    const pictures = [...site.root.querySelectorAll<HTMLImageElement>('main img')];
    expect(pictures.map(({ src }) => src)).toEqual(['data:image/png;base64,iVBORw0KGgo=']);
    expect(site.root.querySelector('article a')?.getAttribute('href')).toMatch(/^unsafe:/);
  });

  describe('Whether notices and decisions arrive', () => {
    const path = '/api/cases/health';
    const health = {
      dispatchConfigured: true,
      pending: 0,
      oldestPending: null,
      feeds: [{ instance: 'west', position: 21, acknowledged: 21, waitingSince: null }],
    };
    const shown = () => site.root.querySelector('app-queue-health')?.textContent.trim();

    it('is asked only when the server grants it', async () => {
      await cases();
      expect(shown()).toBeUndefined();
      site.http.expectNone(path);
    });

    it('is said only when something is late', async () => {
      await cases({ items: [], canReadCaseHealth: true });
      const read = site.http.expectOne(path);
      const { request } = read;
      expect(request.headers.get('Authorization')).toBe('Bearer spec-token');
      expect(request.cache).toBe('no-store');
      expect(request.redirect).toBe('error');
      read.flush({
        ...health,
        pending: 3,
        oldestPending: '2020-05-06T12:30:00Z',
        feeds: [
          {
            instance: 'west',
            position: 21,
            acknowledged: 16,
            waitingSince: '2020-05-07T12:30:00Z',
          },
          // Decided just now: the service asks every few seconds.
          {
            instance: 'east',
            position: 2,
            acknowledged: 1,
            waitingSince: new Date().toISOString(),
          },
        ],
      });
      await site.settle();
      expect(shown()).toContain('3 notices about cases couldn’t be sent, the first from May 6');
      expect(shown()).toContain('West Observatory hasn’t taken over any decision');
      expect(shown()).not.toContain('East Observatory');
      await site.press('Check again');
      await site.answer(path, health);
      expect(shown()).toBe('');
    });

    it('is never said to be fine after an incomplete answer, and ends with the right to see it', async () => {
      await cases({ items: [], canReadCaseHealth: true });
      await site.answer(path, { ...health, pending: -5 });
      expect(shown()).toContain('Could not check whether notices and decisions arrive.');
      await site.press('Try again');
      await site.answer(path, { ...health, dispatchConfigured: false, pending: 9 });
      expect(shown()).toContain('aren’t set up');
      await site.press('Check again');
      await site.answer(path, { detail: 'private text' }, 404);
      expect(site.text).not.toContain('private text');
      expect(shown()).toBeUndefined();
    });
  });
});
