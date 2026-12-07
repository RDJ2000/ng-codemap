import type { SourceFile } from 'ts-morph';

export type SymbolKind = 'class' | 'method' | 'function' | 'property' | 'const' | 'token' | 'interface' | 'type' | 'enum';

export interface CodeSymbol {
  kind: SymbolKind;
  name: string;
  /** Class name for methods/properties. */
  owner?: string;
  /** 1-based inclusive line range. */
  start: number;
  end: number;
  /** Short annotation, e.g. "signal", "@Input", "action". */
  detail?: string;
  /** Members this symbol depends on (computed/effect/toSignal). */
  deps?: string[];
  /** RxJS pipeline summaries, e.g. "orders$ |> switchMap,map -> subscribe". */
  flow?: string[];
  /** Whitespace-collapsed source of short bodies (guards, computed, one-line helpers). */
  body?: string;
  /** State written by an effect, e.g. "page(untracked)". */
  writes?: string[];
  /** createActionGroup: the action creators it defines. */
  events?: { name: string; line: number }[];
  /** signalStore: features whose members cannot be read from syntax. */
  opaque?: string[];
  /** Classes: readonly members initialised with a string literal. */
  literals?: Record<string, string>;
}

/** A place where a model field (interface property or enum member) is used, matched by name. */
export interface FieldRef {
  name: string;
  /** Source or template file, relative to the root. */
  file: string;
  line: number;
}

export interface FieldDecl {
  /** Property name, or `Enum.Member` for enum members. */
  name: string;
  owner: string;
  line: number;
}

export type EdgeKind =
  | 'inject'
  | 'call'
  | 'read'
  | 'write'
  | 'emit'
  | 'http'
  | 'event'
  | 'bind'
  | 'child-bind'
  | 'uses-component'
  | 'uses-pipe'
  | 'uses-directive'
  | 'import'
  | 'provide'
  | 'bootstrap'
  | 'extends'
  | 'route'
  | 'ngrx-on'
  | 'ngrx-effect'
  | 'ngrx-emit'
  | 'ngrx-select';

export interface Edge {
  kind: EdgeKind;
  from: string;
  to: string;
  line: number;
  /** Line range of the target when known. */
  toRange?: [number, number];
  /** File of the target when it is outside the current file. */
  toFile?: string;
  /** Resolved display name of the target (e.g. the class behind a selector). */
  toName?: string;
  /** HTTP calls: the URL's parts, kept when a subclass could fill some of them in. */
  urlParts?: import('./url.js').UrlPart[];
  /** Selector used to resolve the target (child-bind). */
  via?: string;
  /** Free-form qualifier: "declarations", "useClass Foo", "interceptor". */
  detail?: string;
  uncertain?: boolean;
}

export type AngularKind = 'Component' | 'Injectable' | 'Directive' | 'Pipe' | 'NgModule';

export interface AngularMeta {
  kind: AngularKind;
  className: string;
  /** Selector, or the pipe name for pipes. */
  selector?: string;
  standalone?: boolean;
  /** Path relative to the project root. */
  templateFile?: string;
  inlineTemplate?: boolean;
  /** Keys of the `host: {}` object. */
  host?: string[];
}

export interface TemplateBlock {
  label: string;
  start: number;
  end: number;
  depth: number;
}

export interface TemplateEntry {
  /** Template file (relative) or the owning ts file for inline templates. */
  file: string;
  inline: boolean;
  owner: string;
  blocks: TemplateBlock[];
  edges: Edge[];
  /** Class members displayed or evaluated by the template -> template lines. */
  reads: Record<string, number[]>;
  /** Names read that are not members of the class (base-class members, template variables) -> lines. */
  otherReads?: Record<string, number[]>;
  /** Event handlers calling a method the class does not declare (usually inherited). */
  otherEvents?: { member: string; name: string; line: number }[];
  /** Pipe name -> lines. */
  pipes: Record<string, number[]>;
  /** Form control names (formControlName / formControl) -> lines. */
  controls: Record<string, number[]>;
  /** Controls bound in the template, by full path from the form: `['form', 'address', 'city']`. */
  formBindings?: { path: string[]; line: number }[];
  /** Form operations written in event handlers, e.g. `(click)="form.reset()"`. */
  formStatements?: { path: string[]; op: string; event: string; line: number; silent?: boolean }[];
  /** Child component inputs bound to a member path, e.g. `[group]="row"` inside `@for (row of form.controls.rows.controls)`. */
  formInputs?: { input: string; path: string[]; tag: string; line: number }[];
  /** Writes to component state in event handlers and two-way bindings. */
  stateStatements?: { target: string; op: string; value?: string; event: string; line: number }[];
  /** Every attribute / binding name seen on elements (for directive matching) -> first line. */
  attrs: Record<string, number>;
  /** Template reference variables. */
  refs: { name: string; tag: string; line: number }[];
}

