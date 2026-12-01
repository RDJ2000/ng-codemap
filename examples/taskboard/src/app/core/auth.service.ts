import { Injectable, computed, signal } from '@angular/core';
import { tap } from 'rxjs';
import { BaseApi } from './base-api.service';
import { User } from './models';

@Injectable({ providedIn: 'root' })
export class AuthService extends BaseApi {
  private readonly _user = signal<User | null>(null);
  readonly user = this._user.asReadonly();
  readonly isLoggedIn = computed(() => this._user() !== null);
  readonly isAdmin = computed(() => this._user()?.role === 'admin');
  readonly displayName = computed(() => this._user()?.name ?? 'guest');

  login(email: string, password: string) {
    return this.http.post<User>(this.url('/login'), { email, password }).pipe(tap((u) => this._user.set(u)));
  }

  logout() {
    this._user.set(null);
    return this.http.post<void>(this.url('/logout'), {});
  }
}
