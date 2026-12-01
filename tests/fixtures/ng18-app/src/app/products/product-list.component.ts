import { Component, EventEmitter, HostListener, Input, OnInit, Output } from '@angular/core';
import { FormBuilder } from '@angular/forms';
import { BaseComponent } from '../shared/base.component';
import { ProductsService } from './products.service';
import { Product } from './product.model';

@Component({
  selector: 'app-product-list',
  templateUrl: './product-list.component.html',
  standalone: false,
})
export class ProductListComponent extends BaseComponent implements OnInit {
  @Input() title = '';
  @Output() selected = new EventEmitter<Product>();
  products: Product[] = [];
  form = this.fb.group({ query: [''], category: [''] });

  constructor(
    private api: ProductsService,
    private fb: FormBuilder,
  ) {
    super();
  }

  ngOnInit() {
    this.track('products');
    this.api.search('').subscribe((p) => (this.products = p));
  }

  onPick(p: Product) {
    this.selected.emit(p);
  }

  @HostListener('window:resize')
  onResize() {
    this.api.refresh();
  }
}
