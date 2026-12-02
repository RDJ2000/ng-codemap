import { Routes } from '@angular/router';
import { InvoiceListComponent } from './invoice-list.component';

export const BILLING_ROUTES: Routes = [
  {
    path: '',
    children: [
      { path: '', component: InvoiceListComponent },
      { path: 'new', component: InvoiceListComponent, canDeactivate: [leaveGuard] },
      {
        path: 'archive',
        loadChildren: () => import('./archive.routes').then((m) => m.ARCHIVE_ROUTES),
      },
    ],
  },
];
