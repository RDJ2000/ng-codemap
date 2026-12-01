import { InjectionToken } from '@angular/core';

export const API_URL = new InjectionToken<string>('API_URL', {
  providedIn: 'root',
  factory: () => '/api',
});

export const PAGE_SIZES = new InjectionToken<readonly number[]>('PAGE_SIZES', {
  providedIn: 'root',
  factory: () => [10, 25, 50],
});
