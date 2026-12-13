import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = 'tests/browser';
const files = readdirSync(dir).filter(file => file.endsWith('.test.mjs')).map(file => join(dir, file));
if (!files.length) throw new Error('No browser test files found');
const tests = run({ files, concurrency: 2 });
tests.on('test:fail', () => { process.exitCode = 1; });
tests.on('test:pass', event => {
  if (event.skip || event.todo) {
    process.stderr.write('Browser test skipped: ' + event.name + '\n');
    process.exitCode = 1;
  }
});
tests.compose(spec).pipe(process.stdout);
