import { Pipe, PipeTransform } from '@angular/core';

const DAY = 24 * 60 * 60 * 1000;

@Pipe({ name: 'relativeTime' })
export class RelativeTimePipe implements PipeTransform {
  transform(value: string | undefined, now: number = Date.now()): string {
    if (!value) {
      return '';
    }
    const days = Math.round((Date.parse(value) - now) / DAY);
    if (days === 0) return 'today';
    return days > 0 ? `in ${days}d` : `${-days}d ago`;
  }
}
