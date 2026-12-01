import { Injectable, inject } from '@angular/core';
import { ActivatedRouteSnapshot, CanActivate, Router } from '@angular/router';
import { AuthService } from './auth.service';
import { Role } from './models';

@Injectable({ providedIn: 'root' })
export class RoleGuard implements CanActivate {
  private auth = inject(AuthService);
  private router = inject(Router);

  canActivate(route: ActivatedRouteSnapshot) {
    const required = route.data['role'] as Role | undefined;
    if (!required || this.auth.user()?.role === required) {
      return true;
    }
    return this.router.createUrlTree(['/projects']);
  }
}
