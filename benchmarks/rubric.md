# Benchmark rubric (written BEFORE seeing any answer)

Score = items found / items. An item counts when the answer names it correctly (file + roughly right place; line ranges within +-3 lines when the question asks for them). Wrong claims are noted separately as errors.

## Q1 Delete flow (8 items)
1. task-card.component.html (click) on the Delete button (L16)
2. TaskCardComponent.remove (task-card.component.ts L41-43), which emits `removed`
3. TaskBoardComponent.remove (task-board.component.ts L58-61) receives (removed)
4. It dispatches the removeTask action
5. The reducer removes the task from state (tasks.reducer.ts)
6. The effect persistRemove$ (tasks.effects.ts L43-46) listens for removeTask
7. TasksApi.remove (tasks.api.ts L19-21)
8. Result is an HTTP DELETE /tasks/:id

## Q2 Rename Task.dueDate (8 items = 8 files)
models.ts; task-utils.ts; task-card.component.ts; task-card.component.html; task-form.component.ts; task-form.component.html; reports.component.ts; reports.component.html

## Q3 Who can open /reports (5 items)
1. Route config in app.routes.ts (L19-24) with canActivate [authGuard, RoleGuard]
2. Route data role 'admin'
3. authGuard requires a logged-in user (auth.guard.ts)
4. RoleGuard.canActivate (role.guard.ts L11-17) compares route data role with the user's role and redirects to /projects otherwise
5. The Reports nav link is shown only when auth.isAdmin() (app.component.html L3-5); this is UI only, not enforcement

## Q4 Page reset in reports when filters change (4 items)
1. An effect in the ReportsComponent constructor (reports.component.ts ~L26-32)
2. It depends on the `filtered` computed
3. It resets the page to 1 via page.set(1) inside untracked()
4. `filtered` itself depends on query / statusFilter / priorityFilter / dateFrom / dateTo (and tasks)

## Q5 HTTP endpoints (8 items, endpoint + the method that calls it)
POST /login (AuthService.login); POST /logout (AuthService.logout); GET /projects (ProjectsService.list); POST /projects (ProjectsService.create); GET /tasks (TasksApi.list); POST /tasks (TasksApi.create); PATCH /tasks/:id (TasksApi.patch); DELETE /tasks/:id (TasksApi.remove)
Bonus (not scored): base prefix from API_URL token ('/api', overridden to '/api/v1' in app.config.ts)

## Q6 What counts as overdue (4 items)
1. isOverdue in task-utils.ts (L31-32)
2. True only when the task has a dueDate
3. and its status is not Done, and the due date is before now (Date.parse(dueDate) < now)
4. TaskCardComponent.overdue computed uses it (task-card.component.ts L31) and drives [class.overdue] in the card template
(Q6 needs function-body detail: expected to be hard for map-only.)
