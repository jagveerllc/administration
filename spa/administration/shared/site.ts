import { provideHttpClient, withNoXsrfProtection } from '@angular/common/http';
import {
  type ApplicationConfig,
  Injectable,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
  signal,
} from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import {
  type Routes,
  TitleStrategy,
  provideRouter,
  withComponentInputBinding,
  withHashLocation,
  withInMemoryScrolling,
  withRouterConfig,
} from '@angular/router';
import { AUTH_PROVIDER } from '@jagveerllc/platform/auth';
import {
  PLATFORM_CONFIG,
  type PlatformConfig,
  applyBranding,
  loadConfig,
  renderStartupError,
} from '@jagveerllc/platform/config';
import { PageTitle, Workspaces, type WorkspacesStatus } from '@jagveerllc/platform/shell';
import { AppRoot } from '@jagveerllc/platform/start';
import { OPENED, SIGN_IN, Session, type SignIn } from './session';

export interface Site<Settings> {
  /** Where the server describes this installation. */
  config: string;
  routes: Routes;
  /** Throws when the installation's settings can't be used. */
  signIn(config: PlatformConfig<Settings>): SignIn;
  /** The page that a link from an app asks for. */
  open?(address: URL): string | null;
  /** What to show when the page can't start. Default: that the server can't be reached. */
  failed?(): void;
}

/** These sites have no workspaces: nothing to load, to switch or to manage. */
@Injectable()
class NoWorkspaces extends Workspaces {
  override readonly status = signal<WorkspacesStatus>('ready').asReadonly();
  override accountUrl(): null {
    return null;
  }
}

/**
 * Starts the console or Support in the frame of every app. Not with the apps' own `startApp()`: it also records the
 * browser's log, loads workspaces, syncs preferences and offers the home screen, which have no place here.
 */
export async function startSite<Settings>(site: Site<Settings>): Promise<void> {
  const light = matchMedia('(prefers-color-scheme: light)').matches;
  document.documentElement.dataset['theme'] = light ? 'light' : 'dark';
  const opened = new URL(location.href);
  // Neither sign-in's answer nor a link's details stay in the address bar, even when the page can't start.
  if (opened.search) history.replaceState(null, '', opened.pathname + opened.hash);
  let config: PlatformConfig<Settings>;
  let signIn: SignIn;
  try {
    config = await loadConfig<Settings>(site.config);
    signIn = site.signIn(config);
  } catch (error) {
    console.error('Could not load the configuration', error);
    if (site.failed) site.failed();
    else
      renderStartupError(
        document.querySelector<HTMLElement>('app-root') ?? document.body,
        error instanceof Error ? error.message : String(error)
      );
    return;
  }
  applyBranding(config.customization);
  const page = site.open?.(opened);
  if (page) history.replaceState(null, '', opened.pathname + '#' + page);
  await bootstrapApplication(AppRoot, siteConfig(config, site.routes, signIn, opened));
}

/** What {@link startSite} provides, for a test of the site's routes. */
export function siteConfig(
  config: PlatformConfig,
  routes: Routes,
  signIn: SignIn,
  opened = new URL(location.href)
): ApplicationConfig {
  return {
    providers: [
      { provide: PLATFORM_CONFIG, useValue: config },
      { provide: SIGN_IN, useValue: signIn },
      { provide: OPENED, useValue: opened },
      provideBrowserGlobalErrorListeners(),
      provideHttpClient(withNoXsrfProtection()),
      // After the #, an address reaches neither the server nor its logs, and sign-in has one address to come back to.
      provideRouter(
        routes,
        withHashLocation(),
        withComponentInputBinding(),
        withInMemoryScrolling({ scrollPositionRestoration: 'enabled' }),
        withRouterConfig({ paramsInheritanceStrategy: 'always' })
      ),
      { provide: TitleStrategy, useExisting: PageTitle },
      { provide: AUTH_PROVIDER, useExisting: Session },
      { provide: Workspaces, useClass: NoWorkspaces },
      provideAppInitializer(() => void inject(Session).init()),
    ],
  };
}
