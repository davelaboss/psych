import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { chromium } from 'playwright';
import ownerEndpoint from '../admin-pickup.mjs';
import customerEndpoint from '../customer-pickup.mjs';
import { hashAccessToken, PICKUP_RULES } from './commerce.mjs';
import { changeCoordinatedPickup, customerCoordinatedPickup, ownerPickupEditor } from './coordinated-pickup.mjs';
import { setInventoryDatabaseClientForTests } from './inventory-database.mjs';
import { changePickup, normalPickupSlotKeys, pickupAvailability, pickupFulfillments } from './pickup.mjs';
import { readPickupCalendar } from './pickup-calendar.mjs';
import { readRetiros } from './retiros-reading.mjs';
import { initializePickupControlForTests } from './test-support/pickup-control.mjs';

let db;
const credential = 'synthetic-owner-pickup';
const privateAccess = 'synthetic-private-order-link';
const slot = '2026-12-09|10:00-11:00';
const item = (id, date) => ({ productId: id, itemNumber: id, title: 'Item de prueba', quantity: 1,
  saleMode: date ? 'DELAYED' : 'IMMEDIATE', unitPricePYG: 100, dueNowPYG: date ? 25 : 100,
  futureBalancePYG: date ? 75 : 0, pickupWindowStart: date ?? null, pickupWindowEnd: date ? '2026-12-12' : null });
const scheduledRows = async ids => (await db.query(`SELECT * FROM pickup_appointments WHERE order_id=ANY($1::text[])
  AND status='SCHEDULED' ORDER BY order_id,timing_key`, [ids])).rows;

test.before(async () => {
  db = new PGlite();
  for (const name of ['20261001_operational_inventory', '20261003_buyer_groups', '20261005_pickup_notifications',
    '20261006_notification_recipients', '20261009_fulfillment_batches', '20261010_pickup_fulfillment_parts',
    '20261102_pickup_blackouts', '20261114_item_payment_pickup']) {
    await db.exec(await readFile(new URL(`../../database/migrations/${name}.sql`, import.meta.url), 'utf8'));
  }
  await initializePickupControlForTests(db);
  setInventoryDatabaseClientForTests({ pool: { query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) } });
});

