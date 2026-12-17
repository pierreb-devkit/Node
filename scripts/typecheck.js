import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

// typescript/bin/tsc is not an exported path in TypeScript 7: start from package.json, which is
const tsc = path.join(path.dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin/tsc');
const projects = [
  'tsconfig.check.json',
  ...readdirSync('.')
    .filter((f) => /^tsconfig\.check\..+\.json$/.test(f))
    .sort(),
];

for (const project of projects) {
  const { status } = spawnSync(process.execPath, [tsc, '-p', project], { stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
}
