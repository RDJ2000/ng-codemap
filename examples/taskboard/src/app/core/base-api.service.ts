import { HttpClient } from '@angular/common/http';
import { inject } from '@angular/core';
import { API_URL } from './tokens';

/** Shared plumbing for API services: HTTP client and base URL. */
export abstract class BaseApi {
  protected http = inject(HttpClient);
  protected base = inject(API_URL);

  protected url(path: string): string {
    return `${this.base}${path}`;
  }
}
