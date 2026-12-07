/** Per-class facts about state (signals, subjects, plain fields), as written by the `state-trace` detector. */
import type { FormContext } from './form-types.js';

export interface StateFieldDecl {
  name: string;
  /** `signal`, `computed`, `model`, `input`, `@Input`, `BehaviorSubject`, ..., or `field` for a plain property. */
  kind: string;
  line: number;
  end: number;
}

export interface StateWrite {
  target: string;
  /** Injected type, for a write to another class's state: `this.store.items.set(...)`. */
  type?: string;
  /** `set`, `update`, `next`, `=`, `.status =`, `push`, `++`, ... */
  op: string;
  /** Short text of the value written, when there is one. */
  value?: string;
  line: number;
  context: FormContext;
  condition?: string;
  after?: string[];
}

/** Code that runs when state changes: a `subscribe` on a subject, or an `effect()` on the signals it reads. */
export interface StateListener {
  /** Unique within its class. */
  id: number;
  kind: 'subscribe' | 'effect';
  /** What it listens to: one subject, or every signal the effect reads. */
  targets: string[];
  /** Injected type, for a subscription to another class's subject. */
  type?: string;
  line: number;
  end: number;
  context: FormContext;
  operators: string[];
}

export interface ClassState {
  owner: string;
  fields: StateFieldDecl[];
  writes: StateWrite[];
  listeners: StateListener[];
  /** Calls between members of the class, with the callback context they run in. */
  calls: { to: string; line: number; context: FormContext }[];
  /** Members that read each field (not counting writes). */
  reads: Record<string, string[]>;
}
