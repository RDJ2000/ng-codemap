import { Component, signal } from '@angular/core';
import { BadgeComponent } from './badge.component';

@Component({
  selector: 'app-item-list',
  standalone: true,
  imports: [BadgeComponent],
  templateUrl: './item-list.component.html',
})
export class ItemListComponent {
  items = signal<string[]>([]);

  pick(item: string) {
    this.items.update((list) => list.filter((x) => x !== item));
  }
}
