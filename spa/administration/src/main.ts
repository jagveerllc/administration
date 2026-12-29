import { startSite } from '../shared/site';
import { type Settings, signIn } from './app/settings';
import { routes } from './app/routes';

void startSite<Settings>({ config: '/api/config', routes, signIn });
