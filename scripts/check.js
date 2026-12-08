import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = new URL('../src/', import.meta.url);
const files = [new URL('main.js', source)];
for (const directory of ['engine/', 'ui/']) {
  const location = new URL(directory, source);
  for (const entry of readdirSync(location, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.js')) files.push(new URL(entry.name, location));
  }
}

for (const file of files) {
  execFileSync(process.execPath, ['--check', fileURLToPath(file)], { stdio: 'inherit' });
}
console.log(`Checked ${files.length} JavaScript modules.`);
await import('./check-crc.js');
await import('./check-apng.js');
await import('./check-timeline.js');
