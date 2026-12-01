import { Component, computed, input } from '@angular/core';
import { TaskStatus } from '../core/models';

const LABELS: Record<TaskStatus, string> = {
  [TaskStatus.Todo]: 'To do',
  [TaskStatus.Doing]: 'In progress',
  [TaskStatus.Done]: 'Done',
};

@Component({
  selector: 'app-status-badge',
  template: `<span class="badge" [attr.data-status]="status()">{{ label() }}</span>`,
})
export class StatusBadgeComponent {
  status = input.required<TaskStatus>();
  label = computed(() => LABELS[this.status()]);
}
