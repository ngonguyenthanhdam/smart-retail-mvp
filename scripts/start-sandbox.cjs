const path = require('node:path');
const { sandboxEnvironment } = require('./sandbox-environment.cjs');

process.chdir(path.resolve(__dirname, '../backend'));
Object.assign(process.env, sandboxEnvironment());
require('../backend/dist/src/main.js');