export interface RouteEntry {
  /** Full path including parents, starting with "/". */
  path: string;
  line: number;
  kind: 'component' | 'lazy-component' | 'lazy-routes' | 'module' | 'redirect' | 'layout';
  target?: string;
  /** File the target lives in when known from a lazy import. */
  targetFile?: string;
  redirectTo?: string;
  /** Collapsed text of the route's `data` object, e.g. "{ role: 'admin' }". */
  data?: string;
  guards: string[];
  resolvers: string[];
  /** Variable or call that declares this route table. */
  table: string;
  /** The route this one is nested under (through `children` or `loadChildren`). */
  parent?: { file: string; line: number };
  /** Own guards that also apply to child routes (canActivate, canActivateChild, canMatch). */
  inheritable: string[];
  /** Guards applied by ancestor routes. */
  inherited: string[];
  /** `data` of the nearest ancestor that has some (only when this route has none). */
  parentData?: string;
  /** Registered with `RouterModule.forChild`: the mount path is unknown unless a lazy route resolves it. */
  forChild?: boolean;
}

export interface FileEntry {
  /** Path relative to the project root, forward slashes. */
  file: string;
  /** Short content hash of the ts file. */
  hash: string;
  lineCount: number;
  /** Relative path -> hash for every input that influences this entry (ts + templates). */
  inputs: Record<string, string>;
  /** Imported name -> project module path, or '' for a framework import. */
  imports: Record<string, string>;
  meta: AngularMeta[];
  symbols: CodeSymbol[];
  edges: Edge[];
  templates: TemplateEntry[];
  routes: RouteEntry[];
  /** Author-marked regions (`// #region x`, `// ==== x ====`), used to split huge files. */
  regions: { name: string; start: number; end: number }[];
  /** Interface properties and enum members declared in this file. */
  fieldDecls: FieldDecl[];
  /** Uses of model fields found in this file and its templates. */
  fieldRefs: FieldRef[];
  warnings: string[];
  /** Reactive form facts, only for files that have some. */
  forms?: import('./form-types.js').ClassForms[];
  /** State facts (signals, subjects, assigned fields), only for files that have some. */
  state?: import('./state-types.js').ClassState[];
}

export interface ComponentInfo {
  className: string;
  /** Absolute path of an external template. */
  templatePath?: string;
  inline?: { text: string; lineOffset: number };
}

/** Data detectors hand to later detectors for the same file. */
export interface SharedState {
  components: ComponentInfo[];
  /** class name -> field name -> injected type name */
  fields: Map<string, Map<string, string>>;
  /** class name -> injected fields inherited from ancestor classes (possibly in other files) */
  baseFields: Map<string, Map<string, string>>;
  /** class name -> state members (name -> kind) inherited from ancestor classes. */
  baseState: Map<string, Map<string, string>>;
  /** Names of every interface property in the project (for the field usage index). */
  fieldNames: Set<string>;
  /** Enum name -> member names. */
  enumMembers: Map<string, Set<string>>;
}

/** The subset of `@angular/compiler` this tool uses. */
export interface NgCompiler {
  parseTemplate(
    text: string,
    url: string,
    options?: Record<string, unknown>,
  ): { nodes: any[]; errors: unknown[] | null };
}

export interface AngularEnv {
  version?: string;
  major?: number;
  /** Whether a missing `standalone` flag means standalone (true from Angular 19). */
  standaloneDefault: boolean;
  /** The target project's own compiler, or null when it cannot be resolved. */
  compiler: NgCompiler | null;
  warnings: string[];
}

export interface DetectContext {
  root: string;
  relPath: string;
  sourceFile: SourceFile;
  env: AngularEnv;
  entry: FileEntry;
  shared: SharedState;
}

/** A detector mutates `ctx.entry`. A throwing detector only loses its own section. */
export interface Detector {
  name: string;
  run(ctx: DetectContext): void;
}
