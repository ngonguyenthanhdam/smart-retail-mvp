// Folder holding the project PostgreSQL (pgsql/, data/, superuser.password).
// Setup keeps it outside the project when the project path has accented characters, because
// PostgreSQL on Windows cannot initialize there; .local/postgresql-home.txt then records the folder.
const fs = require('node:fs');
const path = require('node:path');

module.exports = function postgresHome(root) {
  const pointer = path.join(root, '.local', 'postgresql-home.txt');
  if (fs.existsSync(pointer)) {
    const saved = fs.readFileSync(pointer, 'utf8').replace(/^﻿/, '').trim();
    if (saved) return saved;
  }
  return path.join(root, '.local', 'postgresql');
};
