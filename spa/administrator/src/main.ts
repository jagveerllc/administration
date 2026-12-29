import { provideHttpClient, withNoXsrfProtection } from '@angular/common/http';
import { bootstrapApplication } from '@angular/platform-browser';
import { App } from './app/app';

const scheme = window.matchMedia('(prefers-color-scheme: light)');
const update = () =>
  (document.documentElement.dataset['theme'] = scheme.matches ? 'light' : 'dark');
update();
scheme.addEventListener('change', update);

// A dedicated operator session. The consumer app shell starts workspace discovery,
// preference sync and the browser log recorder, which have no place on this origin.
void bootstrapApplication(App, {
  providers: [provideHttpClient(withNoXsrfProtection())],
});
