import { Routes } from '@angular/router';
import { authGuard, roleGuard } from './guards';
import { ShellComponent } from './shell.component';

export const routes: Routes = [
  {
    path: '',
    component: ShellComponent,
    canActivate: [authGuard],
    children: [
      {
        path: 'billing',
        canActivate: [roleGuard],
        data: { roles: ['admin'] },
        loadChildren: () => import('./billing/billing.routes').then((m) => m.BILLING_ROUTES),
      },
    ],
  },
];
