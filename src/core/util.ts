import { createHash } from 'node:crypto';
import path from 'node:path';

export function hashText(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 8);
}

/** Relative path with forward slashes. */
export function rel(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join('/');
}

/** Rough token estimate (about 4 characters per token). Used only for before/after stats. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
