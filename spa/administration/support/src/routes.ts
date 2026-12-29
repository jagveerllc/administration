import { inject } from '@angular/core';
import { type CanActivateFn, Router, type Routes } from '@angular/router';
import { kinds } from '../../shared/case';
import { Frame } from './frame';
import { MyRequests } from './my-requests';
import { NewRequest } from './new-request';
import { RequestPage } from './request';
import { Requests } from './requests';
import { supportSettings } from './settings';
import { Topics } from './topics';
import { Track } from './track';

const knownKind: CanActivateFn = ({ params }) =>
  kinds.some(({ id }) => id === params['kind']) || inject(Router).parseUrl('/');
const withMembers: CanActivateFn = () =>
  supportSettings().members || inject(Router).parseUrl('/track');
/** The address doesn't say which case it is, so it opens nothing by itself. */
const somethingOpened: CanActivateFn = () =>
  !!inject(Requests).opened() || inject(Router).parseUrl('/track');

export const routes: Routes = [
  {
    path: '',
    component: Frame,
    children: [
      { path: '', pathMatch: 'full', title: $localize`How can we help?`, component: Topics },
      {
        path: 'new/:kind',
        title: $localize`New request`,
        component: NewRequest,
        canActivate: [knownKind],
      },
      { path: 'track', title: $localize`Track a request`, component: Track },
      {
        path: 'requests',
        title: $localize`My requests`,
        component: MyRequests,
        canActivate: [withMembers],
      },
      {
        path: 'case',
        title: $localize`Request`,
        component: RequestPage,
        canActivate: [somethingOpened],
      },
      { path: '**', redirectTo: '' },
    ],
  },
];
