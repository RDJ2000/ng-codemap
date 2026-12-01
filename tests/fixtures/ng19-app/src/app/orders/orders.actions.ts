import { createAction, props } from '@ngrx/store';
import { Order } from './order.model';

export const loadOrders = createAction('[Orders] Load');
export const loadOrdersSuccess = createAction('[Orders] Load Success', props<{ orders: Order[] }>());
