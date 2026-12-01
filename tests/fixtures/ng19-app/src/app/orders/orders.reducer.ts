import { createReducer, on } from '@ngrx/store';
import { Order } from './order.model';
import { loadOrders, loadOrdersSuccess } from './orders.actions';

export interface OrdersState {
  orders: Order[];
}

const initialState: OrdersState = { orders: [] };

export const ordersReducer = createReducer(
  initialState,
  on(loadOrders, (state) => state),
  on(loadOrdersSuccess, (state, { orders }) => ({ ...state, orders })),
);
