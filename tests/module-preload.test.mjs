// index.html lists every module the page needs at start, so the browser
// fetches them together. A module missing from the list still works but costs
// one more round trip; one listed for nothing is a wasted download.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// Every file `entry` imports, itself included. import() is left out: those load late.
function importedBy(entry, found = new Set()) {
  if (found.has(entry)) return found;
  found.add(entry);
  if (!entry.endsWith('.js')) return found;
  for (const [, path] of read(entry).matchAll(/^(?:import|export)\b[^;'"]*?(?:from\s*)?['"](\.[^'"]+)['"]/gm)) {
    importedBy(posix.join(posix.dirname(entry), path), found);
  }
  return found;
}

test('index.html fetches exactly the files interface.js needs at start', () => {
  const head = read('index.html').split('</head>')[0];
  const listed = [
    ...head.matchAll(/<script type="module" src="([^"]+)">/g),
    ...head.matchAll(/<link rel="modulepreload"(?: as="json")? href="([^"]+)">/g)
  ].map(m => m[1]);
  const needed = importedBy('interface.js');
  assert.ok(needed.has('sorter/BaseSorter.js') && needed.has('artist_data.json'), 'the import reader found too little');
  assert.deepEqual(listed.sort(), [...needed].sort());
  assert.ok(head.includes('<link rel="modulepreload" as="json" href="artist_data.json">'));
});
