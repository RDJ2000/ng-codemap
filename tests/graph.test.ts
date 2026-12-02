import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildMap } from '../src/build.js';
import { buildGraph, reach, type Graph } from '../src/graph/build-graph.js';

const root = path.resolve(__dirname, '../examples/taskboard');
const tasks = 'src/app/features/tasks';

describe('graph builder (taskboard)', () => {
  let graph: Graph;
  beforeAll(async () => {
    graph = buildGraph((await buildMap({ root })).entries);
  });

  const node = (label: string) => {
    const found = graph.nodes.filter((n) => n.label === label);
    if (found.length !== 1) throw new Error(`expected one node "${label}", found ${found.length}`);
    return found[0]!;
  };
  const linked = (fromId: string, toId: string, kind: string) =>
    graph.links.some((l) => l.from === fromId && l.to === toId && l.kind === kind);
  const has = (from: string, to: string, kind: string) => linked(node(from).id, node(to).id, kind);
  const eventAt = (file: string, line: number) =>
    graph.nodes.find((n) => n.kind === 'event' && n.file === file && n.line === line)!;

  it('has only links between existing, unique nodes', () => {
    const ids = new Set(graph.nodes.map((n) => n.id));
    expect(ids.size).toBe(graph.nodes.length);
    expect(graph.links.filter((l) => !ids.has(l.from) || !ids.has(l.to))).toEqual([]);
  });

  it('traces the delete click to the HTTP request, one link at a time', () => {
    const click = eventAt(`${tasks}/task-card.component.html`, 16);
    expect(linked(click.id, node('TaskCardComponent.remove').id, 'handles')).toBe(true);
    expect(has('TaskCardComponent.remove', 'TaskBoardComponent.remove', 'emits')).toBe(true);
    expect(has('TaskBoardComponent.remove', 'removeTask', 'dispatches')).toBe(true);
    expect(has('removeTask', 'TasksEffects.persistRemove$', 'triggers')).toBe(true);
    expect(has('removeTask', 'tasksReducer', 'reduces')).toBe(true);
    expect(has('TasksEffects.persistRemove$', 'TasksApi.remove', 'calls')).toBe(true);
    expect(has('TasksApi.remove', 'DELETE /tasks/:id', 'requests')).toBe(true);
    expect(reach(graph, click.id, 'down')).toContain(node('DELETE /tasks/:id').id);
  });

  it('traces backwards from an endpoint to the user actions that cause it', () => {
    const up = reach(graph, node('DELETE /tasks/:id').id, 'up');
    expect(up).toContain(eventAt(`${tasks}/task-card.component.html`, 16).id);
    expect(up).toContain(node('TaskBoardComponent.removeSelected').id);
  });

  it('wires child outputs to parent handlers, including two-way model changes', () => {
    expect(has('TaskCardComponent.advance', 'TaskBoardComponent.move', 'emits')).toBe(true);
    expect(has('TaskCardComponent.toggle', 'TaskBoardComponent.setSelected', 'emits')).toBe(true);
    expect(has('TaskFormComponent.submit', 'TaskBoardComponent.add', 'emits')).toBe(true);
    expect(has('TaskBoardComponent.add', 'addTask', 'dispatches')).toBe(true);
    expect(has('addTask', 'TasksEffects.add$', 'triggers')).toBe(true);
    expect(has('TasksEffects.add$', 'addTaskSuccess', 'dispatches')).toBe(true);
  });

  it('connects routes to pages, guards and child components', () => {
    const reports = graph.nodes.find((n) => n.kind === 'route' && n.label === '/reports')!;
    const targets = graph.links.filter((l) => l.from === reports.id).map((l) => `${l.kind} ${graph.nodes.find((n) => n.id === l.to)!.label}`);
    expect(targets.sort()).toEqual(['guards RoleGuard', 'guards authGuard', 'renders ReportsComponent']);
    expect(has('ProjectDetailComponent', 'TaskBoardComponent', 'renders')).toBe(true);
    expect(has('TaskBoardComponent', 'TaskCardComponent', 'renders')).toBe(true);
    const nested = graph.nodes.find((n) => n.kind === 'route' && n.label === '/projects/:id')!;
    expect(graph.links.some((l) => l.kind === 'nests' && l.to === nested.id)).toBe(true);
  });

  it('does not draw a dispatched action creator as a call too', () => {
    expect(has('TaskBoardComponent.remove', 'removeTask', 'calls')).toBe(false);
  });

  it('follows signal derivations', () => {
    expect(has('TaskBoardComponent.filter', 'TaskBoardComponent.columns', 'feeds')).toBe(true);
  });
});
