import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Store } from '@ngrx/store';
import { Priority, Task, TaskStatus } from '../../core/models';
import { PAGE_SIZES } from '../../core/tokens';
import { RelativeTimePipe } from '../../shared/relative-time.pipe';
import { StatusBadgeComponent } from '../../shared/status-badge.component';
import { isOverdue } from '../tasks/task-utils';
import { selectTasks } from '../tasks/tasks.selectors';

type SortKey = 'title' | 'status' | 'priority' | 'dueDate';
type SortDir = 'asc' | 'desc';

const PRIORITY_ORDER: Record<Priority, number> = { low: 1, medium: 2, high: 3 };
const CSV_HEADER = ['id', 'title', 'status', 'priority', 'dueDate'] as const;

@Component({
  selector: 'app-reports',
  imports: [RelativeTimePipe, StatusBadgeComponent],
  templateUrl: './reports.component.html',
})
export class ReportsComponent {
  private store = inject(Store);
  readonly pageSizes = inject(PAGE_SIZES);
  readonly tasks = this.store.selectSignal(selectTasks);

  constructor() {
    // Any change to the filtered set sends the table back to page one.
    effect(() => {
      this.filtered();
      untracked(() => this.page.set(1));
    });
  }

  // #region Filters
  readonly statuses = Object.values(TaskStatus);
  query = signal('');
  statusFilter = signal<TaskStatus | 'all'>('all');
  priorityFilter = signal<Priority | 'all'>('all');
  dateFrom = signal('');
  dateTo = signal('');

  filtered = computed(() => {
    const q = this.query().trim().toLowerCase();
    const from = this.dateFrom();
    const to = this.dateTo();
    return this.tasks().filter(
      (t) =>
        (this.statusFilter() === 'all' || t.status === this.statusFilter()) &&
        (this.priorityFilter() === 'all' || t.priority === this.priorityFilter()) &&
        (!q || t.title.toLowerCase().includes(q)) &&
        (!from || (t.dueDate ?? '') >= from) &&
        (!to || (t.dueDate ?? '9999') <= to),
    );
  });

  hasFilters = computed(
    () => !!this.query() || this.statusFilter() !== 'all' || this.priorityFilter() !== 'all' || !!this.dateFrom() || !!this.dateTo(),
  );

  setQuery(value: string) {
    this.query.set(value);
  }

  setStatusFilter(value: TaskStatus | 'all') {
    this.statusFilter.set(value);
  }

  setPriorityFilter(value: Priority | 'all') {
    this.priorityFilter.set(value);
  }

  setDateRange(from: string, to: string) {
    this.dateFrom.set(from);
    this.dateTo.set(to);
  }

  resetFilters() {
    this.query.set('');
    this.statusFilter.set('all');
    this.priorityFilter.set('all');
    this.setDateRange('', '');
  }
  // #endregion

  // #region Sorting
  sortKey = signal<SortKey>('title');
  sortDir = signal<SortDir>('asc');

  sorted = computed(() => [...this.filtered()].sort((a, b) => this.compare(a, b)));

  toggleSort(key: SortKey) {
    if (this.sortKey() === key) {
      this.sortDir.update((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      this.sortKey.set(key);
      this.sortDir.set('asc');
    }
  }

  sortIcon(key: SortKey): string {
    if (this.sortKey() !== key) return '';
    return this.sortDir() === 'asc' ? '▲' : '▼';
  }

  private compare(a: Task, b: Task): number {
    let result: number;
    switch (this.sortKey()) {
      case 'priority':
        result = PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
        break;
      case 'dueDate':
        result = (a.dueDate ?? '').localeCompare(b.dueDate ?? '');
        break;
      case 'status':
        result = a.status.localeCompare(b.status);
        break;
      default:
        result = a.title.localeCompare(b.title);
    }
    return this.sortDir() === 'asc' ? result : -result;
  }
  // #endregion

  // #region Pagination
  page = signal(1);
  pageSize = signal(this.pageSizes[0] ?? 10);

  pageCount = computed(() => Math.max(1, Math.ceil(this.sorted().length / this.pageSize())));
  rows = computed(() => {
    const start = (this.page() - 1) * this.pageSize();
    return this.sorted().slice(start, start + this.pageSize());
  });
  canPrev = computed(() => this.page() > 1);
  canNext = computed(() => this.page() < this.pageCount());

  nextPage() {
    if (this.canNext()) this.page.update((p) => p + 1);
  }

  prevPage() {
    if (this.canPrev()) this.page.update((p) => p - 1);
  }

  goTo(page: number) {
    this.page.set(Math.min(Math.max(1, page), this.pageCount()));
  }

  goFirst() {
    this.goTo(1);
  }

  goLast() {
    this.goTo(this.pageCount());
  }

  setPageSize(size: number) {
    this.pageSize.set(size);
    this.goTo(1);
  }
  // #endregion

  // #region Selection
  selected = signal<ReadonlySet<number>>(new Set());

  selectedCount = computed(() => this.selected().size);
  allOnPageSelected = computed(() => this.rows().length > 0 && this.rows().every((t) => this.selected().has(t.id)));

  isSelected(id: number): boolean {
    return this.selected().has(id);
  }

  toggleRow(id: number) {
    this.selected.update((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  togglePage() {
    const ids = this.rows().map((t) => t.id);
    const all = this.allOnPageSelected();
    this.selected.update((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (all) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }

  selectAllFiltered() {
    this.selected.set(new Set(this.filtered().map((t) => t.id)));
  }

  invertSelection() {
    const current = this.selected();
    this.selected.set(new Set(this.filtered().filter((t) => !current.has(t.id)).map((t) => t.id)));
  }

  clearSelection() {
    this.selected.set(new Set());
  }
  // #endregion

  // #region Summary
  byStatus = computed(() => {
    const counts: Record<TaskStatus, number> = { [TaskStatus.Todo]: 0, [TaskStatus.Doing]: 0, [TaskStatus.Done]: 0 };
    for (const t of this.filtered()) counts[t.status]++;
    return counts;
  });

  byPriority = computed(() => {
    const counts: Record<Priority, number> = { low: 0, medium: 0, high: 0 };
    for (const t of this.filtered()) counts[t.priority]++;
    return counts;
  });

  overdueCount = computed(() => this.filtered().filter((t) => isOverdue(t)).length);
  completion = computed(() => (this.filtered().length ? this.byStatus()[TaskStatus.Done] / this.filtered().length : 0));

  statusLabel(status: TaskStatus): string {
    return status === TaskStatus.Doing ? 'In progress' : status === TaskStatus.Done ? 'Done' : 'To do';
  }

  priorityClass(priority: Priority): string {
    return `priority-${priority}`;
  }

  formatPercent(ratio: number): string {
    return `${Math.round(ratio * 100)}%`;
  }
  // #endregion

  // #region Export
  buildFileName(prefix: string): string {
    return `${prefix}-${new Date().toISOString().slice(0, 10)}.csv`;
  }

  escapeCell(value: string | number | undefined): string {
    const text = String(value ?? '');
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  toCsv(rows: readonly Task[]): string {
    const lines = rows.map((t) => CSV_HEADER.map((key) => this.escapeCell(t[key])).join(','));
    return [CSV_HEADER.join(','), ...lines].join('\n');
  }

  download(name: string, content: string) {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
  }

  exportAll() {
    this.download(this.buildFileName('tasks'), this.toCsv(this.sorted()));
  }

  exportSelected() {
    const ids = this.selected();
    this.download(this.buildFileName('selected'), this.toCsv(this.sorted().filter((t) => ids.has(t.id))));
  }
  // #endregion
}
