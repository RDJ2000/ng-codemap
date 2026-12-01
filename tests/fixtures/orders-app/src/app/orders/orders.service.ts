import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Order } from './order.model';

@Injectable({ providedIn: 'root' })
export class OrdersService {
  private http = inject(HttpClient);

  getAll() {
    return this.http.get<Order[]>('/api/orders');
  }

  remove(id: number) {
    return this.http.delete(`/api/orders/${id}`);
  }
}
