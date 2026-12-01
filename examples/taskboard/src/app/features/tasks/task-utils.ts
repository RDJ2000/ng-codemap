import { Priority, Task, TaskFilter, TaskStatus } from '../../core/models';

const PRIORITY_WEIGHT: Record<Priority, number> = { high: 3, medium: 2, low: 1 };

export function applyFilter(tasks: readonly Task[], filter: TaskFilter): Task[] {
  const query = filter.query.trim().toLowerCase();
  return tasks.filter(
    (t) =>
      (filter.status === 'all' || t.status === filter.status) &&
      (filter.priority === 'all' || t.priority === filter.priority) &&
      (!query || t.title.toLowerCase().includes(query)),
  );
}

export function sortByPriority(tasks: readonly Task[]): Task[] {
  return [...tasks].sort((a, b) => PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority]);
}

export function groupByStatus(tasks: readonly Task[]): Record<TaskStatus, Task[]> {
  const groups: Record<TaskStatus, Task[]> = {
    [TaskStatus.Todo]: [],
    [TaskStatus.Doing]: [],
    [TaskStatus.Done]: [],
  };
  for (const task of sortByPriority(tasks)) {
    groups[task.status].push(task);
  }
  return groups;
}

export const isOverdue = (task: Task, now: number = Date.now()): boolean =>
  !!task.dueDate && task.status !== TaskStatus.Done && Date.parse(task.dueDate) < now;
