import { Component, computed, input, model, output } from '@angular/core';
import { Task, TaskStatus } from '../../core/models';
import { HighlightDirective } from '../../shared/highlight.directive';
import { RelativeTimePipe } from '../../shared/relative-time.pipe';
import { StatusBadgeComponent } from '../../shared/status-badge.component';
import { isOverdue } from './task-utils';

const NEXT: Record<TaskStatus, TaskStatus | null> = {
  [TaskStatus.Todo]: TaskStatus.Doing,
  [TaskStatus.Doing]: TaskStatus.Done,
  [TaskStatus.Done]: null,
};

export interface MoveEvent {
  id: number;
  status: TaskStatus;
}

@Component({
  selector: 'app-task-card',
  imports: [StatusBadgeComponent, RelativeTimePipe, HighlightDirective],
  templateUrl: './task-card.component.html',
})
export class TaskCardComponent {
  task = input.required<Task>();
  selected = model(false);
  moved = output<MoveEvent>();
  removed = output<number>();

  nextStatus = computed(() => NEXT[this.task().status]);
  overdue = computed(() => isOverdue(this.task()));
  dueSoon = computed(() => !!this.task().dueDate && !this.overdue());

  advance() {
    const next = this.nextStatus();
    if (next) {
      this.moved.emit({ id: this.task().id, status: next });
    }
  }

  remove() {
    this.removed.emit(this.task().id);
  }

  toggle() {
    this.selected.update((v) => !v);
  }
}
