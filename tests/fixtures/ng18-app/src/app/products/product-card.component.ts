import { Component, EventEmitter, Input, Output } from '@angular/core';
import { Product } from './product.model';

@Component({
  selector: 'app-product-card',
  template: '<div>{{ product.name }}</div>',
  standalone: false,
})
export class ProductCardComponent {
  @Input() product!: Product;
  @Output() picked = new EventEmitter<Product>();
}
