import { inject } from '@angular/core';
import { PLATFORM_CONFIG, type PlatformConfig } from '@jagveerllc/platform/config';
import { type Service, kinds } from '../../shared/case';
import { OPENED, type SignIn, safeAuthority } from '../../shared/session';

/** What `/api/support/config` says about Support beside what every app says. */
export interface Settings {
  /** Whether people can sign in, and find what they sent. */
  members: boolean;
  fallbackEmail: string;
  /** The services that somebody can write about. */
  instances: Service[];
}

export function supportSettings(): Settings {
  return inject(PLATFORM_CONFIG).settings as Settings;
}

export function signIn({ signIn, settings }: PlatformConfig<Settings>): SignIn {
  if (
    !Array.isArray(settings.instances) ||
    !settings.instances.length ||
    !settings.instances.every(({ id, name }) => /^[a-z][a-z0-9-]{0,62}$/.test(id) && !!name) ||
    !/^[^@\s?&#]+@[^@\s?&#]+$/.test(settings.fallbackEmail) ||
    (settings.members && !safeAuthority(signIn.authority)) ||
    signIn.clientId === 'administrator'
  )
    throw new Error('The settings of this site are incomplete or not safe to use.');
  return {
    scope: 'openid',
    // Whoever signs in wants to see what they sent. A case that was open went with the page.
    next: (page) => (page === '/' || page === '/case' ? '/requests' : page),
    nameless: $localize`Your account`,
    expired: $localize`Your session ended. Sign in to see your requests again.`,
  };
}

/** The page that a link from an app asks for: `?kind=report&instance=…&reference=…`. */
export function linked(address: URL): string | null {
  const kind = address.searchParams.get('kind');
  return kinds.some(({ id }) => id === kind) ? '/new/' + kind : null;
}

/** What the link says the request is about. All of it is only text in the form, which the person sees and can change. */
export function linkedRequest(): { instance: string; reference: string } {
  const { searchParams } = inject(OPENED);
  const { instances } = supportSettings();
  const known = (id: string | null) => instances.find((service) => service.id === id)?.id;
  return {
    instance: known(searchParams.get('instance')) ?? known('general') ?? instances[0].id,
    reference: (searchParams.get('reference') ?? '').slice(0, 500),
  };
}
