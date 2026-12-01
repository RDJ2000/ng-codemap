import { createAction, props } from '@ngrx/store';
import { Task, TaskStatus } from '../../core/models';

export const loadTasks = createAction('[Tasks] Load', props<{ projectId: number }>());
export const loadTasksSuccess = createAction('[Tasks] Load Success', props<{ tasks: Task[] }>());
export const loadTasksFailure = createAction('[Tasks] Load Failure', props<{ error: string }>());

export const addTask = createAction('[Tasks] Add', props<{ task: Omit<Task, 'id'> }>());
export const addTaskSuccess = createAction('[Tasks] Add Success', props<{ task: Task }>());

export const moveTask = createAction('[Tasks] Move', props<{ id: number; status: TaskStatus }>());
export const removeTask = createAction('[Tasks] Remove', props<{ id: number }>());
