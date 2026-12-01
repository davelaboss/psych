import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { chromium } from 'playwright';
import { createRetirosCalendarHandler } from '../retiros-calendar.mjs';
import { createRetirosPageHandler } from '../retiros-page.mjs';
import { adminAuthorized } from './admin-sessions.mjs';
import { readRetiros } from './retiros-reading.mjs';
import { createRetirosSessions } from './retiros-session.mjs';

const today = '2026-12-01';
const dateRange = '?start=2026-12-01&end=2026-12-13';
const syntheticOrigin = 'https://retiros.test';
const loginKey = randomBytes(32).toString('base64url');
const product = {
  id: 'desk', description: 'Escritorio de madera', images: ['/images/synthetic.jpg'],
};
const storedPhoto = '/inventory/item-101/original-synthetic.jpg';
let db;

test.before(async () => {
  db = new PGlite();
  for (const name of [
    '20261001_operational_inventory', '20261003_buyer_groups', '20261005_pickup_notifications', '20261006_notification_recipients',
    '20261009_fulfillment_batches', '20261010_pickup_fulfillment_parts',
    '20261102_pickup_blackouts', '20261114_item_payment_pickup',
  ]) {
    const sql = await readFile(new URL(`../../database/migrations/${name}.sql`, import.meta.url), 'utf8');
    await db.exec(sql);
  }
  await seed();
});
test.after(async () => { await db?.close(); });

async function seed() {
  const line = (productId, itemNumber, title, extra = {}) => ({
    productId, itemNumber, title, quantity: 1, dueNowPYG: 100, futureBalancePYG: 0,
    unitPricePYG: 100, saleMode: 'IMMEDIATE', ...extra,
  });
  const order = {
    id: 'VM-SYNTHETIC-ORDER', status: 'DEPOSIT_CONFIRMED', accessToken: 'private-token',
    buyer: { name: 'Compradora de prueba', phone: '(0981) 123-456', email: 'secret@example.test' },
    items: [
      line('desk', 101, 'Escritorio', { image: storedPhoto }),
      line('shelf', 102, 'Estante', { quantity: 2, unitPricePYG: 50, image: 'https://external.test/image' }),
      line('excluded', 103, 'Fuera del turno'),
      line('later', 104, 'Mesa posterior', { saleMode: 'DELAYED',
        pickupWindowStart: '2026-12-09', pickupWindowEnd: '2026-12-12' }),
    ],
    payments: [
      { id: 'verified', amountPYG: 140, amountSource: 'ADMIN_VERIFIED', verifiedBy: 'ADMIN', verificationStatus: 'CONFIRMED' },
      { id: 'unverified', amountPYG: 800, verificationStatus: 'PENDING', receiptUrl: '/private/receipt' },
    ],
    totals: { totalPYG: 400, dueNowPYG: 400, futureBalancePYG: 0 },
  };
  async function insertOrder(snapshot, { expires = null, committed = true } = {}) {
    const sid = randomUUID();
    await db.query('INSERT INTO cart_sessions(session_id) VALUES ($1)', [sid]);
    await db.query(`INSERT INTO checkout_attempts
      (session_id,checkout_id,order_id,order_snapshot,cart_generation,request_fingerprint,committed_at,expires_at)
      VALUES($1,$2,$3,$4,0,'synthetic',CASE WHEN $5::boolean THEN now() ELSE NULL END,$6)`,
    [sid, randomUUID(), snapshot.id, snapshot, committed, expires]);
  }
  async function appointment(id, timing, slot, selected, status = 'SCHEDULED') {
    if (status === 'SCHEDULED') {
      await db.query('INSERT INTO pickup_windows(slot_key) VALUES ($1) ON CONFLICT DO NOTHING', [slot]);
    }
    await db.query(`INSERT INTO pickup_appointments(order_id,timing_key,slot_key,status,changed_by,item_ids)
      VALUES($1,$2,$3,$4,'ADMIN',$5)`, [id, timing, slot, status, selected]);
  }
  await insertOrder(order);
  await insertOrder({ ...order, id: 'expired', status: 'AWAITING_INITIAL_PAYMENT', buyer: { name: 'Expired' } },
    { expires: '2000-01-01', committed: false });
  await insertOrder({ ...order, id: 'cancelled', buyer: { name: 'Cancelled' } });
  await appointment(order.id, 'IMMEDIATE', today + '|09:00-10:00', ['desk', 'shelf']);
  await appointment(order.id, 'DELAYED:2026-12-09:2026-12-12', '2026-12-09|08:00-12:00', null);
  await appointment('expired', 'IMMEDIATE', today + '|09:00-10:00', ['desk']);
  await appointment('cancelled', 'IMMEDIATE', null, ['desk'], 'CANCELLED');
  await db.query(`INSERT INTO pickup_blackouts (id,pickup_date,start_time,end_time,reason)
    VALUES ($1,$2,'09:30','10:00','private blackout reason')`, [randomUUID(), today]);
  for (const [id, amount] of [['desk', 100], ['shelf', 40]]) {
    await db.query(`INSERT INTO item_payment_decisions (id,order_id,kind,product_id,payment_id,amount_pyg,actor,note)
      VALUES ($1,$2,'ALLOCATE',$3,'verified',$4,'ADMIN','private payment note')`, [randomUUID(), order.id, id, amount]);
  }
  const buyer = randomUUID();
  await db.query('INSERT INTO buyer_groups (buyer_group_id,display_name) VALUES ($1,$2)', [buyer, order.buyer.name]);
  for (const [id, status] of [['desk', 'DELIVERED'], ['shelf', 'PREPARED']]) {
    const batch = randomUUID();
    await db.query(`INSERT INTO fulfillment_batches(fulfillment_batch_id,buyer_group_id,timing_key,status,auto_attach)
      VALUES ($1,$2,'IMMEDIATE',$3,false)`, [batch, buyer, status]);
    await db.query(`INSERT INTO fulfillment_batch_items(fulfillment_batch_id,order_id,product_id,assignment_mode)
      VALUES ($1,$2,$3,'MANUAL_SEPARATE')`, [batch, order.id, id]);
  }
}

