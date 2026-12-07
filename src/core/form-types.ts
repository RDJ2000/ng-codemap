/** Per-file facts about reactive forms, as written by the `form-trace` detector. */

/** `this.<root>` followed by control names; `*` is an array element, `?` a name known only at run time. */
export interface FormRef {
  root: string;
  path: string[];
}

export interface ControlDecl {
  path: string[];
  kind: 'group' | 'array' | 'control' | 'record';
  line: number;
  validators?: string;
}

export interface FormRootDecl {
  name: string;
  line: number;
  controls: ControlDecl[];
  /** Controls come from spreads or computed keys that syntax cannot enumerate. */
  dynamic?: boolean;
  /** An `@Input` / `input()`: the form comes from the parent component. */
  input?: boolean;
}

/**
 * A form handed to other code: `this.rules.prefill(this.form)`, `applyRules(this.form.controls.a)`,
 * `this.wipe(group)`. `to` is `Type.method` (as in call edges), a helper function name, or a member
 * of this class when `local`.
 */
export interface FormPass {
  to: string;
  local?: boolean;
  index: number;
  ref: FormRef;
  maybe?: boolean;
  line: number;
  context: FormContext;
}

/** A parameter that operations treat as a form; those operations use the root `arg:<member>:<index>`. */
export interface FormParam {
  root: string;
  name: string;
  member: string;
  line: number;
  /** Declared with a form type, or used in a way only a form can be. */
  formish: boolean;
  /** Worth listing as "not resolved" when no caller is found. */
  report: boolean;
}

/** What makes the code run, when it is not simply the member being called. */
export type FormVia =
  | { kind: 'listener'; ids: number[] }
  | { kind: 'async' | 'timer' | 'effect' | 'template'; label: string; line: number };

export interface FormContext {
  member: string;
  via?: FormVia;
}

export interface FormOp {
  ref: FormRef;
  op: string;
  line: number;
  context: FormContext;
  condition?: string;
  /** Earlier `if (...) return` lines the code gets past to reach this one. */
  after?: string[];
  /** The receiver can be one of several controls; this is one of them. */
  maybe?: boolean;
  /** `{ emitEvent: false }`: no listener fires. */
  silent?: boolean;
  /** `patchValue({ a, b })`: the keys written, when they are literal. */
  keys?: string[];
}

export interface FormListener {
  /** Unique within its class. */
  id: number;
  ref: FormRef;
  stream: 'valueChanges' | 'statusChanges' | 'events';
  line: number;
  end: number;
  context: FormContext;
  operators: string[];
}

export interface FormCall {
  to: string;
  line: number;
  context: FormContext;
}

export interface ClassForms {
  owner: string;
  roots: FormRootDecl[];
  /** Getters and fields that stand for a control: name -> what they point at. */
  aliases: Record<string, FormRef>;
  ops: FormOp[];
  listeners: FormListener[];
  /** Calls between members of the class (including inherited ones). */
  calls: FormCall[];
  /** Form operations on a receiver that syntax cannot name, such as a method parameter. */
  unresolved: { op: string; line: number; member: string; receiver: string }[];
  passes: FormPass[];
  params: FormParam[];
  /** A top-level function rather than a class; `owner` is its name. */
  fn?: boolean;
}
