import { Injectable, inject } from '@angular/core';
import { Actions, createEffect, ofType } from '@ngrx/effects';
import { catchError, map, of, switchMap, tap } from 'rxjs';
import { Api, Toasts } from '../shared/api.service';
import { VisitsActions } from './visits.actions';

@Injectable()
export class VisitsEffects {
  private readonly actions$ = inject(Actions);
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);

  readonly load$ = createEffect(() =>
    this.actions$.pipe(
      ofType(VisitsActions.load),
      switchMap(() =>
        this.api.update().pipe(
          tap(() => this.toasts.success('ok')),
          map((ids) => VisitsActions.loadSuccess({ ids })),
          catchError((e: Error) => of(VisitsActions.loadFailure({ error: e.message }))),
        ),
      ),
    ),
  );
}
