import { AsyncPipe } from '@angular/common';
import { Component, computed, effect, inject, input, model, output } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { Store } from '@ngrx/store';
import { map } from 'rxjs';
import { Order } from './order.model';
import { OrderRowComponent } from './order-row.component';
import { loadOrders } from './orders.actions';
import { selectOrders } from './orders.selectors';

@Component({
  selector: 'app-orders',
  imports: [OrderRowComponent, AsyncPipe],
  templateUrl: './orders.component.html',
})
export class OrdersComponent {
  private store = inject(Store);
  orders = this.store.selectSignal(selectOrders);
  filter = model('');
  pageSize = input.required<number>();
  picked = output<Order>();
  visible = computed(() => this.orders().filter((o) => o.name.includes(this.filter())).slice(0, this.pageSize()));
  count$ = toObservable(this.visible).pipe(map((v) => v.length));

  constructor() {
    effect(() => {
      console.log(this.visible());
    });
  }

  reload() {
    this.store.dispatch(loadOrders());
  }
}
