import { Component, input, output } from '@angular/core';
import { Order } from './order.model';

@Component({
  selector: 'app-order-row',
  template: '<span>{{ order().name }}</span>',
})
export class OrderRowComponent {
  order = input.required<Order>();
  remove = output<number>();
}
