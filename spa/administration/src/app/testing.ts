import type { PlatformConfig } from '@jagveerllc/platform/config';
import { testConfig } from '@jagveerllc/platform/testing';
import { TestSite } from '../../shared/testing';
import type { Manifest, Row } from './core/api';
import { routes } from './routes';
import { type Settings, signIn } from './settings';

// Fictional. Nothing here is compiled into the application.
export const manifest: Manifest = {
  version: 1,
  instanceId: 'east',
  manifestSha256: 'a'.repeat(64),
  resources: [
    {
      id: 'loans',
      label: 'Telescope loans',
      description: 'Review requests for instruments.',
      group: 'Instruments',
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

export const row: Row = {
  id: 'request_1',
  revision: 'r-1',
  values: { instrumentName: 'Reflector', note: '<img src="https://invalid.test/action">' },
  actions: ['grant', 'unknown'],
};

export function consoleConfig(casesEnabled = false): PlatformConfig<Settings> {
  return {
    ...testConfig({
      app: { name: 'Administration', version: '1.2.3' },
      signIn: { authority: 'https://id.example.test/realms/testing', clientId: 'night-watch' },
    }),
    settings: { requiredAcr: '2', casesEnabled },
  };
}

/** The console with one operator and two services. */
export async function openConsole({
  casesEnabled = false,
  path = '/services/east/loans',
  first = manifest,
}: { casesEnabled?: boolean; path?: string; first?: unknown } = {}): Promise<TestSite> {
  const config = consoleConfig(casesEnabled);
  const site = await TestSite.open(config, routes, signIn(config), { name: 'Night shift', path });
  await site.answer('/api/instances', {
    items: [
      { id: 'east', name: 'East Observatory' },
      { id: 'west', name: 'West Observatory' },
    ],
  });
  await site.answer('/api/instances/east/manifest', first);
  await site.answer('/api/instances/west/manifest', { ...manifest, instanceId: 'west' });
  return site;
}
