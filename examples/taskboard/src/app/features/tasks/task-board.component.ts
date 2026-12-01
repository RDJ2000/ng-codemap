import { Component, OnInit, computed, effect, inject, input, signal } from '@angular/core';
import { Store } from '@ngrx/store';
import { NotificationService } from '../../core/notification.service';
import { Task, TaskFilter, TaskStatus } from '../../core/models';
import { MoveEvent, TaskCardComponent } from './task-card.component';
import { TaskFiltersComponent } from './task-filters.component';
import { TaskFormComponent } from './task-form.component';
import { applyFilter, groupByStatus } from './task-utils';
import { addTask, loadTasks, moveTask, removeTask } from './tasks.actions';
import { selectError, selectLoading, selectTasks } from './tasks.selectors';

@Component({
  selector: 'app-task-board',
  imports: [TaskCardComponent, TaskFormComponent, TaskFiltersComponent],
  templateUrl: './task-board.component.html',
})
export class TaskBoardComponent implements OnInit {
  private store = inject(Store);
  private notify = inject(NotificationService);

  projectId = input.required<number>();

  filter = signal<TaskFilter>({ query: '', status: 'all', priority: 'all' });
  selectedIds = signal<ReadonlySet<number>>(new Set());

  tasks = this.store.selectSignal(selectTasks);
  loading = this.store.selectSignal(selectLoading);
  error = this.store.selectSignal(selectError);

  readonly statuses = Object.values(TaskStatus);

  columns = computed(() => groupByStatus(applyFilter(this.tasks(), this.filter())));
  total = computed(() => this.tasks().length);
  doneRatio = computed(() => (this.total() ? this.columns()[TaskStatus.Done].length / this.total() : 0));
  selectedCount = computed(() => this.selectedIds().size);

  constructor() {
    effect(() => {
      const message = this.error();
      if (message) {
        this.notify.push(message, 'error');
      }
    });
  }

  ngOnInit() {
    this.store.dispatch(loadTasks({ projectId: this.projectId() }));
  }

  add(task: Omit<Task, 'id'>) {
    this.store.dispatch(addTask({ task }));
  }

  move(event: MoveEvent) {
    this.store.dispatch(moveTask(event));
  }

  remove(id: number) {
    this.store.dispatch(removeTask({ id }));
    this.setSelected(id, false);
  }

  isSelected(id: number): boolean {
    return this.selectedIds().has(id);
  }

  setSelected(id: number, on: boolean) {
    this.selectedIds.update((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  clearSelection() {
    this.selectedIds.set(new Set());
  }

  removeSelected() {
    for (const id of this.selectedIds()) {
      this.remove(id);
    }
    this.clearSelection();
  }
}
