import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { kindGroups, kinds } from '../../shared/case';

/** The first page: what somebody can write about. */
@Component({
  selector: 'app-topics',
  imports: [RouterLink],
  host: { class: 'page max-w-4xl' },
  template: `
    <div class="page-header">
      <div>
        <h1 class="page-title" i18n>How can we help?</h1>
        <p class="page-subtitle" i18n>Choose a topic. You don’t need an account.</p>
      </div>
    </div>
    <p class="notice notice-warning mb-8">
      <svg
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path
          d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z"
        />
      </svg>
      <span i18n
        >If someone is in immediate danger, contact local emergency services now. This form is not
        monitored in real time.</span
      >
    </p>
    <div class="space-y-8">
      @for (group of groups; track group.id) {
        <section [attr.aria-labelledby]="group.id">
          <h2 class="section-title mb-3" [id]="group.id">{{ group.name }}</h2>
          <ul class="grid gap-3 sm:grid-cols-2">
            @for (topic of group.topics; track topic.id) {
              <li>
                <a
                  class="card card-interactive flex h-full items-start gap-4"
                  [routerLink]="['/new', topic.id]"
                >
                  <span
                    class="grid size-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-fg"
                  >
                    <svg
                      class="size-5"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      stroke-width="1.6"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      aria-hidden="true"
                    >
                      <path [attr.d]="topic.path" />
                    </svg>
                  </span>
                  <span class="min-w-0">
                    <span class="card-title block">{{ topic.name }}</span>
                    <span class="mt-0.5 block text-sm text-fg-2">{{ topic.hint }}</span>
                  </span>
                </a>
              </li>
            }
          </ul>
        </section>
      }
    </div>
  `,
})
export class Topics {
  protected readonly groups = kindGroups.map((group) => ({
    ...group,
    topics: kinds.filter((kind) => kind.group === group.id),
  }));
}
