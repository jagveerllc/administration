import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  ActivatedRoute,
  NavigationEnd,
  Router,
  RouterLink,
  RouterLinkActive,
  RouterOutlet,
} from '@angular/router';
import { LoadErrorComponent } from '@jagveerllc/platform/ui';
import { filter } from 'rxjs';
import { Services, grouped } from '../core/services';
import { WaitingBadge } from './waiting';

/** One service: what it offers on the left, the open part beside it. The settings of every app are laid out like this. */
@Component({
  selector: 'app-service',
  imports: [LoadErrorComponent, RouterLink, RouterLinkActive, RouterOutlet, WaitingBadge],
  template: `
    <div class="page gap-10 lg:grid lg:grid-cols-[13rem_minmax(0,1fr)]">
      @if (service(); as current) {
        @if (current.manifest) {
          <div class="mb-6 lg:mb-0">
            <button
              type="button"
              class="btn btn-secondary w-full justify-between lg:hidden"
              aria-controls="service-nav"
              [attr.aria-expanded]="open()"
              (click)="open.set(!open())"
            >
              <ng-container i18n>All of {{ current.name }}</ng-container>
              <svg
                class="size-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path
                  [attr.d]="open() ? 'M19.5 15.75l-7.5-7.5-7.5 7.5' : 'M4.5 8.25l7.5 7.5 7.5-7.5'"
                />
              </svg>
            </button>
            <nav
              id="service-nav"
              class="space-y-6 max-lg:mt-2 max-lg:rounded-xl max-lg:border max-lg:border-line max-lg:p-3 lg:sticky lg:top-24"
              [class.max-lg:hidden]="!open()"
              [attr.aria-label]="current.name"
            >
              @for (group of groups(); track group.name) {
                <div>
                  <p class="mb-1 truncate px-3 eyebrow" [id]="'group-' + $index" dir="auto">
                    {{ group.name || current.name }}
                  </p>
                  <ul class="space-y-0.5" [attr.aria-labelledby]="'group-' + $index">
                    @for (resource of group.items; track resource.id) {
                      <li>
                        <a
                          class="nav-link provider-text flex h-auto min-h-8 w-full gap-2 py-1.5 whitespace-normal max-lg:min-h-10"
                          [routerLink]="['/services', current.id, resource.id]"
                          routerLinkActive="nav-link-active"
                          ariaCurrentWhenActive="page"
                          dir="auto"
                          ><span class="min-w-0 flex-1">{{ resource.label }}</span
                          ><app-waiting [service]="current.id" [resource]="resource.id"
                        /></a>
                      </li>
                    }
                  </ul>
                </div>
              }
            </nav>
          </div>
          <div class="min-w-0"><router-outlet /></div>
        } @else {
          <div class="lg:col-span-2">
            <h1 class="page-title provider-text mb-6" dir="auto">{{ current.name }}</h1>
            @if (current.updating) {
              <div class="notice notice-info max-w-prose" role="status">
                <span class="spinner spinner-sm mt-0.5" aria-hidden="true"></span>
                <div class="min-w-0">
                  <p class="font-medium text-fg" i18n>This service is being updated</p>
                  <p class="mt-1">{{ current.issue }}</p>
                  <p class="mt-1" i18n>This page checks again every 30 seconds.</p>
                  <button
                    type="button"
                    class="btn btn-secondary btn-sm mt-3"
                    (click)="services.connect(current.id)"
                    i18n
                  >
                    Check now
                  </button>
                </div>
              </div>
            } @else if (current.issue) {
              <app-load-error
                message="Could not reach this service."
                i18n-message
                [detail]="current.issue"
                (retry)="services.connect(current.id)"
              />
            } @else {
              <p class="flex items-center gap-3 text-sm text-fg-2" role="status">
                <span class="spinner" aria-hidden="true"></span>
                <ng-container i18n>Asking the service what it offers…</ng-container>
              </p>
            }
          </div>
        }
      } @else {
        <div class="lg:col-span-2">
          @if (services.issue(); as detail) {
            <app-load-error
              message="Could not load the services."
              i18n-message
              [detail]="detail"
              (retry)="services.load()"
            />
          } @else if (services.loading()) {
            <p class="flex items-center gap-3 text-sm text-fg-2" role="status">
              <span class="spinner" aria-hidden="true"></span>
              <ng-container i18n>Loading services…</ng-container>
            </p>
          } @else {
            <div class="card empty-state">
              <h1 class="empty-title" i18n>This service isn’t assigned to you</h1>
              <a class="btn btn-secondary mt-5" routerLink="/" i18n>Back to the overview</a>
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class ServicePage {
  protected readonly services = inject(Services);
  readonly instance = input.required<string>();
  protected readonly service = computed(() => this.services.find(this.instance()));
  protected readonly groups = computed(() => grouped(this.service()?.manifest?.resources ?? []));
  protected readonly open = signal(false);

  constructor() {
    inject(Router)
      .events.pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed()
      )
      .subscribe(() => this.open.set(false));
  }
}

/** A service's own address opens the first of what it offers. */
@Component({ selector: 'app-first-resource', template: '' })
export class FirstResource {
  readonly instance = input.required<string>();

  constructor() {
    const services = inject(Services);
    const router = inject(Router);
    const route = inject(ActivatedRoute);
    effect(() => {
      const first = services.find(this.instance())?.manifest?.resources[0];
      if (first) void router.navigate([first.id], { relativeTo: route.parent, replaceUrl: true });
    });
  }
}
