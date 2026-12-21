import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      out.push(...walkTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('round start path invariant (spec 2026-12-10 §1-5)', () => {
  it('only round-trigger calls enqueueRound in src/main', () => {
    const mainDir = join(__dirname, '..', '..');
    const files: string[] = [];
    for (const file of walkTsFiles(mainDir)) {
      const text = readFileSync(file, 'utf8');
      if (/\.enqueueRound\(/.test(text)) {
        files.push(relative(mainDir, file).replace(/\\/g, '/'));
      }
    }
    expect(files).toEqual(['channels/round-trigger.ts']);
  });
});
