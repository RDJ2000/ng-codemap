import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Product } from './product.model';

@Injectable({ providedIn: 'root' })
export class ProductsService {
  private base = '/api/products';

  constructor(private http: HttpClient) {}

  search(q: string) {
    return this.http.get<Product[]>(`/api/products/${q}`);
  }

  refresh() {
    return this.http.post(this.base + '/refresh', {});
  }
}
