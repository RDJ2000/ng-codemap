import { Routes } from '@angular/router';
import { HomeComponent } from './home.component';
import { OrderDetailComponent } from './orders/order-detail.component';
import { authGuard } from './core/auth.guard';
import { ordersResolver } from './orders/orders.resolver';

export const routes: Routes = [
  { path: '', component: HomeComponent },
  {
    path: 'orders',
    loadComponent: () => import('./orders/orders.component').then((m) => m.OrdersComponent),
    canActivate: [authGuard],
    resolve: { orders: ordersResolver },
    children: [{ path: ':id', component: OrderDetailComponent }],
  },
];
