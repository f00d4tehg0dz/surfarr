// Checks on the dashboard's source itself: things that only show up as a
// failed production build, long after the change that caused them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
function files(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files(full, out);
    else if (/\.(js|jsx|ts|tsx|html)$/.test(entry.name)) out.push(full);
  }
  return out;
}
const sources = [...files(path.join(root, 'src')), path.join(root, 'index.html')].filter((f) => fs.existsSync(f));

// Tailwind reads every source file as text, looking for class names. Anything
// shaped like [property:value] is taken for a CSS rule, wherever it stands:
// in a regex, a string or a comment. A character set such as [-:|] became the
// rule "-: |;", which the CSS minifier refused, and the Docker build failed.
test('nothing in the source reads as a broken Tailwind class', () => {
  const bad = [];
  for (const file of sources) {
    const text = fs.readFileSync(file, 'utf8');
    text.split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/\[([^\][\s]*):([^\][\s]*)\]/g)) {
        const [whole, property, value] = m;
        const looksLikeCss = /^(--)?[a-z][a-z0-9-]*$/.test(property) && value.length > 0 && !/[|;{}]/.test(value);
        if (!looksLikeCss) bad.push(`${path.relative(root, file)}:${i + 1}  ${whole}`);
      }
    });
  }
  assert.deepEqual(bad, [], 'spell a character set out as (?:a|b|c), or keep the colon out of the brackets');
});

test('relative imports of plain modules carry their extension, so they can be tested without the bundler', () => {
  const plain = sources.filter((f) => f.endsWith('.js'));
  const bare = [];
  for (const file of plain) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/from\s+'(\.{1,2}\/[^']+)'/g)) {
      const target = path.resolve(path.dirname(file), m[1]);
      // Only what is itself a plain module next door; a .jsx or a folder import is the bundler's business
      if (!path.extname(m[1]) && fs.existsSync(`${target}.js`) && /components\/shared|components\/settings/.test(file)) bare.push(`${path.relative(root, file)}: ${m[1]}`);
    }
  }
  assert.deepEqual(bare, []);
});

test('the build and test commands are there', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.scripts.build, 'vite build');
  assert.match(pkg.scripts.test, /node --test/);
});
