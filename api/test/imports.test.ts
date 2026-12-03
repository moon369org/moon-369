import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The live server runs plain ESM, which needs the .js ending on every local import. Without it the API doesn't load.
describe('local imports', () => {
  it('all end in .js', () => {
    const bad: string[] = [];
    for (const dir of ['src', 'api']) {
      for (const f of readdirSync(join(__dirname, '..', dir)).filter((n) => n.endsWith('.ts'))) {
        const text = readFileSync(join(__dirname, '..', dir, f), 'utf8');
        for (const m of text.matchAll(/from '(\.{1,2}\/[^']+)'/g)) if (!m[1].endsWith('.js')) bad.push(`${dir}/${f}: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
