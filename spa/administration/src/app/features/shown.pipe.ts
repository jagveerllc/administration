import { formatDate } from '@angular/common';
import { LOCALE_ID, Pipe, type PipeTransform, inject } from '@angular/core';

const TIME = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?Z/g;

/** A service's text with its UTC times as the operator's own. It stays text. */
@Pipe({ name: 'shown' })
export class ShownPipe implements PipeTransform {
  private readonly locale = inject(LOCALE_ID);

  transform(text: string): string {
    return text.replace(TIME, (time) =>
      Number.isFinite(Date.parse(time)) ? formatDate(time, 'medium', this.locale) : time
    );
  }
}
