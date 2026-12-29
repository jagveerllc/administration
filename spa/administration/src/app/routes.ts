import { type Routes } from '@angular/router';
import { CasePage } from './features/case';
import { CasesPage } from './features/cases';
import { Frame } from './features/frame';
import { Overview } from './features/overview';
import { ResourcePage } from './features/resource';
import { FirstResource, ServicePage } from './features/service';

// All in one file: the session is in memory only, so that a page whose file a new version has replaced would sign out.
export const routes: Routes = [
  {
    path: '',
    component: Frame,
    children: [
      { path: '', pathMatch: 'full', title: $localize`Overview`, component: Overview },
      { path: 'cases', title: $localize`Cases`, component: CasesPage },
      { path: 'cases/:id', title: $localize`Case`, component: CasePage },
      {
        path: 'services/:instance',
        title: $localize`Service`,
        component: ServicePage,
        children: [
          { path: '', pathMatch: 'full', component: FirstResource },
          { path: ':resource', component: ResourcePage },
        ],
      },
      { path: '**', redirectTo: '' },
    ],
  },
];
