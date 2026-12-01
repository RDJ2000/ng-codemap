import { inject } from '@angular/core';
import { ResolveFn } from '@angular/router';
import { Order } from './order.model';
import { OrdersService } from './orders.service';

export const ordersResolver: ResolveFn<Order[]> = () => inject(OrdersService).getAll();
