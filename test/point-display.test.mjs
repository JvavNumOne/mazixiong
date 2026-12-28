import test from 'node:test';
import assert from 'node:assert/strict';
import { formatPoints, pointChangeLabel } from '../public/recharge.js';

test('wallet amounts always display two decimal places and round the original decimal string', () => {
  assert.equal(formatPoints('0'), '0.00');
  assert.equal(formatPoints(100), '100.00');
  assert.equal(formatPoints('10.4'), '10.40');
  assert.equal(formatPoints('1.005'), '1.01');
  assert.equal(formatPoints('199.9972'), '200.00');
  assert.equal(formatPoints('-0.0000002'), '0.00');
  assert.equal(formatPoints('922337203685.4749999'), '922337203685.47');
});

test('ledger labels distinguish small charges, unreported usage and credits without changing their exact values', () => {
  const charge = Object.freeze({ state: 'settled', points: '-0.0028' });
  assert.equal(pointChangeLabel(charge), '扣费 <0.01 积分');
  assert.equal(charge.points, '-0.0028');
  assert.equal(pointChangeLabel({ state: 'unreported', points: '0' }), '未扣积分');
  assert.equal(pointChangeLabel({ points: '0' }), '0.00 积分');
  assert.equal(pointChangeLabel({ points: '-0.005' }), '-0.01 积分');
  assert.equal(pointChangeLabel({ points: '-0.832' }), '-0.83 积分');
  assert.equal(pointChangeLabel({ points: '100' }), '+100.00 积分');
});
