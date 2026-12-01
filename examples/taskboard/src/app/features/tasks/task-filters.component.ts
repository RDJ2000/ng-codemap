import { Component, linkedSignal, model } from '@angular/core';
import { Priority, TaskFilter, TaskStatus } from '../../core/models';

@Component({
  selector: 'app-task-filters',
  templateUrl: './task-filters.component.html',
})
export class TaskFiltersComponent {
  filter = model.required<TaskFilter>();

  readonly statuses: TaskFilter['status'][] = ['all', ...Object.values(TaskStatus)];
  readonly priorities: TaskFilter['priority'][] = ['all', 'low', 'medium', 'high'];

  /** Local text while typing; resets whenever the parent replaces the filter. */
  query = linkedSignal(() => this.filter().query);

  setQuery(query: string) {
    this.query.set(query);
    this.filter.update((f) => ({ ...f, query }));
  }

  setStatus(status: TaskFilter['status']) {
    this.filter.update((f) => ({ ...f, status }));
  }

  setPriority(priority: Priority | 'all') {
    this.filter.update((f) => ({ ...f, priority }));
  }

  reset() {
    this.filter.set({ query: '', status: 'all', priority: 'all' });
  }
}
