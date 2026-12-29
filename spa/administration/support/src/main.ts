import { startSite } from '../../shared/site';
import { routes } from './routes';
import { type Settings, linked, signIn } from './settings';

void startSite<Settings>({
  config: '/api/support/config',
  routes,
  signIn,
  open: linked,
  // The page came with what to do without the form. Trying again is all that is missing.
  failed: () => {
    const retry = document.querySelector<HTMLButtonElement>('#retry');
    if (!retry) return;
    retry.hidden = false;
    retry.addEventListener('click', () => location.reload());
  },
});
