import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { AuthService } from './auth.service';

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const user = inject(AuthService).user();
  return user ? next(req.clone({ setHeaders: { 'X-User-Id': String(user.id) } })) : next(req);
};
