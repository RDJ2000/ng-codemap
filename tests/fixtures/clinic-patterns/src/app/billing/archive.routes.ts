import { Routes } from '@angular/router';
import { InvoiceListComponent } from './invoice-list.component';

export const ARCHIVE_ROUTES: Routes = [{ path: ':year', component: InvoiceListComponent }];
