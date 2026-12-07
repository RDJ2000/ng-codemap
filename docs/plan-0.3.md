# 0.3 plan: reactive form tracing and Angular 16+

Two features, both additive: existing detectors, links and map output keep their behaviour.

## Goal

For any form or control in a very large component, answer:

1. What changes it, and on which line?
2. What makes that code run (lifecycle hook, user event, `valueChanges`, HTTP response, ...)?
3. What runs because it changed?

## What 0.2 does today

A test component that uses `patchValue`, `setValue`, `valueChanges`, `disable`, `setValidators` and `reset`
maps to:

```
L7 form(FormGroup(qty,total,address)) -> FormBuilder.group
L9-12 ngOnInit -> OrderComponent.watchQty, OrderComponent.recalc reads form
L13 ngOnChanges reads form
L17-21 recalc reads form
L22 save reads form
```

Every change shows as `reads form`. Control paths, operations and subscriptions are lost.

## What 0.3 should print

```
$ ng-codemap trace OrderComponent.form.total

form.total  declared L7

Changed by
  L15 setValue (emitEvent: false)
      in form.qty.valueChanges callback, subscribed in watchQty L14-16
      <- ngOnInit L10
  L19 disable
      in recalc L17-21
      <- (blur) on qty input, template L1
      <- form.address.city.valueChanges L11 (subscribed in ngOnInit)

Listened to by
  nothing

Also affected by whole-form operations
  L22 reset   in save <- (ngSubmit) L1
```

## What gets recorded

| Item | Covers |
|---|---|
| Control tree | Nested groups and arrays, with the line and initial validators of each control |
| Changes | `setValue`, `patchValue`, `reset`, `enable`, `disable`, `set/add/clear Validators`, `setErrors`, `markAs*`, `updateValueAndValidity`, `addControl`, `removeControl`, `setControl`, `push`, `insert`, `removeAt`, `clear` |
| Listeners | `valueChanges`, `statusChanges` and `events`, with their RxJS operators and callback lines |
| Control paths | `get('a.b')`, `get(['a','b'])`, `controls.a`, `controls['a']`, local aliases, getters that return a control |
| Triggers | Lifecycle hooks, constructor, template events, `@HostListener`, `subscribe` callbacks, `effect()`, setter inputs, timers |
| Conditions | The nearest enclosing `if` / `case`, shortened |
| User input | `formControlName` / `[formControl]` in the template |

Rules, following the existing "never guessed" principle:

- A dynamic path (`get(name)`) is kept and marked `?`; it shows under every control it could be.
- A method with no caller found says so.
- A change without `emitEvent: false` is linked to the listeners it fires, including parent groups.
  Loops are cut and reported.

## Design

- **Detector:** extend `src/angular/detectors/forms.ts`. It runs per file and stores a `forms` section on
  `FileEntry` (types in `src/core/types.ts`). Existing edges keep only the first line for each from/to pair,
  so form changes need their own records.
- **Callback context:** each record keeps the chain of enclosing callbacks, not only the method name. A
  `setValue` inside a `valueChanges` callback is triggered by that control, not by `ngOnInit`.
- **Trace engine:** new `src/trace.ts`, pure functions that walk callers back to a trigger. No Node
  dependencies, so the architecture page can reuse it.
- **CLI:** `ng-codemap trace <Component.form[.path]> [root]`, with `--json`. A bare control name lists matches.
- **Map:** write `files/<path>.forms.md` (one block per control) and link it from the file entry, so AI tools
  find it without running a command.

## Architecture page

Possible with the current viewer: its trace follows any flow link, so forms mostly need new data.

- **Graph (`src/graph/build-graph.ts`):** new node kinds `control` and `listener`, new flow links `changes`
  (method to control) and `listens` (control to callback). Setting up a subscription is a separate non-flow
  link, so `ngOnInit` is not shown as the cause of what happens inside a `valueChanges` callback.
- **Sidebar:** a **Forms** tab listing each form and its controls. Search finds controls by path.
- **Trace:** pick a control to see what leads to a change and what it fires, with the existing direction buttons.
- **Details panel:** each operation with its line and condition, plus "Open in VS Code".
- **Copy context for AI:** works on a control trace.
- Route map, component view and existing traces stay as they are.

## Angular 16 and 17

Expected to need little code, **not yet verified**:

- Widen `peerDependencies` to `>=16 <21`. Without this, `npm install -D ng-codemap` can fail in an Angular 16
  project.
- Change the tested range in `src/loader/angular-env.ts` (today it warns below 18).
- Standalone defaults are already right: anything below 19 is treated as module-based.
- Add `ng16-app` and `ng17-app` test fixtures using those compilers. 16 has no `@if` / `@for` blocks.
- If a fixture fails, add a narrow fallback in the template detector without altering the 18-20 path.
- Form `events` only exists from 18, so it will not appear in older projects.

## Order of work

1. Angular 16 and 17 fixtures, then the range changes. This is small and independent.
2. Form test fixture with the patterns above, plus a generated component of about 15k lines.
3. Control tree and path resolution.
4. Changes and listeners, with callback context.
5. Trigger chains in `trace.ts`.
6. `trace` command and `.forms.md` output.
7. Cascades and loop detection.
8. Forms in the architecture page.
9. README, version 0.3.0.

## Done when

- Every operation in the fixture is listed with the right control, line and trigger.
- `scripts/verify-ranges.mjs` passes on the new output.
- The 15k-line component builds without a noticeable slowdown (measure before and after).
- Tried on the real component that prompted this.
- Angular 16 to 20 fixtures all pass, and existing tests pass without edits to their expectations (except
  version-range ones).
- A control can be searched, traced and opened in the architecture page.

## Added later in 0.3

- **Forms across classes:** parameters of methods and helper functions receive a root `arg:<member>:<index>`;
  each call that hands a form over is recorded, and the model builder replays the callee's operations and
  listeners under the caller's controls (up to four calls deep). Child component inputs bound to a form path
  (also through `@for` / `*ngFor` over `.controls`) are replayed the same way, with the child's own triggers.
- **State:** a `state-trace` detector records writes, subscriptions, effects and reads for signals, subjects and
  assigned fields; `src/state-trace.ts` reuses the form tracer's cause analysis and adds writes and callers from
  other classes and their templates, parent input bindings, and cascades through computed signals and effects.
- **Reading by trigger:** `src/triggers.ts` inverts the traces: per trigger, the methods it goes through and every
  change, with hotspots; summary tables open the forms and state documents.

## Not in 0.3

- Suspicious patterns (enable/disable from different triggers, writes after async responses), dead code,
  impact of an edit, and split suggestions: planned for 0.4.
- Angular 15 and older.
- Signal Forms and Angular 21/22 support.

## Open questions

- Does the real component pass the form to services or child components, build controls dynamically from
  config, or extend a base class? Any of these changes the scope above.
