import { DatePipe } from '@angular/common';
import { Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { caseName, statusOf } from '../../../shared/case';
import { Cases, type StaffCase, pastDue } from '../core/cases';

/** One case in a list: what it is, how it stands and when it is due. The whole row opens it. */
@Component({
  selector: 'app-case-row',
  imports: [DatePipe, RouterLink],
  host: { class: 'block' },
  template: `
    @let item = record();
    <a
      class="grid items-center gap-x-4 gap-y-2 px-5 py-3.5 text-sm transition-colors hover:bg-surface-2 sm:grid-cols-[minmax(0,1fr)_auto_12rem]"
      [routerLink]="['/cases', item.id]"
    >
      <span class="min-w-0">
        <span class="font-medium text-fg">{{ caseName(item.kind) }}</span>
        <span class="block truncate text-fg-3">
          {{ cases.serviceName(item.instance) }}
          @if (cases.mine(item)) {
            · <ng-container i18n>Assigned to you</ng-container>
          }
        </span>
      </span>
      <span class="flex flex-wrap gap-1.5">
        @if (item.held) {
          <span class="badge badge-warning" i18n>On hold</span>
        }
        @if (item.priority === 'urgent') {
          <span class="badge badge-danger" i18n>Urgent</span>
        }
        <span class="badge" [class]="status().badge">{{ status().name }}</span>
      </span>
      <span class="sm:text-right" [class]="overdue() ? 'text-danger-fg' : 'text-fg-2'">
        @if (overdue()) {
          <ng-container i18n>Overdue: {{ item.dueAt | date: 'MMM d, h:mm a' }}</ng-container>
        } @else if (item.dueAt) {
          <ng-container i18n>Due {{ item.dueAt | date: 'MMM d, h:mm a' }}</ng-container>
        } @else {
          <ng-container i18n>Received {{ item.receivedAt | date: 'MMM d' }}</ng-container>
        }
      </span>
    </a>
  `,
})
export class CaseRow {
  protected readonly cases = inject(Cases);
  readonly record = input.required<StaffCase>();
  protected readonly caseName = caseName;
  protected readonly status = computed(() => statusOf(this.record().status));
  protected readonly overdue = computed(() => pastDue(this.record()));
}
