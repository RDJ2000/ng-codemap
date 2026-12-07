import { Component, OnInit, effect, inject, input, signal } from '@angular/core';
import { BasePage } from './base-page.component';
import { CartStore } from './cart.store';

@Component({ selector: 'app-cart', templateUrl: './cart.component.html' })
export class CartComponent extends BasePage implements OnInit {
  private store = inject(CartStore);
  title = input('Cart');
  page = signal(1);
  pageSize = signal(10);
  open = false;
  log: string[] = [];
  lastCount = 0;

  constructor() {
    super();
    effect(() => {
      if (this.page() > 1) this.pageSize.set(20);
    });
    effect(() => {
      this.page.set(this.pageSize() > 10 ? 1 : this.page());
    });
  }

  ngOnInit() {
    this.loading = true;
    this.store.load();
    this.store.changed$.subscribe((n) => {
      this.lastCount = n;
      this.log.push(`changed ${n}`);
      this.done();
    });
  }

  clear() {
    if (!this.open) return;
    this.store.items.set([]);
    this.page.set(1);
  }
}
