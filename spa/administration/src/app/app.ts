import { Component, inject, signal } from '@angular/core';
import { Announcer } from '@jagveerllc/platform/ui';
import { Session } from './core/session';
import { Desk } from './features/desk';
import { Console } from './features/console';

@Component({
  selector: 'app-root',
  imports: [Console, Desk],
  templateUrl: './app.html',
  host: {
    class: 'flex min-h-dvh flex-col',
    '(window:pageshow)': 'resume($event)',
  },
})
export class App {
  protected readonly desk = signal(false);
  protected readonly session = inject(Session);
  protected readonly announcer = inject(Announcer);

  // Back/forward navigation can restore an entire frozen heap, including tokens.
  protected resume(event: PageTransitionEvent): void {
    if (event.persisted && this.session.operator()) this.session.expire();
  }

  constructor() {
    void this.session.start();
  }
}
