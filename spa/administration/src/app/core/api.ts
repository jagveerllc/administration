import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Session, privateRequest } from '../../../shared/session';

export interface Instance {
  id: string;
  name: string;
}
export interface Field {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'datetime';
  maxLength: number;
  required: boolean;
}
/** What an action does, for its place on the page. */
export type ActionKind = 'create' | 'approve' | 'reject' | 'remove';
export interface Action {
  fields?: Field[] | null;
  kind?: ActionKind | null;
  id: string;
  label: string;
  description: string;
  requiresReason: boolean;
}
export interface Resource {
  id: string;
  label: string;
  description: string;
  /** The heading it stands under in the service's navigation. */
  group?: string | null;
  /** The tabs its records are sorted into. A queue holds what waits for an operator. */
  views?: { id: string; label: string; queue?: boolean }[] | null;
  columns: { key: string; label: string; type?: 'link' | null }[];
  actions: Action[];
}
export interface Manifest {
  version: 1;
  instanceId: string;
  manifestSha256: string;
  resources: Resource[];
}
export interface Row {
  id: string;
  revision: string;
  values: Record<string, string>;
  actions: string[];
}
export interface Command {
  readonly values?: Record<string, string>;
  readonly itemId: string;
  readonly manifestSha256: string;
  readonly revision: string;
  readonly reason: string;
  readonly requestId: string;
}
export interface Receipt {
  requestId: string;
  status: 'applied';
  message: string;
  revision: string;
}

function text(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

function identifier(value: string): boolean {
  return text(value) && /^[a-z][a-z0-9-]{0,62}$/.test(value);
}

function check(ok: boolean): void {
  if (!ok) throw new Error($localize`The operator API returned an invalid response.`);
}

function unique<T>(values: T[], key: (item: T) => string): boolean {
  return Array.isArray(values) && new Set(values.map(key)).size === values.length;
}

function key(name: string): boolean {
  return (
    text(name) &&
    !['constructor', 'prototype'].includes(name) &&
    /^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(name)
  );
}
function fieldsOk(fields: Field[] | undefined | null): boolean {
  return (
    fields == null ||
    (unique(fields, (f) => f.key) &&
      fields.length > 0 &&
      fields.length <= 12 &&
      fields.reduce((total, f) => total + f.maxLength, 0) <= 4000 &&
      fields.every(
        (f) =>
          key(f.key) &&
          text(f.label) &&
          typeof f.required === 'boolean' &&
          Number.isInteger(f.maxLength) &&
          f.maxLength > 0 &&
          f.maxLength <= 2000 &&
          (f.type === 'text' ||
            f.type === 'textarea' ||
            (f.type === 'datetime' && f.maxLength === 35))
      ))
  );
}

const kinds: unknown[] = [null, undefined, 'create', 'approve', 'reject', 'remove'];

function validResource(resource: Resource): boolean {
  const { columns, actions, views, group } = resource;
  return (
    identifier(resource.id) &&
    text(resource.label) &&
    typeof resource.description === 'string' &&
    (group == null || text(group)) &&
    (views == null ||
      (unique(views, (v) => v.id) &&
        views.length > 1 &&
        views.length <= 6 &&
        views.every(
          (v) => identifier(v.id) && text(v.label) && [undefined, true, false].includes(v.queue)
        ))) &&
    unique(columns, (c) => c.key) &&
    columns.length > 0 &&
    columns.length <= 12 &&
    columns.every((c) => key(c.key) && text(c.label) && (c.type == null || c.type === 'link')) &&
    unique(actions, (a) => a.id) &&
    actions.every(
      (a) =>
        identifier(a.id) &&
        fieldsOk(a.fields) &&
        kinds.includes(a.kind) &&
        a.id !== 'read' &&
        text(a.label) &&
        typeof a.description === 'string' &&
        typeof a.requiresReason === 'boolean'
    )
  );
}

function opaque(value: string): boolean {
  return text(value) && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function cell(row: Row, key: string): string {
  return Object.hasOwn(row.values, key) ? row.values[key] : '';
}

/** What a record is called: its first column. */
export function nameOf(resource: Resource, row: Row): string {
  return cell(row, resource.columns[0].key) || row.id;
}

@Injectable({ providedIn: 'root' })
export class OperatorApi {
  private readonly session = inject(Session);
  private readonly http = inject(HttpClient);

  async instances(): Promise<Instance[]> {
    const { items } = await this.request<{ items: Instance[] }>([]);
    check(unique(items, (x) => x.id) && items.every((x) => identifier(x.id) && text(x.name)));
    return items;
  }

  async manifest(instance: string): Promise<Manifest> {
    const manifest = await this.request<Manifest>([instance, 'manifest']);
    check(
      manifest.version === 1 &&
        manifest.instanceId === instance &&
        typeof manifest.manifestSha256 === 'string' &&
        /^[0-9a-f]{64}$/.test(manifest.manifestSha256) &&
        unique(manifest.resources, (r) => r.id) &&
        manifest.resources.every(validResource)
    );
    return manifest;
  }

  async page(
    instance: string,
    resource: string,
    { query = '', view, cursor }: { query?: string; view?: string; cursor?: string }
  ) {
    const params: Record<string, string> = {};
    if (query.trim()) params['q'] = query.trim();
    if (view) params['view'] = view;
    if (cursor) params['cursor'] = cursor;
    check(
      query.trim().length <= 100 && (!view || identifier(view)) && (!cursor || cursor.length <= 512)
    );
    const page = await this.request<{ items: Row[]; nextCursor: string | null }>(
      [instance, 'resources', resource],
      params
    );
    const { items, nextCursor } = page;
    check(
      unique(items, (x) => x.id) &&
        items.every(
          (x) =>
            opaque(x.id) &&
            opaque(x.revision) &&
            x.values &&
            typeof x.values === 'object' &&
            !Array.isArray(x.values) &&
            Object.values(x.values).every((v) => typeof v === 'string') &&
            Array.isArray(x.actions) &&
            x.actions.every(identifier)
        ) &&
        (nextCursor === null ||
          (text(nextCursor) && nextCursor.length <= 512 && cursor !== nextCursor))
    );
    return page;
  }

  async apply(instance: string, resource: string, action: string, body: Command): Promise<Receipt> {
    const receipt = await this.request<Receipt>(
      [instance, 'resources', resource, 'actions', action],
      {},
      body
    );
    check(
      receipt.requestId === body.requestId &&
        receipt.status === 'applied' &&
        typeof receipt.message === 'string' &&
        opaque(receipt.revision)
    );
    return receipt;
  }

  // The bearer token can only reach these same-origin, non-redirecting endpoints.
  // Item IDs, revisions and search terms never become path components.
  private async request<T>(
    segments: string[],
    params: Record<string, string> = {},
    body?: Command
  ): Promise<T> {
    check(segments.every(identifier));
    const url = ['/api/instances', ...segments].join('/');
    try {
      return await firstValueFrom(
        this.http.request<T>(body ? 'POST' : 'GET', url, {
          ...privateRequest,
          params,
          body,
          headers: this.session.authorization(),
        })
      );
    } catch (failure) {
      if (failure instanceof HttpErrorResponse && failure.status === 401) this.session.expire();
      throw failure;
    }
  }
}
