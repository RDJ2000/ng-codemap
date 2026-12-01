import { createReducer, on } from '@ngrx/store';
import { Task } from '../../core/models';
import { addTaskSuccess, loadTasks, loadTasksFailure, loadTasksSuccess, moveTask, removeTask } from './tasks.actions';

export interface TasksState {
  tasks: Task[];
  loading: boolean;
  error: string | null;
}

export const initialState: TasksState = { tasks: [], loading: false, error: null };

export const tasksReducer = createReducer(
  initialState,
  on(loadTasks, (state) => ({ ...state, loading: true, error: null })),
  on(loadTasksSuccess, (state, { tasks }) => ({ ...state, tasks, loading: false })),
  on(loadTasksFailure, (state, { error }) => ({ ...state, loading: false, error })),
  on(addTaskSuccess, (state, { task }) => ({ ...state, tasks: [...state.tasks, task] })),
  on(moveTask, (state, { id, status }) => ({
    ...state,
    tasks: state.tasks.map((t) => (t.id === id ? { ...t, status } : t)),
  })),
  on(removeTask, (state, { id }) => ({ ...state, tasks: state.tasks.filter((t) => t.id !== id) })),
);
