import { createFeatureSelector, createSelector } from '@ngrx/store';
import { TaskStatus } from '../../core/models';
import { TasksState } from './tasks.reducer';

export const selectTasksState = createFeatureSelector<TasksState>('tasks');

export const selectTasks = createSelector(selectTasksState, (s) => s.tasks);
export const selectLoading = createSelector(selectTasksState, (s) => s.loading);
export const selectError = createSelector(selectTasksState, (s) => s.error);

export const selectTodo = createSelector(selectTasks, (tasks) => tasks.filter((t) => t.status === TaskStatus.Todo));
export const selectOpenCount = createSelector(selectTasks, (tasks) => tasks.filter((t) => t.status !== TaskStatus.Done).length);
