import { HttpClient } from '@angular/common/http';
import { inject } from '@angular/core';

export abstract class CrudService {
  protected readonly http = inject(HttpClient);
  protected readonly config = inject(CONFIG);
  protected abstract readonly resource: string;

  private get url(): string {
    return `${this.config.baseUrl}/${this.resource}`;
  }

  getAll() {
    return this.http.get(this.url);
  }

  getById(id: string) {
    return this.http.get(`${this.url}/${id}`);
  }
}
