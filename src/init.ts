import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type Target = 'claude' | 'copilot' | 'cursor' | 'agents';

export const ALL_TARGETS: Target[] = ['claude', 'copilot', 'cursor', 'agents'];
export const DEFAULT_TARGETS: Target[] = ['claude', 'copilot', 'cursor'];

/** Instruction file each AI tool reads, relative to the project root. */
export const TARGET_FILES: Record<Target, string> = {
  claude: 'CLAUDE.md',
  copilot: '.github/copilot-instructions.md',
  cursor: '.cursor/rules/ng-codemap.mdc',
  agents: 'AGENTS.md',
};

const START = '<!-- ng-codemap:start -->';
const END = '<!-- ng-codemap:end -->';
const BLOCK = new RegExp(`${START}[\\s\\S]*?${END}`);

const CURSOR_FRONTMATTER = [
  '---',
  'description: Use the generated Angular code map (.codemap) before opening source files',
  'alwaysApply: true',
  '---',
].join('\n');

/** The instruction block. `out` is the map folder relative to the project root. */
export function snippet(out = '.codemap'): string {
  const dir = out.split(path.sep).join('/').replace(/\/$/, '');
  return [
    START,
    '## Code map (ng-codemap)',
    '',
    `This project has a generated code map in \`${dir}/\`. Use it to find code instead of searching or reading whole files.`,
    '',
    `- Start with \`${dir}/INDEX.md\` (routes plus one line per file), then open \`${dir}/files/<source path>.md\` for the file you need.`,
    '  Entries list classes, methods, template blocks and their calls, state reads/writes and HTTP endpoints with exact line ranges (`L12-18`).',
    `  Very large classes are split into \`<path>.r<N>.md\` region files; read the one you need.`,
    `- Before renaming or removing a model field (interface property or enum member), check \`${dir}/FIELDS.md\` for every place it is used.`,
    '- Read only the cited line ranges of the source. Short function bodies appear after `=` in the map; longer logic is not in it, so read those lines.',
    '- Entries carry a hash (`h:`). If a source file changed since the map was built, trust the source and rebuild (`npx ng-codemap build`, or keep it fresh with `npx ng-codemap watch`).',
    `- \`${dir}/\` is generated: never edit it.`,
    END,
  ].join('\n');
}

export type ActionKind = 'created' | 'updated' | 'unchanged' | 'removed' | 'absent';

export interface InitAction {
  target: Target;
  file: string;
  action: ActionKind;
}

export interface InitOptions {
  targets?: Target[];
  /** Map folder relative to the project root (default .codemap). */
  out?: string;
  /** Report what would happen without writing anything. */
  dryRun?: boolean;
  /** Take the block out again (and delete files that held nothing else). */
  remove?: boolean;
}

const eolOf = (text: string) => (text.includes('\r\n') ? '\r\n' : '\n');
const withEol = (text: string, eol: string) => text.replace(/\r?\n/g, eol);

function isEmptyShell(text: string): boolean {
  return text.replace(/^---[\s\S]*?---/, '').trim() === '';
}

/**
 * Adds (or updates, or removes) the instruction block in the files AI tools read.
 * Existing content is kept: the block lives between markers, so running it again only replaces
 * the block, and line endings of existing files are preserved.
 */
export function initInstructions(root: string, opts: InitOptions = {}): InitAction[] {
  const targets = opts.targets ?? DEFAULT_TARGETS;
  const block = snippet(opts.out);
  const actions: InitAction[] = [];

  for (const target of targets) {
    const file = TARGET_FILES[target];
    const abs = path.join(root, file);
    const exists = existsSync(abs);
    const current = exists ? readFileSync(abs, 'utf8') : '';

    if (opts.remove) {
      if (!exists || !BLOCK.test(current)) {
        actions.push({ target, file, action: 'absent' });
        continue;
      }
      const stripped = current.replace(BLOCK, '').replace(/(\r?\n){3,}/g, (m) => m.slice(0, 2 * eolOf(m).length));
      if (!opts.dryRun) {
        if (isEmptyShell(stripped)) unlinkSync(abs);
        else writeFileSync(abs, stripped.trimEnd() + eolOf(current));
      }
      actions.push({ target, file, action: 'removed' });
      continue;
    }

    const eol = exists ? eolOf(current) : '\n';
    const eolBlock = withEol(block, eol);
    let next: string;
    if (!exists) {
      next = (target === 'cursor' ? withEol(CURSOR_FRONTMATTER, eol) + eol + eol : '') + eolBlock + eol;
    } else if (BLOCK.test(current)) {
      next = current.replace(BLOCK, () => eolBlock);
    } else {
      next = current.trimEnd() + eol + eol + eolBlock + eol;
    }

    const action: ActionKind = !exists ? 'created' : next === current ? 'unchanged' : 'updated';
    if (action !== 'unchanged' && !opts.dryRun) {
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, next);
    }
    actions.push({ target, file, action });
  }
  return actions;
}
