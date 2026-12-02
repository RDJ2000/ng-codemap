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

Status: early (0.2). Built and tested on Angular 18, 19 and 20 fixtures and one demo app; not yet used on a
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
| `view [root]` | Writes `.codemap/architecture.html`, an interactive page of the architecture, and opens it. |
| `init [root]` | Adds a "use the code map first" block to `CLAUDE.md`, `.github/copilot-instructions.md` and `.cursor/rules/ng-codemap.mdc`. |

Options: `--out <dir>` output folder (default `.codemap`), `--include <glob>` source globs relative to the
root (default `src/**/*.ts`, repeatable), `--debounce <ms>` for `watch`. `init` also takes
`--targets claude,copilot,cursor,agents`, `--dry-run` and `--remove`.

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
| Forms | `FormGroup/FormControl/FormArray` and `FormBuilder`, control names |
| Field usage | `FIELDS.md`: every use of each interface property and enum member, in source and templates (properties are matched by name only; enum members exactly) |

Anything that cannot be resolved from syntax is left out or marked `?`, never guessed.

## Output

```
.codemap/
  INDEX.md             routes + one line per file (folder summaries above 40 files); start here
  FIELDS.md            where every model field is used
  files/<path>.md      one compact entry per source file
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
- **Versions.** Tested against Angular 18, 19 and 20 (TypeScript 5.4 to 5.9). Newer constructs (Angular 22
  `@Service`, template arrow functions, ...) are not handled. Other versions run with a warning.
- **Inherited members in templates** are not linked yet: a template that calls a method or reads a signal
  declared in a base class shows no link for it.
- **signalStore** members are read only from literal objects; custom features and spreads are listed as
  `other features: name?`.
- **URLs:** anything not fixed by syntax is shown as `{name}` with a `?`. Subclass values are filled in only
  from `readonly x = 'literal'` members, and only the declaring class's own getters are expanded.
- **Lazy routes** get the parent path only when `loadChildren` names a route table in the project.
  `RouterModule.forChild` tables that cannot be traced to a mount are shown with a leading `?`.
- `watch` was only tested on Windows and on a 33-file project.

## Development

```
npm install
npm run setup:fixtures   # installs the Angular 18/19 compilers the fixtures use, and the demo app's deps
npm test                 # fixtures for Angular 18, 19 and 20, the demo app, watch, init, the viewer
npm run build
node scripts/verify-ranges.mjs examples/taskboard    # check every range against the source
node scripts/savings-demo.mjs examples/taskboard     # token-savings simulation
```

Layout: `src/core` (types, AST helpers), `src/loader` (project and Angular version), `src/angular/detectors`
(one file per concept), `src/link.ts`, `src/output`, `src/build.ts` (incremental builder), `src/watch.ts`,
`src/init.ts`, `src/cli`. `examples/taskboard` is an Angular 20 app (signals, computed, effects, NgRx, guards,
forms, a 270-line component) that compiles with `ngc` and is used for testing.

## License

MIT, see [LICENSE](LICENSE). The architecture page bundles [Cytoscape.js](https://js.cytoscape.org) and
[cytoscape-dagre](https://github.com/cytoscape/cytoscape.js-dagre) (which includes dagre), both MIT; their
license texts ship in `dist/view/vendor/`.
