import { Component, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder } from '@angular/forms';
import { Store } from '@ngrx/store';
import { combineLatest } from 'rxjs';
import { BaseListComponent } from '../shared/base-list.component';
import { selectVisitIds, visitsFeature } from '../state/visits.reducer';

@Component({ selector: 'app-visit-list', standalone: true, template: '' })
export class VisitListComponent extends BaseListComponent {
  private readonly store = inject(Store);
  readonly ids = inject(Store).selectSignal(selectVisitIds);
  readonly error = this.store.selectSignal(visitsFeature.selectError);
  private readonly rows$ = combineLatest([inject(Store).select(selectVisitIds)]);
  readonly rows = toSignal(this.rows$);
  readonly status = signal('all');
  readonly search = inject(FormBuilder).group({ q: [''] });

  hasChanges(): boolean {
    return (
      this.status() !== 'all'
    );
  }

  reset(): void {
    this.status.set('all');
  }

  filterBy(status: string): void {
    this.status.set(status);
    this.page.set(1);
  }
}
