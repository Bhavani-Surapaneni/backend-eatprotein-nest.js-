/**
 * Compares two JSON files produced by the PHP and TypeScript parity
 * harnesses. Numbers are compared by value (PHP prints 25.0, Node 25), and
 * key order is ignored. Prints the first differences and exits 1 on any.
 *   node test/parity/compare.js php.json ts.json
 */
const { readFileSync } = require('node:fs');

const [a, b] = process.argv.slice(2).map((p) => JSON.parse(readFileSync(p, 'utf8')));
const diffs = [];

function walk(x, y, path) {
  if (diffs.length > 25) return;
  if (typeof x === 'number' && typeof y === 'number') {
    if (Math.abs(x - y) > 1e-9 * Math.max(1, Math.abs(x))) diffs.push(`${path}: php=${x} ts=${y}`);
    return;
  }
  // PHP encodes an empty associative array as [], JS as {}.
  const isEmpty = (v) => (Array.isArray(v) && v.length === 0) || (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
  if (isEmpty(x) && isEmpty(y)) return;
  if (typeof x !== typeof y || Array.isArray(x) !== Array.isArray(y) || (x === null) !== (y === null)) {
    diffs.push(`${path}: php=${JSON.stringify(x)} ts=${JSON.stringify(y)}`);
    return;
  }
  if (Array.isArray(x)) {
    if (x.length !== y.length) diffs.push(`${path}: length php=${x.length} ts=${y.length}`);
    for (let i = 0; i < Math.min(x.length, y.length); i++) walk(x[i], y[i], `${path}[${i}]`);
    return;
  }
  if (x && typeof x === 'object') {
    const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
    for (const k of keys) {
      if (!(k in x) || !(k in y)) diffs.push(`${path}.${k}: ${!(k in x) ? 'missing in php' : 'missing in ts'}`);
      else walk(x[k], y[k], `${path}.${k}`);
    }
    return;
  }
  if (x !== y) diffs.push(`${path}: php=${JSON.stringify(x)} ts=${JSON.stringify(y)}`);
}

walk(a, b, '$');
if (diffs.length) {
  console.log(`${diffs.length}${diffs.length > 25 ? '+' : ''} difference(s):\n${diffs.join('\n')}`);
  process.exit(1);
}
console.log('identical');
