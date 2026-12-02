import { Component, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Toasts } from '../shared/api.service';
import { BillingStore } from './billing.store';

@Component({
  selector: 'app-invoice-list',
  standalone: true,
  template: `
    <button (click)="billing.setFilter('paid')">Paid</button>
    <button (click)="billing.markPaid('1')">Pay</button>
    <button (click)="toasts.success('hi')">Toast</button>
    <button (click)="router.navigate(['/'])">Home</button>
  `,
})
export class InvoiceListComponent {
  readonly billing = inject(BillingStore);
  readonly toasts = inject(Toasts);
  readonly router = inject(Router);
}
