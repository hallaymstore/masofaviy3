import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeRolePreview, mayPreviewRole, readRolePreview } from '../auth/role-preview.js';

const allowed = new Set(['talaba', 'dekan', 'admin']);
const example = encodeRolePreview('talaba', 'session-a', 'csrf-a');

test('role preview applies only to its creating session and secret', () => {
  assert.equal(readRolePreview(example, 'session-a', 'csrf-a', allowed), 'talaba');
  assert.equal(readRolePreview(example, 'session-b', 'csrf-a', allowed), null);
  assert.equal(readRolePreview(example, 'session-a', 'csrf-b', allowed), null);
});

test('legacy, malformed and unsupported previews are ignored', () => {
  assert.equal(readRolePreview('talaba', 'session-a', 'csrf-a', allowed), null);
  assert.equal(readRolePreview(example + '.trailing', 'session-a', 'csrf-a', allowed), null);
  assert.equal(readRolePreview(encodeRolePreview('invalid', 'session-a', 'csrf-a'), 'session-a', 'csrf-a', allowed), null);
});

test('role preview requires real administration rights', () => {
  assert.equal(mayPreviewRole('admin', true), true);
  assert.equal(mayPreviewRole('superadmin', true), true);
  assert.equal(mayPreviewRole('admin', false), false);
  assert.equal(mayPreviewRole('talaba', true), false);
});
