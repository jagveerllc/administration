import type { PlatformConfig } from '@jagveerllc/platform/config';
import { type SignIn, safeAuthority } from '../../shared/session';

/** What `/api/config` says about the console beside what every app says. */
export interface Settings {
  requiredAcr: string;
  casesEnabled: boolean;
}

/** Operators enter their password every time and reach the level that the installation asks for. */
export function signIn({ signIn: { authority }, settings }: PlatformConfig<Settings>): SignIn {
  if (!safeAuthority(authority) || !settings.requiredAcr?.trim())
    throw new Error('The sign-in settings are incomplete or not safe to use.');
  return {
    scope: 'openid profile',
    acr: settings.requiredAcr,
    fresh: true,
    nameless: $localize`Operator`,
    expired: $localize`Your session ended. Sign in again to continue.`,
  };
}
