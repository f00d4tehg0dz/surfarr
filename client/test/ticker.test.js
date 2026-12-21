// The ticker's pace: the same speed whatever is in it
import test from 'node:test';
import assert from 'node:assert/strict';
import { tickerSeconds, TICKER_PX_PER_SECOND } from '../src/components/layout/tickerPace.js';

test('a longer ticker takes longer, at the same speed', () => {
  assert.equal(tickerSeconds(3000), Math.round(3000 / TICKER_PX_PER_SECOND));
  assert.equal(tickerSeconds(6000), 2 * tickerSeconds(3000));
  assert.ok(TICKER_PX_PER_SECOND <= 40, 'slow enough to read');
  assert.equal(tickerSeconds(100), 20, 'a short one still takes a while');
  assert.equal(tickerSeconds(0), 120);
  assert.equal(tickerSeconds(NaN), 120);
});
