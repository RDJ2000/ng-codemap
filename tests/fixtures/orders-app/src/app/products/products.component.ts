import { Component } from '@angular/core';
import { ProductsService } from './products.service';

@Component({
  selector: 'app-products',
  template: `
    <ul>
      <li *ngFor="let p of products" (click)="select(p)">{{ p.name }}</li>
    </ul>
    <p *ngIf="empty">None</p>
  `,
})
export class ProductsComponent {
  products: unknown[] = [];
  empty = false;

  constructor(private api: ProductsService) {}

  select(p: unknown) {
    this.api.select(p);
  }
}
