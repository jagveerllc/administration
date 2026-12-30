import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { type Routes } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import type { AuthUser } from '@jagveerllc/platform/auth';
import type { PlatformConfig } from '@jagveerllc/platform/config';
import { vi } from 'vitest';
import { Session, type SignIn } from './session';
import { siteConfig } from './site';

/** A session without an identity provider. */
export function fakeSession(name: string | null) {
  const user = signal<AuthUser | null>(
    name === null ? null : { sub: 'person-1', name, email: null, picture: null }
  );
  const session = {
    user,
    isAuthenticated: () => user() !== null,
    loading: signal(false),
    leaving: signal(false),
    issue: signal(''),
    init: vi.fn(() => Promise.resolve()),
    login: vi.fn(() => Promise.resolve()),
    logout: vi.fn(() => Promise.resolve()),
    returned: vi.fn(() => Promise.resolve()),
    expire: vi.fn(() => user.set(null)),
    request: async <T>(send: (headers: { Authorization: string }) => Promise<T>): Promise<T> => {
      try {
        return await send({ Authorization: 'Bearer spec-token' });
      } catch (error) {
        if ((error as { status?: number }).status === 401) session.expire();
        throw error;
      }
    },
    getAccessToken: () => Promise.resolve('spec-token'),
    refreshToken: () => Promise.resolve(false),
    tokenReplaced: () => Promise.resolve(false),
  };
  return session;
}

/** One of the two sites in a test, as a person uses it. */
export class TestSite {
  private constructor(
    private readonly harness: RouterTestingHarness,
    readonly session: ReturnType<typeof fakeSession>,
    readonly http: HttpTestingController
  ) {}

  static async open(
    config: PlatformConfig,
    routes: Routes,
    signIn: SignIn,
    {
      name = null,
      path = '/',
      opened = location.origin + '/',
    }: { name?: string | null; path?: string; opened?: string } = {}
  ): Promise<TestSite> {
    const session = fakeSession(name);
    TestBed.configureTestingModule({
      providers: [
        ...siteConfig(config, routes, signIn, new URL(opened)).providers,
        provideHttpClientTesting(),
        { provide: Session, useValue: session },
      ],
    });
    const harness = await RouterTestingHarness.create(path);
    const site = new TestSite(harness, session, TestBed.inject(HttpTestingController));
    await site.settle();
    return site;
  }

  get root(): HTMLElement {
    return this.harness.fixture.nativeElement as HTMLElement;
  }

  get text(): string {
    return this.root.textContent ?? '';
  }

  /** Lets what was answered or pressed reach the page. */
  async settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await this.harness.fixture.whenStable();
    this.harness.detectChanges();
  }

  async go(path: string): Promise<void> {
    await this.harness.navigateByUrl(path);
    await this.settle();
  }

  /** The button, tab or link that begins with these words. */
  control(words: string, within = ''): HTMLButtonElement {
    const match = [
      ...this.root.querySelectorAll<HTMLButtonElement>(`${within} :is(button, a)`),
    ].find((item) => item.textContent.trim().startsWith(words));
    if (!match) throw new Error(`Nothing to press: ${words}`);
    return match;
  }

  has(words: string, within = ''): boolean {
    try {
      return !!this.control(words, within);
    } catch {
      return false;
    }
  }

  async press(words: string, within = ''): Promise<void> {
    this.control(words, within).click();
    await this.settle();
  }

  async fill(selector: string, value: string): Promise<void> {
    const field = this.root.querySelector<HTMLInputElement>(selector);
    if (!field) throw new Error(`No field: ${selector}`);
    field.value = value;
    field.dispatchEvent(
      new Event(field.localName === 'select' ? 'change' : 'input', { bubbles: true })
    );
    await this.settle();
  }

  async answer(url: string, body: unknown, status = 200): Promise<void> {
    this.http.expectOne(url).flush(body as object, { status, statusText: 'Answer' });
    await this.settle();
  }
}
