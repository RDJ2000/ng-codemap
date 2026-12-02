import { createActionGroup, emptyProps, props } from '@ngrx/store';

export const VisitsActions = createActionGroup({
  source: 'Visits',
  events: {
    Load: emptyProps(),
    'Load Success': props<{ ids: string[] }>(),
    'Load Failure': props<{ error: string }>(),
    'Save Failure': props<{ error: string }>(),
  },
});
