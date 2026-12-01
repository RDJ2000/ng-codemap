import { Component, OnInit, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { OrdersService } from './orders.service';
import { Order } from './order.model';

@Component({
  selector: 'app-orders',
  standalone: true,
  templateUrl: './orders.component.html',
})
export class OrdersComponent implements OnInit {
  private svc = inject(OrdersService);
  private router = inject(Router);
  orders = signal<Order[]>([]);
  loading = signal(false);

  ngOnInit() {
    this.load();
  }

  load() {
    this.loading.set(true);
    this.svc.getAll().subscribe(o => {
      this.orders.set(o);
      this.loading.set(false);
    });
  }

  onDelete(id: number) {
    this.svc.remove(id).subscribe(() => this.load());
  }

  onOpen(id: number) {
    this.router.navigate(['/orders', id]);
  }
}