const read = (start, end, origin) => readRetiros(start, end, origin, {
  client: db,
  catalog: async () => [product],
});

function fixture(options = {}) {
  let entry = null;
  const store = {
    async getWithMetadata(key) { assert.equal(key, 'maria'); return entry; },
    async setJSON(key, data, { onlyIfMatch } = {}) {
      assert.equal(key, 'maria');
      if (!onlyIfMatch || entry?.etag === onlyIfMatch) entry = { data, etag: randomUUID() };
    },
  };
  const sessions = createRetirosSessions({ store: () => store, credential: () => loginKey, ...options });
  return { sessions, handler: createRetirosCalendarHandler({ sessions, read }), entry: () => entry };
}

function request(method = 'GET', { cookie = '', key, path = dateRange, origin = syntheticOrigin, headers = {} } = {}) {
  return new Request(syntheticOrigin + '/api/retiros' + path, {
    method,
    headers: { cookie, origin, ...headers },
    body: method === 'POST' ? JSON.stringify({ key }) : undefined,
  });
}

test('SQL reads only active scheduled pickups and selected Item lines with authoritative payment and partial Planillas status', async () => {
  const before = await db.query('SELECT * FROM pickup_appointments ORDER BY order_id,timing_key');
  const result = await read(today, '2026-12-13', syntheticOrigin);
  assert.equal(result.timezone, 'America/Asuncion');
  assert.equal(result.appointments.length, 2);
  const [immediate, legacy] = result.appointments;
  assert.deepEqual(immediate.items.map(item => [item.number, item.fulfillment, item.verifiedPYG, item.duePYG]),
    [[101, 'DELIVERED', 100, 0], [102, 'PREPARED', 40, 60]]);
  assert.equal(immediate.items[0].photo, storedPhoto);
  assert.equal(immediate.items[0].description, product.description);
  assert.equal(immediate.items[1].quantity, 2);
  assert.equal(immediate.items[1].photo, null);
  assert.equal(immediate.whatsapp, '595981123456');
  assert.equal(immediate.membershipUncertain, false);
  assert.equal(immediate.needsReschedule, true);
  assert.equal(immediate.pendingReceipt, true);
  assert.deepEqual(legacy.items.map(item => [item.number, item.deliveryUncertain, item.duePYG]), [[104, true, null]]);
  assert.equal(legacy.membershipUncertain, true);
  assert.equal(legacy.startTime, '08:00');
  assert.equal(legacy.endTime, '12:00');
  assert.doesNotMatch(JSON.stringify(result), /secret@example|private-token|private blackout|private payment|receiptUrl|external.test|Fuera del turno/);
  assert.deepEqual((await db.query('SELECT * FROM pickup_appointments ORDER BY order_id,timing_key')).rows, before.rows);
});

