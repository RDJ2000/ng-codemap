import { createFeature, createReducer, createSelector, on } from '@ngrx/store';
import { VisitsActions } from './visits.actions';

export const visitsFeature = createFeature({
  name: 'visits',
  reducer: createReducer(
    { ids: [] as string[], error: '' },
    on(VisitsActions.load, (state) => state),
    on(VisitsActions.loadSuccess, (state, { ids }) => ({ ...state, ids })),
    on(VisitsActions.loadFailure, VisitsActions.saveFailure, (state, { error }) => ({
      ...state,
      error,
    })),
  ),
});

export const selectVisitIds = createSelector(visitsFeature.selectVisitsState, (s) => s.ids);
