import { Injectable, inject } from '@angular/core';
import { Actions, createEffect, ofType } from '@ngrx/effects';
import { catchError, concatMap, map, mergeMap, of, switchMap, tap } from 'rxjs';
import { NotificationService } from '../../core/notification.service';
import { addTask, addTaskSuccess, loadTasks, loadTasksFailure, loadTasksSuccess, moveTask, removeTask } from './tasks.actions';
import { TasksApi } from './tasks.api';

@Injectable()
export class TasksEffects {
  private actions$ = inject(Actions);
  private api = inject(TasksApi);
  private notify = inject(NotificationService);

  load$ = createEffect(() =>
    this.actions$.pipe(
      ofType(loadTasks),
      switchMap(({ projectId }) =>
        this.api.list(projectId).pipe(
          map((tasks) => loadTasksSuccess({ tasks })),
          catchError((err: Error) => of(loadTasksFailure({ error: err.message }))),
        ),
      ),
    ),
  );

  add$ = createEffect(() =>
    this.actions$.pipe(
      ofType(addTask),
      mergeMap(({ task }) =>
        this.api.create(task).pipe(
          map((created) => addTaskSuccess({ task: created })),
          catchError((err: Error) => of(loadTasksFailure({ error: err.message }))),
        ),
      ),
    ),
  );

  persistMove$ = createEffect(
    () => this.actions$.pipe(ofType(moveTask), concatMap(({ id, status }) => this.api.patch(id, { status }))),
    { dispatch: false },
  );

  persistRemove$ = createEffect(
    () => this.actions$.pipe(ofType(removeTask), concatMap(({ id }) => this.api.remove(id))),
    { dispatch: false },
  );

  notifyAdded$ = createEffect(
    () => this.actions$.pipe(ofType(addTaskSuccess), tap(() => this.notify.push('Task created'))),
    { dispatch: false },
  );
}
