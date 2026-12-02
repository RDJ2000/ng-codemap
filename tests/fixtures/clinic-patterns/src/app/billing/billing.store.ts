import { computed } from '@angular/core';
import { signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import { withLogger } from './logger';

export const BillingStore = signalStore(
  withState({ filter: 'all', loading: false }),
  withComputed(({ filter }) => ({
    visible: computed(() => filter()),
  })),
  withMethods(() => ({
    setFilter(_filter: string): void {},
    markPaid: (_id: string): void => {},
  })),
  withLogger(),
);
