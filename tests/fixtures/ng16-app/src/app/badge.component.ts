import { Component, EventEmitter, Input, Output } from '@angular/core';

@Component({
  selector: 'app-badge',
  standalone: true,
  template: `<button (click)="clear()">{{ value }}</button>`,
})
export class BadgeComponent {
  @Input() value = 0;
  @Output() cleared = new EventEmitter<void>();

  clear() {
    this.cleared.emit();
  }
}
