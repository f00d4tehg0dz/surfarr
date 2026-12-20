'use strict';

const path = require('path');

// The full path of `name` inside the folder `dir`, or null when it would land
// anywhere else. Every file the dashboard writes or removes goes through this,
// whatever checks the name has already passed.
function inside(dir, name) {
  const root = path.resolve(dir);
  const target = path.resolve(root, String(name));
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return target;
}

module.exports = { inside };
