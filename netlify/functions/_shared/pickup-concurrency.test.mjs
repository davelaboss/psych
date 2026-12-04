import { deriveOrderFulfillmentParts } from './order-fulfillments.mjs';
import { itemPaymentEligibility } from './item-payment-eligibility.mjs';
import { initializePickupControlForTests } from './test-support/pickup-control.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { changePickup } from './pickup.mjs';
import { setInventoryDatabaseClientForTests } from './inventory-database.mjs';
import { drainSellerNotifications } from './seller-notifications.mjs';
import { changePickupBlackout } from './pickup-calendar.mjs';
import { appendItemPaymentDecision } from './item-payment-decisions.mjs';
import { changeCoordinatedPickup } from './coordinated-pickup.mjs';
import { FULFILLMENT_LOCK } from './fulfillment-batches-core.mjs';

// Optional real PostgreSQL coverage for row blocking and independent workers.
// Run with PICKUP_TEST_DATABASE_URL pointing to an expendable local database
// whose name starts with pickup_test_. Never accept a hosted/operational DB.
const connectionString = process.env.PICKUP_TEST_DATABASE_URL;
let pool, control, schema;
const originalFetch = globalThis.fetch;
const envKeys = ['SELLER_NOTIFICATION_TO', 'SELLER_NOTIFICATION_FROM', 'RESEND_API_KEY'];
const originalEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
const day = '2026-12-07';
const hourly = `${day}|08:00-09:00`;
const legacy = `${day}|08:00-12:00`;

