import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changePickup, pickupEligible, pickupSlotKeys } from './pickup.mjs';

function order(payments, overrides = {}) {
  return {
    id: 'VM-PICKUP',
    status: 'PAID_IN_FULL',
    totals: { totalPYG: 2_000_000, dueNowPYG: 500_000, futureBalancePYG: 1_500_000 },
    items: [{ productId: 'test', saleMode: 'DELAYED', dueNowPYG: 500_000, futureBalancePYG: 1_500_000 }],
    payments,
    paymentAdjustments: [],
    ...overrides,
  };
}

function confirmed(id, amountPYG, overrides = {}) {
  return {
    id,
    type: 'DEPOSIT',
    amountPYG,
    amountSource: 'ADMIN_VERIFIED',
    verifiedBy: 'ADMIN',
    verificationStatus: 'CONFIRMED',
    confirmedAt: Date.now(),
    ...overrides,
  };
}

const paidImmediate = () => order([confirmed('full', 2_000_000, { type: 'FULL' })], {
  status: 'PAYMENT_CONFIRMED', items: [{ productId: 'test', saleMode: 'IMMEDIATE', dueNowPYG: 2_000_000, futureBalancePYG: 0 }],
});
const hourly = (from, to) => Array.from({ length: to - from }, (_, i) =>
  `${String(from + i).padStart(2, '0')}:00-${String(from + i + 1).padStart(2, '0')}:00`);

for (const [weekday, day, expected] of [
  ['Monday', '2026-12-07', hourly(8, 20)],
  ['Tuesday', '2026-12-08', hourly(8, 20)],
  ['Wednesday', '2026-12-09', hourly(8, 20)],
  ['Thursday', '2026-12-10', hourly(8, 20)],
  ['Friday', '2026-12-11', hourly(8, 20)],
  ['Saturday', '2026-12-12', hourly(8, 20)],
  ['Sunday', '2026-12-06', hourly(8, 20)],
]) test(`${weekday} offers exactly the authorized contiguous hourly ranges`, () => {
  const keys = pickupSlotKeys(paidImmediate(), 'IMMEDIATE', '2026-10-01', '00:00');
  assert.deepEqual(keys.filter(key => key.startsWith(`${day}|`)), expected.map(time => `${day}|${time}`));
});

test('December 8 keeps 08–20 and immediate pickup continues through December 12', () => {
  const keys = pickupSlotKeys(paidImmediate(), 'IMMEDIATE', '2026-12-08', '00:00');
  assert.deepEqual(keys.filter(key => key.startsWith('2026-12-08|')), hourly(8, 20).map(time => `2026-12-08|${time}`));
  assert.deepEqual([...new Set(keys.map(key => key.split('|')[0]))],
    ['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12']);
  assert.deepEqual(pickupSlotKeys(paidImmediate(), 'IMMEDIATE', '2026-12-13', '00:00'), []);
});

test('the December 6–12 policy applies to eligible delayed items with or without historical dates', () => {
  const delayed = order([confirmed('full', 2_000_000, { type: 'FULL' })]);
  const key = 'DELAYED:UNSET:UNSET';
  const keys = pickupSlotKeys(delayed, key, '2026-10-01', '00:00');
  assert.deepEqual([...new Set(keys.map(slot => slot.split('|')[0]))],
    ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12']);
  assert.deepEqual(keys.filter(slot => slot.startsWith('2026-12-12|')),
    hourly(8, 20).map(time => `2026-12-12|${time}`));
  const narrow = { ...delayed, items: [{ productId: 'test', saleMode: 'DELAYED', dueNowPYG: 500_000, futureBalancePYG: 1_500_000,
    pickupWindowStart: '2026-12-10', pickupWindowEnd: '2026-12-11' }] };
  assert.deepEqual([...new Set(pickupSlotKeys(narrow, 'DELAYED:2026-12-10:2026-12-11',
    '2026-10-01', '00:00').map(slot => slot.split('|')[0]))], ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12']);
  assert.ok(pickupSlotKeys(order([confirmed('deposit', 500_000)]), key, '2026-10-01').length > 0);
});

test('current-day slots exclude started hours, exact boundaries and previous dates', () => {
  const keys = pickupSlotKeys(paidImmediate(), 'IMMEDIATE', '2026-12-07', '11:30');
  assert.ok(keys.every(key => key.split('|')[0] >= '2026-12-07'));
  assert.deepEqual(keys.filter(key => key.startsWith('2026-12-07|')),
    hourly(12, 20).map(time => `2026-12-07|${time}`));
  assert.equal(pickupSlotKeys(paidImmediate(), 'IMMEDIATE', '2026-12-07', '12:00')[0],
    '2026-12-07|13:00-14:00');
  assert.equal(pickupSlotKeys(paidImmediate(), 'IMMEDIATE', '2026-12-07', '20:00')[0],
    '2026-12-08|08:00-09:00');
});

test('historical dates cannot change the December 6–12 normal policy', () => {
  const delayed = order([confirmed('deposit',500_000)], { status: 'DEPOSIT_CONFIRMED', items: [{ productId: 'test', saleMode: 'DELAYED', dueNowPYG: 500_000, futureBalancePYG: 1_500_000,
    pickupWindowStart: '2026-12-01', pickupWindowEnd: '2026-12-20' }] });
  const keys = pickupSlotKeys(delayed, 'DELAYED:2026-12-01:2026-12-20', '2026-12-05', '00:00');
  assert.deepEqual([...new Set(keys.map(slot => slot.split('|')[0]))],
    ['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12']);
});

test('local day and time use Paraguay even across UTC midnight', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-08T00:30:00Z') });
  const keys = pickupSlotKeys(paidImmediate(), 'IMMEDIATE');
  assert.equal(keys[0], '2026-12-08|08:00-09:00');
  t.mock.timers.setTime(Date.parse('2026-12-08T14:30:00Z'));
  assert.equal(pickupSlotKeys(paidImmediate(), 'IMMEDIATE')[0], '2026-12-08|12:00-13:00');
});
