import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Session } from '../../shared/session';
import { Requests } from './requests';

/** Opens a request by its ID, and for a guest its private key. */
@Component({
  selector: 'app-track',
  imports: [FormsModule],
  host: { class: 'page max-w-2xl' },
  template: `
    <div class="page-header">
      <div>
        <h1 class="page-title" i18n>Track a request</h1>
        <p class="page-subtitle" i18n>
          Enter the case ID from your receipt or Team decision. Guests also need the private key
          from their receipt.
        </p>
      </div>
    </div>
    <form class="card space-y-5" role="search" autocomplete="off" (ngSubmit)="open()">
      @if (failed()) {
        <p class="notice notice-danger" role="alert" i18n>
          We couldn’t open this request. Check your case ID and private key, or try again.
        </p>
      }
      <div>
        <label class="label" for="ticket" i18n>Case ID</label>
        <input
          class="input mono"
          id="ticket"
          name="ticket"
          required
          maxlength="36"
          [(ngModel)]="id"
          spellcheck="false"
        />
      </div>
      <div>
        <label class="label" for="key">
          <ng-container i18n>Private key</ng-container>&ngsp;
          @if (session.isAuthenticated()) {
            <span class="font-normal text-fg-3" i18n>(only for a request sent as a guest)</span>
          }
        </label>
        <input
          class="input mono"
          id="key"
          name="key"
          type="password"
          [required]="!session.isAuthenticated()"
          maxlength="64"
          autocomplete="off"
          spellcheck="false"
          [(ngModel)]="key"
        />
      </div>
      <button
        class="btn btn-primary"
        type="submit"
        [disabled]="busy() || !id().trim() || (!session.isAuthenticated() && !key().trim())"
      >
        @if (busy()) {
          <span class="spinner spinner-sm" aria-hidden="true"></span>
        }
        <ng-container i18n>Open request</ng-container>
      </button>
    </form>
  `,
})
export class Track {
  protected readonly session = inject(Session);
  private readonly requests = inject(Requests);
  private readonly router = inject(Router);
  protected readonly id = signal('');
  protected readonly key = signal('');
  protected readonly busy = signal(false);
  /** Never why: a wrong key and a case that doesn't exist look the same. */
  protected readonly failed = signal(false);

  protected async open(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(false);
    try {
      await this.requests.open(this.id().trim(), this.key().trim());
      await this.router.navigateByUrl('/case');
    } catch {
      this.failed.set(true);
    } finally {
      this.busy.set(false);
    }
  }
}
