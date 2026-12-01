import { Injectable, inject } from '@angular/core';
import { Actions, createEffect, ofType } from '@ngrx/effects';
import { map, switchMap } from 'rxjs';
import { loadOrders, loadOrdersSuccess } from './orders.actions';
import { OrdersService } from './orders.service';

@Injectable()
export class OrdersEffects {
  private actions$ = inject(Actions);
  private api = inject(OrdersService);

  load$ = createEffect(() =>
    this.actions$.pipe(
      ofType(loadOrders),
      switchMap(() => this.api.getAll().pipe(map((orders) => loadOrdersSuccess({ orders })))),
    ),
  );
}
