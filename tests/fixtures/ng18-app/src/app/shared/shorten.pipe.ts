import { Pipe, PipeTransform } from '@angular/core';

@Pipe({ name: 'shorten', standalone: false })
export class ShortenPipe implements PipeTransform {
  transform(value: string): string {
    return value.slice(0, 10);
  }
}
