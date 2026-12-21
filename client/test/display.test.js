// The CRT switch is remembered per browser, and a blocked storage is no crash
import test from 'node:test';
import assert from 'node:assert/strict';
import { readCrt } from '../src/store/crtSetting.js';

test('the CRT look is on unless it was switched off', () => {
  assert.equal(readCrt({ getItem: () => null }), true);
  assert.equal(readCrt({ getItem: () => 'on' }), true);
  assert.equal(readCrt({ getItem: () => 'off' }), false);
  assert.equal(readCrt({ getItem: () => { throw new Error('blocked'); } }), true);
  assert.equal(readCrt(null), true);
});
