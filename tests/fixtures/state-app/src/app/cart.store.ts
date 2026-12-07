import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class CartStore {
  private http = inject(HttpClient);
  items = signal<string[]>([]);
  count = computed(() => this.items().length);
  changed$ = new BehaviorSubject<number>(0);

  load() {
    this.http.get<string[]>('/api/cart').subscribe((items) => {
      this.items.set(items);
      this.changed$.next(items.length);
    });
  }

  add(item: string) {
    this.items.update((list) => [...list, item]);
  }
}
