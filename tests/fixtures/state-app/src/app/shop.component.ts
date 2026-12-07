import { Component, inject } from '@angular/core';
import { CartComponent } from './cart.component';
import { CartStore } from './cart.store';

@Component({
  selector: 'app-shop',
  imports: [CartComponent],
  template: `<app-cart [title]="heading" /><button (click)="buy('x')">Buy</button><button (click)="store.load()">Load</button>`,
})
export class ShopComponent {
  readonly store = inject(CartStore);
  heading = 'My cart';

  buy(item: string) {
    this.store.add(item);
    this.heading = `Cart (${item})`;
  }
}
