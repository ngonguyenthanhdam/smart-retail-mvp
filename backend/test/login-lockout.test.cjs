const assert = require('node:assert/strict');
const { test } = require('node:test');
const { LoginLockout, LOCK_MS } = require('../dist/src/auth/login-lockout.js');

// BUG-SEC-01: 5 wrong passwords lock that identifier for 5 minutes; others are unaffected.
test('Lockout counts per identifier and expires after 5 minutes', () => {
  let now = 1_000_000;
  const lockout = new LoginLockout(() => now);
  assert.deepEqual([1, 2, 3, 4, 5].map(() => lockout.fail('Alice')), [4, 3, 2, 1, 0]);
  assert.equal(lockout.lockedFor('alice '), 300);
  assert.equal(lockout.lockedFor('bob'), 0);
  now += LOCK_MS - 1_000;
  assert.equal(lockout.lockedFor('ALICE'), 1);
  now += 1_000;
  assert.equal(lockout.lockedFor('alice'), 0);
  // After the lock, a new count starts.
  assert.equal(lockout.fail('alice'), 4);
});

test('Success clears the count; old failures do not add up', () => {
  let now = 0;
  const lockout = new LoginLockout(() => now);
  lockout.fail('a'); lockout.fail('a'); lockout.fail('a');
  lockout.succeed('a');
  assert.equal(lockout.fail('a'), 4);
  now += LOCK_MS + 1;
  assert.equal(lockout.fail('a'), 4);
});