test.before(async () => {
  if (!connectionString) return;
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  assert.match(url.pathname, /^\/pickup_test_[a-z0-9_]+$/);
  control = new pg.Pool({ connectionString });
  schema = `pickup_test_${randomUUID().replaceAll('-', '')}`;
  await control.query(`CREATE SCHEMA ${schema}`);
  pool = new pg.Pool({ connectionString, max: 12, options: `-c search_path=${schema}` });
  for (const migration of ['20261001_operational_inventory', '20261005_pickup_notifications',
    '20261006_notification_recipients', '20261010_pickup_fulfillment_parts', '20261102_pickup_blackouts', '20261114_item_payment_pickup']) {
    await pool.query(await readFile(new URL(`../../database/migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  await initializePickupControlForTests(pool);
  setInventoryDatabaseClientForTests({ pool });
});

test.beforeEach(async () => {
  if (pool) await pool.query('ALTER TABLE item_payment_decisions DISABLE TRIGGER item_payment_decisions_no_truncate');
  if (pool) await pool.query('TRUNCATE cart_sessions,pickup_blackouts,pickup_windows CASCADE');
  process.env.SELLER_NOTIFICATION_TO = 'seller@example.com';
  process.env.SELLER_NOTIFICATION_FROM = 'test@example.com';
  process.env.RESEND_API_KEY = 'mock-key';
  globalThis.fetch = async () => { throw new Error('Unexpected external request'); };
});

// Keep every independent-worker scenario valid after the calendar's actual dates pass.
test.beforeEach(t => t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-05T12:00:00Z') }));

test('an in-progress handover prompts a booking retry and leaves appointments untouched', { skip: !connectionString }, async () => {
  const buyer = await fixture();
  const handover = await pool.connect();
  try {
    await handover.query('BEGIN');
    await handover.query('SELECT pg_advisory_xact_lock($1)', [FULFILLMENT_LOCK]);
    await assert.rejects(change(buyer, hourly), { status: 409, message: /entrega/ });
    assert.equal((await pool.query('SELECT * FROM pickup_appointments')).rowCount, 0);
    assert.equal((await notices()).length, 0);
  } finally {
    await handover.query('ROLLBACK');
    handover.release();
  }
  await change(buyer, hourly);
  assert.equal((await pool.query('SELECT * FROM pickup_appointments')).rowCount, 1);
});

test('blackout commits while a booking waits for its date lock; booking is rejected', { skip: !connectionString }, async () => {
  const buyer = await fixture();
  const body = { date: day, start: '08:30', end: '09:30', action: 'preview' };
  const preview = await changePickupBlackout(body);
  let releaseLock, acquired;
  const held = new Promise(resolve => { acquired = resolve; });
  const release = new Promise(resolve => { releaseLock = resolve; });
  const blocker = changePickupBlackout({ ...body, action: 'save', reviewToken: preview.reviewToken }, {
    transaction: async operation => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await operation(client); acquired(); await release;
        await client.query('COMMIT'); return result;
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
  });
  await held;
  let reachedDateLock;
  const waiting = new Promise(resolve => { reachedDateLock = resolve; });
  const booking = change(buyer, hourly, { transaction: async operation => {
    const client = await pool.connect();
    const wrapper = { query: (sql, params) => {
      if (sql.includes('INSERT INTO pickup_windows')) reachedDateLock();
      return client.query(sql, params);
    } };
    try { await client.query('BEGIN'); const result = await operation(wrapper); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  } });
  const rejected = assert.rejects(booking, /bloqueado/);
  await waiting; releaseLock(); await blocker; await rejected;
  assert.equal((await pool.query('SELECT * FROM pickup_appointments')).rows.length, 0);
  assert.equal((await notices()).length, 0);
});

test('booking commits while blackout confirmation waits; new buyer must be reviewed', { skip: !connectionString }, async () => {
  const buyer = await fixture();
  const body = { date: day, allDay: true, action: 'preview' };
  const preview = await changePickupBlackout(body);
  const gate = await pool.connect();
  await gate.query('BEGIN');
  await gate.query('INSERT INTO pickup_windows(slot_key) VALUES($1) ON CONFLICT DO NOTHING', [day]);
  await gate.query('SELECT slot_key FROM pickup_windows WHERE slot_key=$1 FOR UPDATE', [day]);
  // Hold the actual date row while committing a valid booking through that same client.
  await change(buyer, hourly, { transaction: operation => operation(gate) });
  let reachedDateLock;
  const waiting = new Promise(resolve => { reachedDateLock = resolve; });
  const confirming = changePickupBlackout({ ...body, action: 'save', reviewToken: preview.reviewToken }, {
    transaction: async operation => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await operation({ query: (sql, params) => {
          if (sql.includes('INSERT INTO pickup_windows') && params?.[0] === day) reachedDateLock();
          return client.query(sql, params);
        } });
        await client.query('COMMIT'); return result;
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
  });
  await waiting;
  await gate.query('COMMIT'); gate.release();
  const result = await confirming;
  assert.equal(result.saved, false); assert.equal(result.conflicts[0].orderId, buyer);
  assert.equal((await pool.query('SELECT * FROM pickup_blackouts')).rows.length, 0);
  assert.equal((await pool.query('SELECT status FROM pickup_appointments')).rows[0].status, 'SCHEDULED');
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  for (const key of envKeys) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  setInventoryDatabaseClientForTests(undefined);
  await pool?.end();
  if (schema) await control.query(`DROP SCHEMA ${schema} CASCADE`);
  await control?.end();
});

async function fixture(slotKey) {
  const id = `VM-SYNTHETIC-${randomUUID()}`;
  const session = randomUUID();
  const order = { id, buyer: { name: 'Synthetic', phone: '+595 000' }, status: 'PAYMENT_CONFIRMED',
    totals: { totalPYG: 100, dueNowPYG: 100, futureBalancePYG: 0 },
    items: [{ productId: 'synthetic', saleMode: 'IMMEDIATE', quantity: 1, unitPricePYG: 100, dueNowPYG: 100, futureBalancePYG: 0 }],
    payments: [{ id: 'paid', type: 'FULL', amountPYG: 100, amountSource: 'ADMIN_VERIFIED',
      verifiedBy: 'ADMIN', verificationStatus: 'CONFIRMED' }], paymentAdjustments: [] };
  await pool.query('INSERT INTO cart_sessions(session_id) VALUES($1)', [session]);
  await pool.query(`INSERT INTO checkout_attempts(session_id,checkout_id,order_id,order_snapshot,cart_generation,request_fingerprint)
    VALUES($1,$2,$3,$4,0,'synthetic')`,
    [session, randomUUID(), id, JSON.stringify(order)]);
  if (slotKey) {
    await pool.query('INSERT INTO pickup_windows(slot_key) VALUES($1) ON CONFLICT DO NOTHING', [slotKey]);
    await pool.query(`INSERT INTO pickup_appointments(order_id,timing_key,slot_key,status,changed_by)
      VALUES($1,'IMMEDIATE',$2,'SCHEDULED','ADMIN')`, [id, slotKey]);
  }
  return id;
}

const change = (id, slotKey, dependencies) => changePickup({ orderId: id, timingKey: 'IMMEDIATE',
  slotKey, actor: 'ADMIN' }, dependencies);
const notices = async () => (await pool.query('SELECT * FROM seller_notifications ORDER BY event_key')).rows;

test('eight simultaneous customer bookings share an hour and preserve existing overlapping appointments', { skip: !connectionString }, async () => {
  for (let i = 0; i < 3; i++) await fixture(legacy);
  const before = (await pool.query('SELECT * FROM pickup_appointments WHERE slot_key=$1 ORDER BY order_id', [legacy])).rows;
  const buyers = await Promise.all(Array.from({ length: 8 }, () => fixture()));
  const appointments = await Promise.all(buyers.map(orderId => changePickup({ orderId, timingKey: 'IMMEDIATE',
    slotKey: hourly, actor: 'CUSTOMER' })));
  assert.ok(appointments.every(a => a.status === 'SCHEDULED' && a.revision === 1 && a.slotKey === hourly));
  assert.deepEqual((await pool.query('SELECT * FROM pickup_appointments WHERE slot_key=$1 ORDER BY order_id', [legacy])).rows, before);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM pickup_appointments WHERE status='SCHEDULED'")).rows[0].n, 11);
  const pickupNotices = await notices();
  assert.deepEqual(pickupNotices.map(row => row.order_id).sort(), [...buyers].sort());
  assert.ok(pickupNotices.every(row => row.subject === `Retiro agendado · ${row.order_id}`));
});

test('concurrent legacy and hourly writers can book overlapping times', { skip: !connectionString }, async () => {
  for (let i = 0; i < 3; i++) await fixture(legacy);
  const [first, second] = await Promise.all([fixture(), fixture()]);
  // Exercise the transaction's compatibility boundary with a legacy writer:
  // different slot rows must still serialize against the same date row.
  const appointments = await Promise.all([
    change(first, legacy, { slotKeys: () => [legacy] }), change(second, hourly),
  ]);
  assert.deepEqual(appointments.map(a => a.slotKey), [legacy, hourly]);
  assert.equal((await notices()).length, 2);
});

test('simultaneous retries of one appointment produce one revision and exactly one notice', { skip: !connectionString }, async () => {
  const buyer = await fixture();
  const attempts = await Promise.all(Array.from({ length: 6 }, () => change(buyer, hourly)));
  assert.ok(attempts.every(a => a.revision === 1 && a.slotKey === hourly));
  assert.equal((await notices()).length, 1);
});

test('independent owner edits cannot move the same Item into two coordinated visits', { skip: !connectionString }, async () => {
  const orderId = await fixture(hourly);
  const request = { actor: 'ADMIN', orderId, selections: [{ orderId, itemIds: ['synthetic'] }],
    revisions: { [orderId]: { IMMEDIATE: 1 } } };
  const attempts = await Promise.allSettled(['2026-12-13|06:15-06:35', '2026-12-14|07:15-07:35'].map(slotKey =>
    changeCoordinatedPickup({ ...request, id: randomUUID(), slotKey })));
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(attempts.find(result => result.status === 'rejected').reason.status, 409);
  const { rows } = await pool.query('SELECT status,revision,slot_key FROM pickup_appointments WHERE order_id=$1 ORDER BY status', [orderId]);
  assert.deepEqual(rows.map(row => [row.status, row.revision]), [['CANCELLED', 2], ['SCHEDULED', 1]]);
  assert.match(rows[1].slot_key, /OWNER_EXCEPTION$/);
  assert.equal((await notices()).length, 1);
});

test('independent allocation requests cannot spend the same confirmed payment twice', { skip: !connectionString }, async () => {
  const id = await fixture();
  const stored = (await pool.query('SELECT order_snapshot FROM checkout_attempts WHERE order_id=$1',[id])).rows[0].order_snapshot;
  stored.items.push({ ...stored.items[0],productId:'synthetic-second' });
  stored.totals={totalPYG:200,dueNowPYG:200,futureBalancePYG:0};
  await pool.query('UPDATE checkout_attempts SET order_snapshot=$2 WHERE order_id=$1',[id,JSON.stringify(stored)]);
  const results = await Promise.allSettled(['synthetic','synthetic-second'].map(productId => appendItemPaymentDecision(id,{
    kind:'ALLOCATE',productId,paymentId:'paid',amountPYG:100,note:'Synthetic concurrent allocation' })));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
  assert.equal(Number((await pool.query('SELECT sum(amount_pyg) AS n FROM item_payment_decisions WHERE order_id=$1',[id])).rows[0].n),100);
});

test('opposite date moves commit without deadlocks and preserve both appointments', { skip: !connectionString }, async () => {
  const next = '2026-12-08|08:00-09:00';
  const [first, second] = await Promise.all([fixture(hourly), fixture(next)]);
  const results = await Promise.all([change(first, next), change(second, hourly)]);
  assert.deepEqual(results.map(a => a.slotKey), [next, hourly]);
  assert.ok(results.every(a => a.revision === 2));
  assert.equal((await notices()).length, 2);
});

test('independent notification workers claim the ordinary pickup notice once', { skip: !connectionString }, async () => {
  const buyer = await fixture();
  await change(buyer, hourly);
  const calls = [];
  globalThis.fetch = async (_url, options) => {
    calls.push({ ...JSON.parse(options.body), key: options.headers['Idempotency-Key'] });
    return new Response(JSON.stringify({ id: 'mock-id' }));
  };
  await Promise.all([drainSellerNotifications(4), drainSellerNotifications(4), drainSellerNotifications(4)]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].subject, 'Retiro agendado · ' + buyer);
  assert.ok(calls.every(c => c.to.length === 1 && c.to[0] === 'seller@example.com'));
  assert.ok((await notices()).every(row => row.status === 'SENT' && row.attempts === 1));
});


test('fully paid mixed order concurrently schedules both timing groups without allocations or financial changes', {skip:!connectionString},async()=>{
  const id=await fixture();const stored=(await pool.query('SELECT order_snapshot FROM checkout_attempts WHERE order_id=$1',[id])).rows[0].order_snapshot;
  stored.items.push({...stored.items[0],productId:'delayed-full',saleMode:'DELAYED',dueNowPYG:25,futureBalancePYG:75,pickupWindowStart:'2026-12-09',pickupWindowEnd:'2026-12-12'});
  stored.totals={totalPYG:200,dueNowPYG:125,futureBalancePYG:75};stored.payments[0].amountPYG=200;
  await pool.query('UPDATE checkout_attempts SET order_snapshot=$2 WHERE order_id=$1',[id,JSON.stringify(stored)]);
  const parts=deriveOrderFulfillmentParts(stored),requests=[];
  for(const part of parts)for(let i=0;i<3;i++){
    const slotKey=part.timingKey==='IMMEDIATE'?hourly:'2026-12-09|08:00-09:00';
    requests.push(changePickup({orderId:id,timingKey:part.timingKey,slotKey,actor:'CUSTOMER',itemIds:part.itemIds},{slotKeys:()=>[slotKey]}));
  }
  const results=await Promise.all(requests);assert.ok(results.every(a=>a.revision===1));
  assert.equal((await pool.query('SELECT * FROM pickup_appointments WHERE order_id=$1',[id])).rows.length,2);
  assert.equal((await pool.query('SELECT * FROM item_payment_decisions WHERE order_id=$1',[id])).rows.length,0);
  assert.deepEqual((await pool.query('SELECT order_snapshot FROM checkout_attempts WHERE order_id=$1',[id])).rows[0].order_snapshot,stored);
  assert.equal((await notices()).length,2);
});

test('full-order recognition does not weaken concurrent allocation overspend protection', {skip:!connectionString},async()=>{
  const id=await fixture();const stored=(await pool.query('SELECT order_snapshot FROM checkout_attempts WHERE order_id=$1',[id])).rows[0].order_snapshot;
  stored.items.push({...stored.items[0],productId:'full-second'});stored.totals={totalPYG:200,dueNowPYG:200,futureBalancePYG:0};stored.payments[0].amountPYG=200;
  await pool.query('UPDATE checkout_attempts SET order_snapshot=$2 WHERE order_id=$1',[id,JSON.stringify(stored)]);
  const attempts=await Promise.allSettled(stored.items.map(i=>appendItemPaymentDecision(id,{kind:'ALLOCATE',productId:i.productId,paymentId:'paid',amountPYG:150,note:'Synthetic concurrent allocation on fully paid order'})));
  assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);assert.equal(attempts.find(r=>r.status==='rejected').reason.status,409);
  const events=(await pool.query('SELECT * FROM item_payment_decisions WHERE order_id=$1',[id])).rows;assert.equal(events.length,1);assert.equal(Number(events[0].amount_pyg),150);
  assert.ok(itemPaymentEligibility(stored,events).every(e=>e.fundingSource==='FULL_ORDER'&&e.schedulingEligible&&e.handoverEligible));
});
