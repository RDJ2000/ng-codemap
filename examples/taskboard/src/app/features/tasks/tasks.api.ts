import { Injectable } from '@angular/core';
import { BaseApi } from '../../core/base-api.service';
import { Task } from '../../core/models';

@Injectable({ providedIn: 'root' })
export class TasksApi extends BaseApi {
  list(projectId: number) {
    return this.http.get<Task[]>(this.url('/tasks'), { params: { projectId } });
  }

  create(task: Omit<Task, 'id'>) {
    return this.http.post<Task>(this.url('/tasks'), task);
  }

  patch(id: number, changes: Partial<Task>) {
    return this.http.patch<Task>(this.url(`/tasks/${id}`), changes);
  }

  remove(id: number) {
    return this.http.delete<void>(this.url(`/tasks/${id}`));
  }
}
