export enum TaskStatus {
  Todo = 'todo',
  Doing = 'doing',
  Done = 'done',
}

export type Priority = 'low' | 'medium' | 'high';

export type Role = 'admin' | 'member';

export interface User {
  id: number;
  name: string;
  role: Role;
}

export interface Project {
  id: number;
  name: string;
  ownerId: number;
}

export interface Task {
  id: number;
  projectId: number;
  title: string;
  description?: string;
  status: TaskStatus;
  priority: Priority;
  assigneeId?: number;
  dueDate?: string;
}

export interface TaskFilter {
  query: string;
  status: TaskStatus | 'all';
  priority: Priority | 'all';
}

export interface Page<T> {
  items: T[];
  total: number;
}
