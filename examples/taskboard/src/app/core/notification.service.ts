import { Injectable, computed, effect, signal } from '@angular/core';

export interface Toast {
  id: number;
  message: string;
  level: 'info' | 'error';
}

@Injectable({ providedIn: 'root' })
export class NotificationService {
  private nextId = 1;
  readonly toasts = signal<Toast[]>([]);
  readonly count = computed(() => this.toasts().length);
  readonly hasErrors = computed(() => this.toasts().some((t) => t.level === 'error'));

  constructor() {
    // Keep the stack short.
    effect(() => {
      if (this.count() > 5) {
        this.toasts.update((list) => list.slice(-5));
      }
    });
  }

  push(message: string, level: Toast['level'] = 'info') {
    const id = this.nextId++;
    this.toasts.update((list) => [...list, { id, message, level }]);
    setTimeout(() => this.dismiss(id), 4000);
  }

  dismiss(id: number) {
    this.toasts.update((list) => list.filter((t) => t.id !== id));
  }

  clear() {
    this.toasts.set([]);
  }
}
