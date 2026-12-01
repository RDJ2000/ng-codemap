import { Routes } from '@angular/router';
import { authGuard } from './core/auth.guard';
import { RoleGuard } from './core/role.guard';
import { LoginComponent } from './features/auth/login.component';
import { ProjectDetailComponent } from './features/projects/project-detail.component';
import { ProjectListComponent } from './features/projects/project-list.component';
import { projectResolver } from './features/projects/project.resolver';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'projects' },
  { path: 'login', component: LoginComponent },
  {
    path: 'projects',
    canActivate: [authGuard],
    children: [
      { path: '', component: ProjectListComponent },
      { path: ':id', component: ProjectDetailComponent, resolve: { project: projectResolver } },
    ],
  },
  {
    path: 'reports',
    canActivate: [authGuard, RoleGuard],
    data: { role: 'admin' },
    loadComponent: () => import('./features/reports/reports.component').then((m) => m.ReportsComponent),
  },
  {
    path: '**',
    loadComponent: () => import('./shared/not-found.component').then((m) => m.NotFoundComponent),
  },
];
