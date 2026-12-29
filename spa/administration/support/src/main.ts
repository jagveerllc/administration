import { provideHttpClient, withNoXsrfProtection } from '@angular/common/http';
import { bootstrapApplication } from '@angular/platform-browser';
import { SupportApp } from './app';

const email = document.querySelector('#fallback-email')?.textContent?.trim();
if (email && !email.includes('{')) document.documentElement.dataset['fallback'] = email;
const scheme = window.matchMedia('(prefers-color-scheme: light)');
const update = () =>
  (document.documentElement.dataset['theme'] = scheme.matches ? 'light' : 'dark');
update();
scheme.addEventListener('change', update);

void bootstrapApplication(SupportApp, {
  providers: [provideHttpClient(withNoXsrfProtection())],
});
