import { DatePipe } from '@angular/common';
import { Component, booleanAttribute, computed, input } from '@angular/core';
import { type Case, caseName } from './case';

/** What somebody asked and what was answered. Everything in it is plain text. */
@Component({
  selector: 'app-conversation',
  imports: [DatePipe],
  template: `
    @let item = record();
    @if (item.reference || topics().length) {
      <dl class="mb-5 grid gap-3 text-sm">
        @if (item.reference) {
          <div>
            <dt class="text-fg-3" i18n>Link or reference</dt>
            <dd
              class="mt-0.5 wrap-anywhere whitespace-pre-wrap"
              dir="auto"
              [textContent]="item.reference"
            ></dd>
          </div>
        }
        @if (topics().length) {
          <div>
            <dt class="text-fg-3" i18n>Other topics</dt>
            <dd class="mt-1 flex flex-wrap gap-1.5">
              @for (topic of topics(); track topic) {
                <span class="badge">{{ caseName(topic) }}</span>
              }
            </dd>
          </div>
        }
      </dl>
    }
    <ol class="space-y-3">
      @for (entry of messages(); track $index) {
        <li
          class="rounded-xl border p-4"
          [class]="
            entry.author === 'internal'
              ? 'border-warning/40 bg-warning/5'
              : entry.author === 'operator'
                ? 'border-accent-line bg-accent-soft'
                : 'border-line'
          "
        >
          <div class="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3">
            <span class="text-sm font-semibold">
              @switch (entry.author) {
                @case ('operator') {
                  @if (staff() && entry.audience === 'owner') {
                    <span i18n>Support, to the content owner</span>
                  } @else if (staff() && entry.audience === 'applicant') {
                    <span i18n>Support, to the applicant</span>
                  } @else {
                    <span i18n>Support</span>
                  }
                }
                @case ('internal') {
                  <span class="text-warning-fg" i18n>Private note</span>
                }
                @default {
                  @if (!staff()) {
                    <span i18n>You</span>
                  } @else if (entry.audience === 'owner') {
                    <span i18n>Content owner</span>
                  } @else {
                    <span i18n>Applicant</span>
                  }
                }
              }
            </span>
            <span class="text-xs text-fg-3">
              @if (numbered() && entry.revision) {
                <ng-container i18n>Revision {{ entry.revision }}</ng-container> ·
              }
              <time [attr.datetime]="entry.at">{{ entry.at | date: 'medium' }}</time>
            </span>
          </div>
          <p
            class="wrap-anywhere whitespace-pre-wrap text-sm/6 text-fg-2"
            dir="auto"
            [textContent]="entry.message"
          ></p>
        </li>
      }
    </ol>
  `,
})
export class Conversation {
  readonly record = input.required<Case>();
  readonly staff = input(false, { transform: booleanAttribute });
  protected readonly caseName = caseName;
  protected readonly topics = computed(() =>
    (this.record().categories ?? []).filter((kind) => kind !== this.record().kind)
  );
  /** What a processor confirms about a privacy request names the entry that verified it. */
  protected readonly numbered = computed(
    () => this.staff() && (this.record().categories ?? []).includes('privacy')
  );
  // A note is for reviewers, even if one ever came with an applicant's answer.
  protected readonly messages = computed(() =>
    this.record().messages.filter(
      ({ author }) =>
        author === 'operator' || author === 'applicant' || (this.staff() && author === 'internal')
    )
  );
}
