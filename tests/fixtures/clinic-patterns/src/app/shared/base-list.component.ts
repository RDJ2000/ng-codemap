import { Directive, signal } from '@angular/core';

@Directive()
export abstract class BaseListComponent {
  readonly page = signal(1);
}