test('pickup access is bounded, persistent, non-cached, key-bound, and independent of OWNER and REVIEWER', async () => {
  let now = 1000;
  let key = loginKey;
  const { handler, sessions, entry } = fixture({ now: () => now, credential: () => key });
  assert.equal((await handler(request())).status, 401);
  assert.equal((await handler(request('GET', { cookie: 'mudanza_reviewer_session=reviewer', headers: { 'x-admin-token': loginKey } }))).status, 401);
  assert.equal((await handler(request('POST', { key: loginKey, origin: 'https://different.test' }))).status, 403);
  assert.equal((await handler(request('POST', { key: 'wrong' }))).status, 401);
  const login = await handler(request('POST', { key }));
  const setCookie = login.headers.get('set-cookie');
  assert.match(setCookie, /^__Host-psych_retiros=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000$/);
  const cookie = setCookie.split(';')[0];
  assert.doesNotMatch(JSON.stringify(entry()), new RegExp(cookie.split('=')[1]));
  assert.equal(await adminAuthorized(request('GET', { cookie })), false);
  assert.equal((await handler(request('GET', { cookie, headers: { 'sec-fetch-site': 'same-site' } }))).status, 401);
  assert.equal((await handler(request('GET', { cookie: cookie + '; ' + cookie }))).status, 401);
  assert.equal((await handler(request('GET', { cookie, path: '?start=2026-11-01&end=2026-12-01' }))).status, 400);
  assert.equal((await handler(request('PUT', { cookie }))).status, 405);
  const response = await handler(request('GET', { cookie }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const page = createRetirosPageHandler(sessions);
  const pageResponse = await page(request('GET', { cookie }));
  assert.equal(pageResponse.headers.get('cache-control'), 'no-store');
  assert.match(await pageResponse.text(), /id="appointments"/);
  assert.match(await (await page(request())).text(), /Clave de acceso/);
  now += 2592000 * 1000;
  assert.equal((await handler(request('GET', { cookie }))).status, 401);
  const newLogin = await handler(request('POST', { key }));
  const newCookie = newLogin.headers.get('set-cookie').split(';')[0];
  key = randomBytes(32).toString('base64url');
  assert.equal((await handler(request('GET', { cookie: newCookie }))).status, 401);
  assert.equal((await handler(request('POST', { key: loginKey }))).status, 401);
});

test('new sign-in replaces only María’s prior session and logout revokes replay', async () => {
  const { handler } = fixture();
  const signIn = async () => (await handler(request('POST', { key: loginKey }))).headers.get('set-cookie').split(';')[0];
  const first = await signIn(), current = await signIn();
  assert.equal((await handler(request('GET', { cookie: first }))).status, 401);
  assert.equal((await handler(request('DELETE', { cookie: first }))).status, 200);
  assert.equal((await handler(request('GET', { cookie: current }))).status, 200);
  assert.equal((await handler(request('DELETE', { cookie: current }))).status, 200);
  assert.equal((await handler(request('GET', { cookie: current }))).status, 401);
});

test('mobile browser checks login, four views, selected Items, thumbnails and foreground, interval and failure refresh', async t => {
  const { sessions, handler } = fixture();
  const assets = new Map(await Promise.all(['/js/retiros.js', '/css/retiros.css'].map(async path =>
    [path, await readFile(new URL('../../..' + path, import.meta.url), 'utf8')])));
  const pageHandler = createRetirosPageHandler(sessions);
  let reads = 0, failed = false;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost:' + server.address().port);
    let response;
    if (assets.has(url.pathname)) {
      response = new Response(assets.get(url.pathname), {
        headers: { 'content-type': url.pathname.endsWith('.css') ? 'text/css' : 'application/javascript' },
      });
    } else if (url.pathname === '/retiros' || url.pathname === '/api/retiros') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = new Request(url, { method: req.method, headers: req.headers,
        body: chunks.length ? Buffer.concat(chunks) : undefined });
      if (url.pathname === '/retiros') response = await pageHandler(request);
      else {
        if (request.method === 'GET') reads++;
        response = failed && request.method === 'GET'
          ? Response.json({ error: 'Synthetic outage' }, { status: 503 })
          : await handler(request);
      }
    } else response = new Response(null, { status: 404 });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise(resolve => server.listen(0, 'localhost', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 780 }, isMobile: true });
  const base = 'http://localhost:' + server.address().port;
  await page.clock.install({ time: new Date('2026-12-01T12:00:00Z') });
  await page.goto(base + '/retiros');
  assert.equal(await page.getByRole('button', { name: 'Agenda' }).count(), 0);
  await page.getByLabel('Clave de acceso').fill(loginKey);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await page.getByText('09:00–10:00').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Agenda' }).getAttribute('aria-pressed'), 'true');
  await page.getByText('09:00–10:00').click();
  const details = page.locator('details[open]');
  await details.getByText('Saldo pendiente:', { exact: false }).waitFor();
  assert.equal(await details.getByRole('link', { name: 'Abrir WhatsApp' }).getAttribute('href'), 'https://wa.me/595981123456');
  assert.equal(await details.getByText('Entregado', { exact: true }).count(), 1);
  assert.equal(await details.getByText('Comprobante pendiente', { exact: false }).count(), 1);
  assert.equal(await details.getByText('Fuera del turno').count(), 0);
  await details.getByText('Sin foto').first().waitFor();
  for (const [view, count] of [['Semana', 7], ['4 semanas', 28], ['Día', 0]]) {
    await page.getByRole('button', { name: view, exact: true }).click();
    await page.getByRole('button', { name: view, exact: true }).evaluate(button => {
      if (button.getAttribute('aria-pressed') !== 'true') throw new Error('View did not select');
    });
    assert.equal(await page.locator('#calendar-grid button').count(), count);
    await page.getByText('09:00–10:00').waitFor();
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const beforeFailure = await page.locator('#last-updated').textContent();
  failed = true;
  await page.getByRole('button', { name: 'Actualizar', exact: true }).click();
  await page.getByText('Se muestran datos desactualizados.', { exact: false }).waitFor();
  assert.equal(await page.locator('#last-updated').textContent(), beforeFailure);
  assert.equal(await page.getByText('09:00–10:00').count(), 1);
  failed = false;
  const beforeInterval = reads;
  await page.clock.fastForward(46000);
  await page.waitForFunction(() => !document.querySelector('#calendar-status').textContent, null, { timeout: 5000 });
  assert.ok(reads > beforeInterval);
  const beforeFocus = reads;
  await page.clock.fastForward(1000);
  const [seenResponse] = await Promise.all([
    page.waitForResponse(res => res.url().includes('/api/retiros?')),
    page.evaluate(() => window.dispatchEvent(new Event('focus'))),
  ]);
  assert.equal(seenResponse.ok(), true);
  assert.ok(reads > beforeFocus);
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await page.getByLabel('Clave de acceso').waitFor();
  assert.equal(await page.getByText('Compradora de prueba').count(), 0);
});