test.beforeEach(t => t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-04T04:00:00Z') }));
test.after(async () => { setInventoryDatabaseClientForTests(undefined); await db?.close(); });

async function seed(items, { group, paid = true, status = paid ? 'PAID_IN_FULL' : 'AWAITING_INITIAL_PAYMENT', expired = false } = {}) {
  const id = `VM-TEST-${randomUUID()}`;
  const totalPYG = items.length * 100;
  const dueNowPYG = items.reduce((sum, line) => sum + line.dueNowPYG, 0);
  const order = { id, status, items, buyer: { name: 'Cliente de prueba', phone: '0981123456' },
    totals: { totalPYG, dueNowPYG, futureBalancePYG: totalPYG - dueNowPYG },
    accessTokenHash: hashAccessToken(privateAccess), payments: paid ? [{ id: 'verified', amountPYG: totalPYG,
      amountSource: 'ADMIN_VERIFIED', verificationStatus: 'CONFIRMED', verifiedBy: 'ADMIN' }] : [] };
  const session = randomUUID();
  await db.query('INSERT INTO cart_sessions(session_id) VALUES($1)', [session]);
  await db.query(`INSERT INTO checkout_attempts(order_id,session_id,checkout_id,cart_generation,request_fingerprint,order_snapshot,committed_at,expires_at)
    VALUES($1,$2,$3,0,'synthetic',$4,$5,$6)`, [id, session, randomUUID(), order,
    paid ? '2026-12-01T00:00:00Z' : null, expired ? '2026-12-01T00:00:00Z' : null]);
  if (group) {
    await db.query("INSERT INTO buyer_groups(buyer_group_id,display_name) VALUES($1,'Cliente de prueba') ON CONFLICT DO NOTHING", [group]);
    await db.query(`INSERT INTO buyer_group_orders(order_id,buyer_group_id,normalized_name,normalized_phone,assignment_mode)
      VALUES($1,$2,'cliente','555','MANUAL_MERGE')`, [id, group]);
  }
  return order;
}

const transaction = operation => db.transaction(operation);
async function ownerRequest(order, selected, overrides = {}) {
  const editor = await ownerPickupEditor(order.id, db);
  return { actor: 'ADMIN', orderId: order.id, id: randomUUID(), slotKey: slot,
    selections: selected.map(({ id, items }) => ({ orderId: id, itemIds: items.map(line => line.productId) })),
    revisions: Object.fromEntries(editor.orders.map(candidate => [candidate.orderId, candidate.revisions])), ...overrides };
}

const save = (body, deps = {}) => changeCoordinatedPickup(body, { transaction, ...deps });
const days = items => [...new Set(normalPickupSlotKeys(items, '2026-12-05', '00:00').map(key => key.split('|')[0]))];
async function recordDelivery(order, group, productId, timingKey) {
  const batch = randomUUID();
  await db.query(`INSERT INTO fulfillment_batches(fulfillment_batch_id,buyer_group_id,timing_key,status,auto_attach,delivered_at)
    VALUES($1,$2,$3,'DELIVERED',false,clock_timestamp())`, [batch, group, timingKey]);
  await db.query(`INSERT INTO fulfillment_batch_items(order_id,product_id,fulfillment_batch_id,assignment_mode)
    VALUES($1,$2,$3,'AUTO_NEW')`, [order.id, productId, batch]);
}

test('all original categories and mixed pickups share the December 6–12 normal window', () => {
  const immediate = item('now');
  const sixth = item('sixth', '2026-12-06');
  const ninth = item('ninth', '2026-12-09');
  assert.deepEqual(days([immediate]), ['06', '07', '08', '09', '10', '11', '12'].map(day => `2026-12-${day}`));
  assert.deepEqual(days([sixth]), days([immediate]));
  assert.deepEqual(days([ninth]), days([immediate]));
  assert.deepEqual(days([immediate, sixth, ninth]), days([ninth]));
  assert.deepEqual(days([item('legacy', '2026-12-01')]), days([ninth]));
  assert.equal(PICKUP_RULES.delayedFinalPayment.endDate, '2026-12-08');
});

test('one owner visit handles mixed, partial and multiple orders with no business-record side effects', async () => {
  const group = randomUUID();
  const first = await seed([item('a'), item('b', '2026-12-09'), item('left-out')], { group, paid: false, expired: true });
  const second = await seed([item('c', '2026-12-06')], { group });
  const foreign = await seed([item('foreign')], { group: randomUUID() });
  const ids = [first.id, second.id];
  const batch = randomUUID();
  await db.query("INSERT INTO operational_inventory(product_id,capacity,committed_quantity) VALUES('c',1,1)");
  await db.query(`INSERT INTO inventory_reservations(product_id,session_id,order_id,quantity,phase)
    SELECT 'c',session_id,order_id,1,'COMMITTED' FROM checkout_attempts WHERE order_id=$1`, [second.id]);
  await db.query(`INSERT INTO fulfillment_batches(fulfillment_batch_id,buyer_group_id,timing_key,status,auto_attach)
    VALUES($1,$2,'DELAYED:2026-12-06:2026-12-12','PREPARED',false)`, [batch, group]);
  await db.query(`INSERT INTO fulfillment_batch_items(order_id,product_id,fulfillment_batch_id,assignment_mode)
    VALUES($1,'c',$2,'AUTO_NEW')`, [second.id, batch]);
  const query = async sql => (await db.query(sql)).rows;
  const business = async () => Promise.all(['checkout_attempts', 'operational_inventory', 'inventory_reservations',
    'item_payment_decisions', 'fulfillment_batch_items', 'fulfillment_batches', 'buyer_group_orders'].map(table => query(`SELECT * FROM ${table} ORDER BY 1`)));
  const before = await business();
  const request = await ownerRequest(first, [{ ...first, items: first.items.slice(0, 2) }, second], { slotKey: '2026-12-05|06:15-07:05' });
  assert.equal((await ownerPickupEditor(first.id, db)).orders.length, 2);
  await assert.rejects(save({ ...request, selections: [...request.selections, { orderId: foreign.id, itemIds: ['foreign'] }] }), /mismo comprador/);
  await assert.rejects(save({ ...request, selections: [{ orderId: first.id, itemIds: ['foreign'] }] }), /pertenecen a cada pedido/);
  const result = await save(request);
  assert.equal(result.ownerException, true);
  assert.deepEqual(await save(request), result);
  const booked = await scheduledRows(ids);
  assert.equal(booked.length, 2);
  assert.ok(booked.every(row => row.timing_key === result.timingKey && row.slot_key.endsWith('|OWNER_EXCEPTION') && row.revision === 1));
  assert.deepEqual(booked.find(row => row.order_id === first.id).item_ids, ['a', 'b']);
  const notifications = async () =>
    (await db.query('SELECT * FROM seller_notifications WHERE order_id=ANY($1::text[]) ORDER BY created_at', [ids])).rows;
  const notices = await notifications();
  assert.equal(notices.length, 1);
  const [notice] = notices;
  assert.equal(notice.recipient_role, 'SELLER');
  assert.equal(notice.subject, `Retiro agendado · ${notice.order_id}`);
  const move = await ownerRequest(first, [{ ...first, items: first.items.slice(0, 2) }, second], {
    id: request.id, slotKey: '2026-12-20|23:40-24:00',
  });
  await assert.rejects(save({ ...move, revisions: request.revisions }), /retiros cambiaron/);
  await assert.rejects(save(move, { queueNotifications: async () => { throw Error('test rollback'); } }), /test rollback/);
  assert.deepEqual(await scheduledRows(ids), booked);
  assert.equal((await save(move)).ownerException, true);
  const maria = await readRetiros('2026-12-19', '2026-12-21', 'https://example.test', { client: db, catalog: async () => [] });
  const mariaRows = maria.appointments.filter(appointment => ids.includes(appointment.orderId));
  assert.deepEqual(mariaRows.flatMap(appointment => appointment.items.map(line => line.number)).sort(), ['a', 'b', 'c']);
  assert.ok(mariaRows.every(appointment => appointment.startTime === '23:40' && appointment.endTime === '24:00'));
  assert.equal(mariaRows.find(appointment => appointment.orderId === second.id).items[0].fulfillment, 'PREPARED');
  assert.ok(mariaRows.every(appointment => !('timingKey' in appointment) && !('ownerManaged' in appointment)));
  const schedule = await readPickupCalendar('2026-12', db);
  assert.equal(schedule.appointments.filter(appointment => appointment.coordinationKey === result.timingKey).length, 2);
  assert.ok(schedule.appointments.filter(appointment => appointment.coordinationKey === result.timingKey).every(appointment => appointment.ownerException));
  const beforeCancel = await notifications();
  assert.deepEqual(beforeCancel.map(row => row.subject),
    [notice.subject, `Retiro modificado · ${notice.order_id}`]);
  const cancel = await ownerRequest(first, [], { id: request.id, slotKey: null });
  await save(cancel);
  assert.deepEqual(await notifications(), beforeCancel);
  await assert.rejects(save(request), /fue cancelado/);
  assert.equal((await scheduledRows(ids)).length, 0);
  assert.deepEqual(await business(), before);
});

test('a delivered multi-unit line is excluded from normal booking while its existing appointment stays visible', async () => {
  const group = randomUUID();
  const order = await seed([{ ...item('taken'), quantity: 2 }, item('still-here')], { group });
  const booking = { orderId: order.id, timingKey: 'IMMEDIATE', slotKey: '2026-12-06|13:00-14:00', actor: 'CUSTOMER' };
  await changePickup(booking);
  await recordDelivery(order, group, 'taken', 'IMMEDIATE');
  const before = await scheduledRows([order.id]);
  const [fulfillment] = await pickupFulfillments(order);
  assert.deepEqual(fulfillment.schedulableItemIds, ['still-here']);
  assert.equal(fulfillment.itemEligibility.find(item => item.productId === 'taken').delivered, true);
  assert.ok(fulfillment.slots.some(slot => slot.key.startsWith('2026-12-06')));
  const owner = (await ownerPickupEditor(order.id, db)).orders[0];
  assert.deepEqual(owner.items.map(({ productId, quantity, delivered }) => [productId, quantity, delivered]),
    [['taken', 2, true], ['still-here', 1, false]]);
  assert.deepEqual(await scheduledRows([order.id]), before);
  for (const actor of ['CUSTOMER', 'ADMIN']) {
    await assert.rejects(changePickup({ ...booking, actor, itemIds: ['taken'] }), /ya entregados/);
  }
  assert.deepEqual(await scheduledRows([order.id]), before);
  await changePickup({ ...booking, slotKey: '2026-12-08|13:00-14:00' });
  assert.deepEqual((await scheduledRows([order.id]))[0].item_ids, ['still-here']);
  const exception = await ownerRequest(order, [{ ...order, items: order.items.slice(0, 1) }], { slotKey: '2026-12-08|14:00-15:00' });
  assert.equal((await save(exception)).ownerException, true);
});

test('customer coordinated rescheduling keeps only outstanding items and stops when all items are delivered', async () => {
  const group = randomUUID();
  const order = await seed([item('ready'), item('early-policy', '2026-12-09')], { group });
  const id = randomUUID();
  const booking = { orderId: order.id, id, actor: 'CUSTOMER', slotKey: '2026-12-06|15:00-16:00', revisions: { [order.id]: {} } };
  await save(booking);
  await recordDelivery(order, group, 'ready', 'IMMEDIATE');
  const before = await scheduledRows([order.id]);
  const { option } = await customerCoordinatedPickup(order.id, db);
  assert.ok(option.slots.some(slot => slot.key.startsWith('2026-12-07')));
  assert.deepEqual(await scheduledRows([order.id]), before);
  await save({ ...booking, selections: [{ orderId: order.id, itemIds: ['ready'] }],
    slotKey: '2026-12-07|15:00-16:00', revisions: { [order.id]: option.revisions } });
  assert.deepEqual((await scheduledRows([order.id]))[0].item_ids, ['early-policy']);
  await recordDelivery(order, group, 'early-policy', 'DELAYED:2026-12-09:2026-12-12');
  assert.equal((await customerCoordinatedPickup(order.id, db)).option, null);
  assert.ok((await pickupFulfillments(order)).every(part => !part.schedulableItemIds.length && !part.slots.length));
  await assert.rejects(save(booking), /no tiene artículos pendientes/);
});

test('customer coordination honors mixed availability, payment, pause and owner-managed scope', async () => {
  const first = await seed([item('d'), item('e', '2026-12-06'), item('f', '2026-12-09')]);
  const clientRequest = { actor: 'CUSTOMER', id: randomUUID(), orderId: first.id, revisions: { [first.id]: {} }, slotKey: slot };
  await assert.rejects(save({ ...clientRequest, slotKey: '2026-12-05|10:00-11:00' }), /no está disponible/);
  await assert.rejects(save({ ...clientRequest, slotKey: `${slot}|OWNER_EXCEPTION` }), /fecha válida/);
  const initial = await save(clientRequest);
  assert.equal(initial.ownerException, false);
  const option = (await customerCoordinatedPickup(first.id, db)).option;
  assert.ok(option.slots.every(candidate => candidate.key >= '2026-12-06'));
  await save({ ...clientRequest, slotKey: '2026-12-10|10:00-11:00', revisions: { [first.id]: option.revisions } });
  const owner = await ownerRequest(first, [first], { id: clientRequest.id, slotKey: '2026-12-04|07:30-08:30' });
  await save(owner);
  assert.equal((await customerCoordinatedPickup(first.id, db)).option, null);
  await assert.rejects(save({ ...clientRequest, slotKey: '2026-12-11|10:00-11:00' }), /gestionado/);
  await assert.rejects(changePickup({ orderId: first.id, timingKey: 'IMMEDIATE', itemIds: ['d'],
    actor: 'CUSTOMER', slotKey: slot }), /coordinado/);
  const unpaid = await seed([item('unpaid'), item('later', '2026-12-09')], { paid: false });
  await assert.rejects(save({ ...clientRequest, orderId: unpaid.id, id: randomUUID(), revisions: { [unpaid.id]: {} } }), /no está disponible/);
  const pause = await ownerRequest(unpaid, [unpaid]);
  await db.query('UPDATE pickup_write_control SET paused=true WHERE singleton');
  try { await assert.rejects(save(pause), /pausados/); }
  finally { await db.query('UPDATE pickup_write_control SET paused=false WHERE singleton'); }
});

test('a mixed-order hold expiring during the date lock is rejected for the customer and labeled for the owner', async t => {
  const order = await seed([item('free-now'), item('free-later', '2026-12-09')], { paid: false });
  const expiry = Date.parse('2026-12-04T04:05:00Z');
  await db.query('UPDATE checkout_attempts SET expires_at=$2 WHERE order_id=$1', [order.id, new Date(expiry)]);
  for (const line of order.items) {
    await db.query(`INSERT INTO item_payment_decisions
      (id,order_id,kind,product_id,scheduling_required_pyg,collection_required_pyg,actor,note)
      VALUES($1,$2,'REQUIREMENT',$3,0,100,'ADMIN','Isolated agreement')`, [randomUUID(), order.id, line.productId]);
  }
  assert.ok((await customerCoordinatedPickup(order.id, db)).option);
  const lockWait = operation => transaction(client => operation({ async query(sql, params) {
    const result = await client.query(sql, params);
    if (sql.includes('SELECT slot_key FROM pickup_windows') && params[0] === slot.slice(0, 10)) {
      t.mock.timers.setTime(expiry);
    }
    return result;
  } }));
  const request = { actor: 'CUSTOMER', id: randomUUID(), orderId: order.id, slotKey: slot, revisions: { [order.id]: {} } };
  await assert.rejects(save(request, { transaction: lockWait }), /no está disponible/);
  assert.deepEqual(await scheduledRows([order.id]), []);
  t.mock.timers.setTime(expiry - 1);
  assert.equal((await save(await ownerRequest(order, [order]), { transaction: lockWait })).ownerException, true);
});

test('one verified buyer has a single visit for 15 orders alongside six other appointments in the same hour', async () => {
  const group = randomUUID();
  const linked = [];
  for (let i = 0; i < 15; i++) linked.push(await seed([item(`linked-${i}`)], { group }));
  const [first] = linked;
  const ids = linked.map(order => order.id);
  const other = await seed([item('normal'), item('deferred', '2026-12-09')]);
  const when = '2026-12-11|12:00-13:00';
  for (let i = 0; i < 5; i++) {
    const order = await seed([item(`same-hour-${i}`)]);
    await changePickup({ orderId: order.id, timingKey: 'IMMEDIATE', slotKey: when, actor: 'CUSTOMER' });
  }
  const snapshots = async () => (await db.query(`SELECT order_id,order_snapshot FROM checkout_attempts
    WHERE order_id=ANY($1::text[]) ORDER BY order_id`, [ids])).rows;
  const before = await snapshots();
  const request = await ownerRequest(first, linked, { slotKey: when });
  assert.equal(Object.keys(request.revisions).length, 15);
  const visit = await save(request);
  assert.equal(visit.ownerException, false);
  const rows = await scheduledRows(ids);
  assert.equal(rows.length, 15);
  assert.ok(rows.every(row => row.timing_key === visit.timingKey && row.slot_key === when && row.revision === 1));
  assert.deepEqual(new Map(rows.map(row => [row.order_id, row.item_ids])),
    new Map(linked.map(order => [order.id, order.items.map(line => line.productId)])));
  assert.deepEqual(await snapshots(), before);
  assert.ok((await pickupAvailability(other, 'IMMEDIATE')).some(candidate => candidate.key === when));
  const { option } = await customerCoordinatedPickup(other.id);
  assert.ok(option.slots.some(candidate => candidate.key === when));
  assert.equal((await save({ actor: 'CUSTOMER', id: randomUUID(), orderId: other.id, slotKey: when,
    revisions: { [other.id]: {} } })).ownerException, false);
  const calendar = await readPickupCalendar('2026-12', db);
  const hour = calendar.appointments.filter(appointment => appointment.slotKey === when);
  assert.equal(new Set(hour.map(appointment => appointment.coordinationKey || appointment.orderId)).size, 7);
  assert.equal(hour.filter(appointment => appointment.coordinationKey === visit.timingKey).length, 15);
});

test('a blackout still requires an OWNER override', async () => {
  await db.query(`INSERT INTO pickup_blackouts(id,pickup_date,start_time,end_time,reason)
    VALUES($1,'2026-12-07','08:00','10:00','Synthetic')`, [randomUUID()]);
  const blocked = await seed([item('blocked'), item('blocked-deferred', '2026-12-09')]);
  const slotKey = '2026-12-07|08:00-09:00';
  const { option } = await customerCoordinatedPickup(blocked.id);
  assert.ok(!option.slots.some(candidate => candidate.key === slotKey));
  await assert.rejects(save({ actor: 'CUSTOMER', id: randomUUID(), orderId: blocked.id, slotKey,
    revisions: { [blocked.id]: {} } }), /no está disponible/);
  assert.equal((await save(await ownerRequest(blocked, [blocked], { slotKey }))).ownerException, true);
  assert.equal((await readPickupCalendar('2026-12', db)).appointments.find(row => row.orderId === blocked.id).needsReschedule, false);
});

test('the real Admin and customer routes select their own actor and reject credential crossover', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw Error('No outbound traffic in tests'); });
  const previous = process.env.ADMIN_TOKEN;
  process.env.ADMIN_TOKEN = credential;
  try {
    const order = await seed([item('route-a'), item('route-b', '2026-12-09')]);
    const body = await ownerRequest(order, [order], { action: 'coordinate', slotKey: '2026-12-05|08:00-09:00' });
    const request = (pathname, headers, data) => new Request(`https://example.test${pathname}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(data),
    });
    assert.equal((await ownerEndpoint(request('/api/admin/pickup', { Cookie: `__Host-psych_retiros_session=${'a'.repeat(43)}` }, body))).status, 401);
    const customer = await customerEndpoint(request('/api/orders/pickup', {}, { ...body, access: privateAccess, revisions: {}, actor: 'ADMIN' }));
    assert.equal(customer.status, 409);
    const owner = await ownerEndpoint(request('/api/admin/pickup', { 'x-admin-token': credential }, { ...body, actor: 'CUSTOMER' }));
    assert.equal(owner.status, 200, await owner.clone().text());
    assert.equal((await owner.json()).coordinated.ownerException, true);
  } finally {
    if (previous === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = previous;
  }
});

test('the mobile Admin editor coordinates 15 orders and the private page displays the exception without controls', async t => {
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (resource, ...args) => {
    const url = new URL(resource instanceof Request ? resource.url : resource);
    if (url.hostname === 'pickup.test') return realFetch(resource, ...args);
    throw Error('No outbound traffic in tests');
  });
  const group = randomUUID();
  const first = await seed([item('301'), item('302', '2026-12-06')], { group });
  const second = await seed([item('303', '2026-12-09')], { group });
  const additional = [];
  for (let i = 304; i < 317; i++) additional.push(await seed([item(String(i))], { group }));
  const browser = await chromium.launch();
  const previous = process.env.ADMIN_TOKEN;
  process.env.ADMIN_TOKEN = credential;
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.route('https://pickup.test/**', async route => {
      const request = route.request();
      const pathname = new URL(request.url()).pathname;
      if (pathname === '/fixture') return route.fulfill({ contentType: 'text/html',
        body: '<!doctype html><div id="admin-pickup-editor"></div><div id="pickup-scheduler"></div>' });
      const handler = pathname === '/api/admin/pickup' ? ownerEndpoint : customerEndpoint;
      const res = await handler(new Request(request.url(), { method: request.method(), headers: request.headers(),
        body: request.postData() || undefined }));
      await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
    });
    await page.goto('https://pickup.test/fixture');
    for (const name of ['admin.js', 'admin-retiros.js', 'checkout.js']) {
      await page.addScriptTag({ content: await readFile(new URL(`../../../js/${name}`, import.meta.url), 'utf8') });
    }
    await page.evaluate(({ order, token }) => {
      globalThis.escapeHtml = adminEscape;
      globalThis.formatPickupWindow = (start, end) => start + ' a ' + end;
      ADMIN_STATE.token = token;
      return setupAdminPickup(order);
    }, { order: first, token: credential });
    const editor = page.locator('[data-owner-pickup-form]');
    await editor.getByRole('checkbox', { name: /Item 303/ }).check();
    for (let i = 304; i < 317; i++) await editor.getByRole('checkbox', { name: new RegExp(`Item ${i}`) }).check();
    await editor.getByText(/Fecha habitual.*2026-12-06 a 2026-12-12/).waitFor();
    await editor.getByLabel('Fecha', { exact: true }).fill('2026-12-14');
    await editor.getByLabel('Inicio').fill('06:15');
    await editor.getByLabel('Fin').fill('06:45');
    await editor.getByRole('button', { name: 'Guardar retiro' }).click();
    await page.getByRole('status').filter({ hasText: 'Retiro guardado como excepción' }).waitFor();
    const rows = await scheduledRows([first.id, second.id, ...additional.map(order => order.id)]);
    assert.equal(new Set(rows.map(row => row.timing_key)).size, 1);
    assert.deepEqual(rows.map(row => row.slot_key), Array(15).fill('2026-12-14|06:15-06:45|OWNER_EXCEPTION'));
    await page.evaluate(({ order, access }) => setupPickupScheduler(order, access), { order: first, access: privateAccess });
    const customer = page.locator('#pickup-scheduler');
    await customer.getByText('Excepción de horario autorizada por el propietario.').waitFor();
    assert.equal(await customer.locator('form').count(), 0);
    assert.doesNotMatch(await customer.innerText(), /Item 303/);
  } finally {
    if (previous === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = previous;
    await browser.close();
  }
});
