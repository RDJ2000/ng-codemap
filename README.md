# ng-codemap

A deterministic, offline **code map for Angular projects**. It reads your TypeScript and templates and writes
compact Markdown with **exact line ranges**, so an AI tool (or a person) can open `L29-31` instead of a whole
file. No AI calls, no network, no MCP server: just files that any tool can read.

```
## TaskBoardComponent L12-86 [Component <app-task-board> | standalone | tpl: .../task-board.component.html]
inject: Store, NotificationService @src/app/core/notification.service.ts:L9-38
state: L21 projectId(input.required) | L23 filter(signal) | L24 selectedIds(signal)
L26 tasks(selectSignal) select selectTasks @src/app/features/tasks/tasks.selectors.ts:L7
L32 columns(computed) deps: filter,tasks -> groupByStatus @src/app/features/tasks/task-utils.ts:L19-29
L58-61 remove -> TaskBoardComponent.setSelected dispatch removeTask @src/app/features/tasks/tasks.actions.ts:L12
tpl src/app/features/tasks/task-board.component.html
  L23-42 @default
    L29 <app-task-card> -> TaskCardComponent @src/app/features/tasks/task-card.component.ts:L19-48
      L34 (removed) -> TaskBoardComponent.remove L58-61
```

Status: early (0.3). Built and tested on Angular 16 to 20 fixtures and one demo app; not yet used on a
large real project. See [Results and limits](#results-and-limits).

## Quick start

Requires Node 20.19 or newer. In your Angular project:

```
npx ng-codemap build        # writes .codemap/
npx ng-codemap init         # tells AI tools to use the map first
npx ng-codemap watch        # keeps the map fresh while you edit
```

Or install it once: `npm install -g ng-codemap` (then drop the `npx`), or per project:
`npm install -D ng-codemap`.

To run from source instead:

```
git clone https://github.com/RDJ2000/ng-codemap.git
cd ng-codemap
npm install
npm run build
npm link             # puts `ng-codemap` on your PATH
```

## Commands

| Command | What it does |
|---|---|
| `build [root]` | Full build. Writes `.codemap/` and prints the estimated source-to-map size. |
| `watch [root]` | One full build, then re-analyses only changed files and rewrites only output files whose content changed (about 70-300 ms per edit on the demo app). Restart it after `npm install`. |
| `check [root]` | Exits 1 when the map is stale (source or template hashes differ). Use it in CI or a git hook. |
| `trace <target> [root]` | Shows what changes a reactive form control or a state field (signal, subject, property), what makes that code run, and what listens or runs because of it. `--json` for tools. |
| `triggers <Class>[.<name>] [root]` | For each event, lifecycle hook, listener or effect of a class: everything it changes, plus hotspots. `--json` for tools. |
| `view [root]` | Writes `.codemap/architecture.html`, an interactive page of the architecture, and opens it. |
| `init [root]` | Adds a "use the code map first" block to `CLAUDE.md`, `.github/copilot-instructions.md` and `.cursor/rules/ng-codemap.mdc`. |

Options: `--out <dir>` output folder (default `.codemap`), `--include <glob>` source globs relative to the
root (default `src/**/*.ts`, repeatable), `--debounce <ms>` for `watch`. `init` also takes
`--targets claude,copilot,cursor,agents`, `--dry-run` and `--remove`.

## Tracing reactive forms

```
$ ng-codemap trace OrderComponent.form.total
form.total  (OrderComponent, src/app/order.component.ts)  declared L7
Changed by
  L15 setValue (emitEvent: false)
      in form.qty.valueChanges callback, set up in watchQty L14
      <- ngOnInit L9
  L19 disable
      in recalc L17
      <- (blur) template L4
      <- form.address.city.valueChanges
Also changed through a group around it
  L22 reset form
      in save L22
      <- (ngSubmit) template L4
Listened to by
  nothing
```

Name a control as `Component.form.path`, `form.path` or just `path`; `*` stands for an array element. `<-` reads
"which was started by", nearest first.

- **Changes:** `setValue`, `patchValue`, `reset`, `enable`, `disable`, validators, errors, `markAs*`,
  `updateValueAndValidity`, adding and removing controls, `FormArray` methods and reassigning the form, each
  with its line, the surrounding `if` / `case` and the earlier `if (...) return` lines it comes `after:`. Operations
  written in the template, such as `(click)="form.reset()"`, are included.
- **Triggers:** lifecycle hooks, template events, `@HostListener`, input setters, `valueChanges` /
  `statusChanges`, other subscriptions, timers and `effect()`.
- **One of several:** when a method, `a ? b : c` or `[a, b][i]` picks the control, the change is listed under
  each candidate with `?`.
- **Cascades:** which listeners a change runs (none after `emitEvent: false`), and listeners that can trigger
  each other.
- **Across classes:** a form handed to a service method, a helper function (`resetAll(this.form)`) or a child
  component input (`[group]="form.controls.address"`, also through `@for` over `.controls`) is followed there.
  Changes and listeners in that code are listed under the parent's controls, with where they live and the call
  or binding that hands the form over; the child's own document says which parent binds it.
- **Map:** `build` writes the same facts to `files/<path>.forms.md`; large forms are split into an index and
  `.forms.p<N>.md` parts.

See [Results and limits](#results-and-limits).

## Tracing signals and other state

`trace` also takes a signal, subject or plain field, as `Class.field` or `field`:

```
$ ng-codemap trace CartComponent.page
CartComponent.page  (signal, src/app/cart.component.ts L9)
Changed by
  L21 set this.pageSize() > 10 ? 1 : this.page()
      in effect L20 callback, set up in constructor L15
  L38 set 1  after: if (!this.open) return
      in clear L35
      <- (click) template L4
  L3 set page() + 1 @src/app/cart.component.html
      in template (click)
Read by
  code: constructor
  template src/app/cart.component.html L1
Listened to by
  L17-19 effect L17
      set up in constructor
  L20-22 effect L20
      set up in constructor
A change here runs
  effect L17 in constructor → writes pageSize
  effect L20 in constructor → writes page
    effect L20 in constructor → writes page
Possible loops
  page → effect L20 → page
  page → effect L17 → pageSize → effect L20 → page
```

Indented lines in "A change here runs" are one step further: here, the `pageSize` that effect L17 writes runs
effect L20.

- **Fields:** `signal`, `linkedSignal`, `model`, inputs, `BehaviorSubject` / `Subject` / `ReplaySubject`,
  derived signals (`computed`, `toSignal`, `selectSignal`), and plain properties that code assigns.
- **Changes:** `set` / `update` / `next`, assignments (`this.x = `, `this.x.y = `, `++`), array and collection
  mutations, template statements (`(click)="open = !open"`), two-way bindings, a parent template binding an
  input, and writes from other classes (`this.store.items.set(...)`).
- **Triggers:** the same as for forms, plus effects, subscriptions to subjects, and calls from other classes and
  their templates (`(click)="auth.logout()"`).
- **Read by and cascades:** derived signals, code and template lines that read the field, and what a change runs
  through `computed`, `effect()` and subscriptions, including subscriptions in other classes. Effects that feed
  each other are reported as possible loops.
- **Map:** `files/<path>.state.md`, split into parts like the forms document when large.

The forms and state documents start with a summary table per form or class (where each control or field is
changed, by how many triggers, whether the user types into it, who reads or listens), capped at the 40 busiest
rows.

## Reading a component by trigger

`trace` starts from a control or field. In a large component the question is often the reverse: what does this
click, hook or listener actually do? `triggers` answers it for every trigger of a class, with hotspots first:

```
$ ng-codemap triggers OrderComponent
OrderComponent (src/app/order.component.ts)
Changed by the most triggers:
- form.total: 3 triggers, 2 places
- form: 2 triggers, 2 places
- form.qty: 2 triggers, 1 place

(blur) template L4
  recalc L17
    L19 disable form.total
    L20 setValidators form.qty

(ngSubmit) template L4
  save L22
    L22 reset form
      → runs form.address.city.valueChanges L11
      → runs form.qty.valueChanges L15
...
```

- Each trigger lists the methods it goes through (shared steps written once) and every form change and state
  write, including those in services, helpers and child components. `→ runs` names the listeners, effects and
  computed signals a change sets off; listeners and effects also have their own block.
- User events come first, then lifecycle hooks, then listeners and effects.
- **Hotspots:** the controls and fields changed by the most triggers, and the methods that change the most of
  them. These are where an edit is most likely to have effects elsewhere.
- `ng-codemap triggers OrderComponent.recalc` keeps only the triggers named so or going through that method.
- **Map:** `files/<path>.triggers.md`, split into an index and parts when large.

## Architecture page

```
npx ng-codemap view            # builds the map, writes .codemap/architecture.html and opens it
npx ng-codemap view --no-open
```

One self-contained, offline HTML file (about 600 kB; its content security policy blocks all network
access). It contains names, file paths and line numbers, not your source code.

- **Route map:** URL tree, the page each route renders, child components, guards and resolvers.
- **Trace:** pick a user event, method, action or endpoint and follow the chain, for example
  `(click) → child method → (output) parent handler → dispatch → effect → service → DELETE /tasks/:id`.
  Switch between "what leads here" and "what it does".
- **Forms** and **State:** pick a control or field to see what changes it and what a change runs, including
  code in services and child components; each change is listed with its line.
- **Components:** who renders a component, what it renders and injects, and the user events in its template.
- **Search** (`/`), details with `file:line`, "Open in VS Code" (when opened from the project folder), and
  **Copy context for AI**: the steps of a trace with their files and line ranges, ready to paste into a chat.

It is built from static analysis: dynamic behaviour may be missing, and dashed links were matched with
incomplete information (for example an HTTP call whose base URL is not known). `build` and `watch` remove the
page on their first run, because it would be out of date, so run `view` again after them.

## Using it with AI tools

1. `ng-codemap build` (or `watch`).
2. `ng-codemap init`. It adds one marked block to the instruction files your tools read. Your content and line
   endings are kept, running it again only refreshes the block, `--dry-run` previews and `--remove` undoes it.
3. The block tells the tool to start at `.codemap/INDEX.md`, open `.codemap/files/<source path>.md`, read only the
   cited line ranges, check `FIELDS.md` before renaming a model field, and never edit `.codemap/`.

If `.codemap/` is in `.gitignore`, tools that honour it (Cursor, Copilot) will not index the map: leave it
un-ignored or commit it.

**Map only.** You can also give an assistant just the map (INDEX, FIELDS and the file entries) and no source.
That works well for navigation and impact questions; it cannot answer questions that depend on code that is
not in the map (long function bodies, exact call arguments, template binding details). Short function bodies
are included after `=`; for anything longer the answer says "read lines L..-L..".

## What it maps

| Area | Details |
|---|---|
| Symbols | classes, methods, accessors, arrow members, exported consts and functions, interfaces, enums, type aliases, `InjectionToken`s, with exact line ranges |
| Angular | `@Component/@Injectable/@Directive/@Pipe/@NgModule`, selector, standalone (version aware), `imports`/`declarations`/`exports`/`bootstrap`, `host` |
| Routing | `Routes`, `provideRouter`, `RouterModule.forRoot/forChild`, nested paths, lazy `loadComponent`/`loadChildren` (child tables get the parent's path), guards including inherited ones, resolvers, route and parent `data` |
| DI | `inject()`, constructor params, `@Inject(TOKEN)`, fields inherited from base classes, `providers` (`useClass`/...), interceptors, `bootstrapApplication` |
| Members | `@Input/@Output/@ViewChild/@HostListener/@HostBinding`, `input()/output()/model()/viewChild()`, signals, `computed`/`linkedSignal`/`toSignal` dependencies, `effect()` with its writes (`untracked` marked) |
| Flows | method calls (linked to the target file and lines), inheritance, helper functions, state reads/writes (including state declared in base classes), calls on `inject(Type)`, output emits, HTTP calls with URLs (a base class's `url` getter is expanded, and subclasses list the endpoints they inherit), RxJS `pipe` summaries; short bodies of single-`return` methods |
| Templates | `@if/@for/@switch/@defer/@let`, `*ngIf/*ngFor`, event handlers linked to methods (including calls on an injected service or `signalStore`), member reads, pipes, directives, child components with their input/output links, form controls, reference variables, `ng-content` |
| NgRx | actions and `createActionGroup` events, reducers (also inside `createFeature`, with the line of each `on()`), selectors, effects (`ofType`, emitted actions), `dispatch`/`select`/`selectSignal` on an injected `Store`, `signalStore` state keys, computed names and methods with line ranges |
| Forms | `FormGroup/FormControl/FormArray` and `FormBuilder`, control trees, every change to a control (also in services, helpers and child components), `valueChanges` listeners and their triggers |
| State | signals, subjects and assigned properties: every write and its trigger, readers, and what a change runs through computed signals, effects and subscriptions |
| Field usage | `FIELDS.md`: every use of each interface property and enum member, in source and templates (properties are matched by name only; enum members exactly) |

Anything that cannot be resolved from syntax is left out or marked `?`, never guessed.

## Output

```
.codemap/
  INDEX.md             routes + one line per file (folder summaries above 40 files); start here
  FIELDS.md            where every model field is used
  files/<path>.md      one compact entry per source file
  files/<path>.forms.md  what changes each form control and why
  files/<path>.state.md  what changes each signal, subject or field and why
  files/<path>.triggers.md  what each event, hook or listener changes; hotspots
  files/<path>.rN.md   region files for classes with more than 40 members
  graph.json           the full graph, for tooling
  manifest.json        input hashes, used by `check`
```

A rebuild deletes only files the tool wrote itself (listed in `manifest.json`); anything else in the folder
stays. `--out` must be a new or empty folder, or one that already holds a map: the project folder, a folder
containing it, and other non-empty folders are refused. **Version 0.1.0 did not check this and deleted the
whole `--out` folder; upgrade before using `--out`.**

Names that repeat in a project (classes, selectors, pipes) are resolved through the imports of the file that
uses them. When that does not settle it, the link is left out and a call is marked `?`.

Huge classes are split: the main entry keeps an outline (regions with line spans, from `#region` markers,
then state/call coupling, then line order) and each region has its own file.

## How it works

- TypeScript is parsed with [ts-morph](https://ts-morph.com) (syntax only, no type checker, so it is fast and
  independent of the project's TypeScript version).
- Templates are parsed with **the project's own `@angular/compiler`**, resolved from its `node_modules`, so new
  template syntax is understood as soon as the project uses it. If it is missing (no `npm install`), templates
  are skipped and a warning is printed.
- Detectors are small modules in `src/angular/detectors/`, run in order and isolated from each other: a failing
  detector only adds a warning. `src/link.ts` then resolves names to files and line ranges across the project.
- Builds are incremental: each file's analysis is cached by content hash and re-used unless the file, its
  template, or a project-wide fact (model fields, enums, inherited injections) changed.

## Results and limits

- **Accuracy.** On the bundled demo app (33 files), AI agents answering six questions scored 100% exploring the
  source, 96% from the map alone and 93% reading the map and then the cited lines. The map-only result is after
  fixes made in response to failures on those same questions, so it needs held-out questions to be trusted.
  Details and rubric: [benchmarks/](benchmarks/README.md).
- **Tokens.** On a small app the map's fixed cost is about the size of the few files a task touches, so savings
  were -14% to +44% per task (+15% overall) in a simulation. The gain is expected to come from large files and
  large projects; that has not been measured on one yet. Estimates use about 4 characters per token.
- **Syntax only.** Aliases, deep call chains and dynamic code are not resolved. Property usage in `FIELDS.md`
  is matched by name.
- **Versions.** Tested against Angular 16 to 20. Newer constructs (Angular 22
  `@Service`, template arrow functions, ...) are not handled. Other versions run with a warning.
- **Inherited members in templates** are not linked in file entries yet: a template that calls a method or
  reads a signal declared in a base class shows no link for it there. Form and state tracing do use them.
- **signalStore** members are read only from literal objects; custom features and spreads are listed as
  `other features: name?`.
- **URLs:** anything not fixed by syntax is shown as `{name}` with a `?`. Subclass values are filled in only
  from `readonly x = 'literal'` members, and only the declaring class's own getters are expanded.
- **Lazy routes** get the parent path only when `loadChildren` names a route table in the project.
  `RouterModule.forChild` tables that cannot be traced to a mount are shown with a leading `?`.
- **Forms across classes** are followed through direct calls (`this.service.method(this.form)`,
  `helper(this.form)`, `this.method(control)`) and child component inputs, up to four calls deep. A form stored
  in a service field, passed through an observable, or bound to a child through a template variable that is not
  a `.controls` loop is not followed. A child's triggers are named in its own terms
  (`AddressFieldsComponent: (click) template L11`). When no caller passes a form to a parameter, operations such
  as `setValue`, `disable` or `markAsTouched` on it are listed as "Not resolved"; `reset`, `push`, `clear` and
  `insert` only when the parameter is declared with a form type. Controls built by a standalone function or from
  config are known only from how they are used.
  `after:` covers `if (...) return` / `throw` lines in the same function only. A user input is placed by its
  `formGroupName` / `formArrayName` nesting; where the template does not show the form, it is matched by name,
  with `?` when several controls share it. Tested on fixtures, a generated component and one small app.
- **State** writes are seen on `this.field` and `this.injected.field` only: a write through a local alias
  (`const s = this.state; s.x = 1`), an object passed to another class, or NgRx store state is not traced as a
  field write (NgRx has its own flow in the map). Plain properties count as state only when code assigns them.
  Reads from other classes are counted when they call a signal getter (`this.cart.items()`). Cascades stop after
  six steps or 25 lines.
- In the architecture page, calls made inside `valueChanges` callbacks start at the listener, but HTTP requests
  and dispatches written there still start at the method that subscribed.
- `watch` was only tested on Windows and on a 33-file project.

## Development

```
npm install
npm run setup:fixtures   # installs the Angular 18/19 compilers the fixtures use, and the demo app's deps
npm test                 # fixtures for Angular 16 to 20, forms, state, the demo app, watch, init, the viewer
npm run build
node scripts/verify-ranges.mjs examples/taskboard    # check every range against the source
node scripts/savings-demo.mjs examples/taskboard     # token-savings simulation
node scripts/large-form.mjs 600                      # timing on a generated 15,000-line form component
```

Layout: `src/core` (types, AST helpers), `src/loader` (project and Angular version), `src/angular/detectors`
(one file per concept), `src/link.ts`, `src/trace.ts` (form tracing), `src/output`, `src/build.ts` (incremental builder), `src/watch.ts`,
`src/init.ts`, `src/cli`. `examples/taskboard` is an Angular 20 app (signals, computed, effects, NgRx, guards,
forms, a 270-line component) that compiles with `ngc` and is used for testing.

## License

MIT, see [LICENSE](LICENSE). The architecture page bundles [Cytoscape.js](https://js.cytoscape.org) and
[cytoscape-dagre](https://github.com/cytoscape/cytoscape.js-dagre) (which includes dagre), both MIT; their
license texts ship in `dist/view/vendor/`.
