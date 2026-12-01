import { Component, computed, inject, input, output, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Priority, Task, TaskStatus } from '../../core/models';

@Component({
  selector: 'app-task-form',
  imports: [ReactiveFormsModule],
  templateUrl: './task-form.component.html',
})
export class TaskFormComponent {
  private fb = inject(NonNullableFormBuilder);

  projectId = input.required<number>();
  created = output<Omit<Task, 'id'>>();

  readonly priorities: Priority[] = ['low', 'medium', 'high'];

  form = this.fb.group({
    title: ['', [Validators.required, Validators.minLength(3)]],
    description: [''],
    priority: ['medium' as Priority],
    dueDate: [''],
  });

  private formStatus = toSignal(this.form.statusChanges, { initialValue: this.form.status });
  canSubmit = computed(() => this.formStatus() === 'VALID');
  submitted = signal(false);

  submit() {
    if (this.form.invalid) {
      this.submitted.set(true);
      return;
    }
    const value = this.form.getRawValue();
    this.created.emit({
      projectId: this.projectId(),
      title: value.title,
      description: value.description || undefined,
      priority: value.priority,
      status: TaskStatus.Todo,
      dueDate: value.dueDate || undefined,
    });
    this.form.reset();
    this.submitted.set(false);
  }
}
