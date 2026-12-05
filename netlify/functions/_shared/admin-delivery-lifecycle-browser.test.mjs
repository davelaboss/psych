import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { chromium } from 'playwright';
import { createCartReservationHandler } from '../cart-reservation.mjs';
import { createOrderHandler } from '../create-order.mjs';
import { createFulfillmentBatchesHandler } from '../admin-fulfillment-batches.mjs';
import { adminAuthorized, jsonResponse } from './commerce.mjs';
import { deriveOrderFulfillmentParts } from './order-fulfillments.mjs';
import { normalizeProductId, orderItems } from './fulfillment-batches-core.mjs';
import { isOwnerRetainedOrder } from './owner-retention-core.mjs';
import { readDeliveredPickupItems } from './pickup-appointment.mjs';
import { listFulfillmentBatches } from './fulfillment-batches.mjs';
import { changePickup, pickupFulfillments } from './pickup.mjs';
import {
  confirmOrderPayment, customerCancelOrder, listOrderSnapshots, recordOrderReceipt, setInventoryDatabaseClientForTests,
} from './inventory-database.mjs';
import { withPaymentState } from './order-payments.mjs';
import { migrateRetentionFixture } from './test-support/historical-retention-fixture.mjs';

const adminScript = readFileSync(new URL('../../../js/admin.js', import.meta.url), 'utf8');
const adminCss = readFileSync(new URL('../../../css/site.css', import.meta.url), 'utf8');
const ordersEndpoint = readFileSync(new URL('../admin-orders.mjs', import.meta.url), 'utf8')
  .replace(/^import\s[\s\S]*?from\s+['"][^'"]+['"];\r?\n/gm, '')
  .replaceAll(/export (?:default )?(?=async function)/g, '');
const origin = 'http://localhost';
const token = 'synthetic-delivery-owner';
const batchHandler = createFulfillmentBatchesHandler();
const buyer = { name: 'Comprador de prueba', phone: '0981000001', email: 'buyer@example.test' };

const product = (id, itemNumber, delayed = false) => ({
  id, itemNumber, slug: id, title: `Artículo ${id}`, status: 'AVAILABLE',
  currency: 'PYG', quantityRemaining: 3, quantityTotal: 3, askingPricePYG: 10000,
  saleMode: delayed ? 'DELAYED' : 'IMMEDIATE', depositPercent: delayed ? 25 : 100,
  pickupWindowStart: delayed ? '2026-12-09' : null, pickupWindowEnd: delayed ? '2026-12-12' : null,
});

async function checkout(items, customer = buyer, payment = 'FULL') {
  const loadProducts = async () => items;
  const headers = { cookie: `psych_cart_session=${randomUUID()}`, 'content-type': 'application/json' };
  const cart = createCartReservationHandler({ loadProducts, recordEvent: async () => {} });
  for (const item of items) {
    const response = await cart(new Request(`${origin}/api/cart/reservation`, {
      method: 'POST', headers, body: JSON.stringify({ action: 'claim', productId: item.id, quantity: 1 }),
    }));
    assert.equal(response.status, 200, await response.text());
  }
  const create = createOrderHandler({ loadProducts, readOrder: async () => null, recoverOrder: async order => order });
  const response = await create(new Request(`${origin}/api/orders/create`, {
    method: 'POST', headers,
    body: JSON.stringify({ buyer: customer, checkoutId: randomUUID(), items: items.map(({ id }) => ({
      productId: id, quantity: 1,
    })), finalSaleAcknowledged: true, finalSalePolicyVersion: '2026-10-02-v1' }),
  }));
  const { order, error } = await response.json();
  assert.equal(response.status, 201, error);
  assert.equal(order.status, 'AWAITING_INITIAL_PAYMENT');
  if (!payment) return order;
  const receipt = { fileName: 'synthetic.png', storageKey: 'synthetic-only', uploadedBy: 'ADMIN' };
  const recorded = await recordOrderReceipt(order.id, receipt);
  assert.equal(recorded.payments[0].verificationStatus, 'PENDING');
  const confirmed = await confirmOrderPayment(order.id, {
    paymentId: recorded.payments[0].id, paymentType: payment,
    verifiedAmountPYG: payment === 'FULL' ? order.totals.totalPYG : order.totals.dueNowPYG,
  });
  assert.equal(confirmed.payments[0].verificationStatus, 'CONFIRMED');
  return confirmed;
}

function batchRequest(body) {
  return new Request(`${origin}/api/admin/fulfillment-batches`, {
    method: 'POST', headers: { 'x-admin-token': token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

for (const [view, viewport] of [
  ['desktop', { width: 1440, height: 1000 }],
  ['mobile', { width: 390, height: 844 }],
]) test(`${view} checkout, payment, pickup, Planillas delivery and Pedidos refresh share durable state`, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-05T13:00:00Z') });
  const db = new PGlite();
  const originalToken = process.env.ADMIN_TOKEN;
  process.env.ADMIN_TOKEN = token;
  const query = (...args) => db.query(...args);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  setInventoryDatabaseClientForTests({ pool });
  t.after(async () => {
    setInventoryDatabaseClientForTests(undefined);
    if (originalToken === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = originalToken;
    await db.close();
  });
  await migrateRetentionFixture(db);
  const mixed = await checkout([product('now', 990001), product('later', 990002, true)]);
  const slotKey = '2026-12-06|10:00-11:00';
  const pickup = await changePickup({ orderId: mixed.id, timingKey: 'IMMEDIATE', slotKey,
    actor: 'ADMIN', itemIds: ['now'], expectedRevision: 0 });
  assert.equal(pickup.slotKey, slotKey);

  const prepare = async batch => {
    assert.equal(batch.status, 'OPEN');
    const response = await batchHandler(batchRequest({ action: 'PREPARE', batchId: batch.fulfillmentBatchId,
      expectedRevision: batch.revision }));
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    assert.equal(result.changedBatches[0].status, 'PREPARED');
    return batch.fulfillmentBatchId;
  };
  const mixedBatches = await listFulfillmentBatches();
  const [now, later] = ['now', 'later'].map(id => mixedBatches.find(b => b.items.some(i => i.productId === id)));
  const nowId = await prepare(now);
  const laterId = await prepare(later);
  const sibling = await checkout([product('sibling', 990003)]);
  const balance = await checkout([product('balance', 990004, true)],
    { ...buyer, name: 'Saldo', phone: '0981000002' }, 'DEPOSIT');
  const awaiting = await checkout([product('receipt', 990005, true)],
    { ...buyer, name: 'Comprobante', phone: '0981000003' }, 'DEPOSIT');
  const pending = await recordOrderReceipt(awaiting.id, {
    fileName: 'synthetic-final.png', storageKey: 'synthetic-final', uploadedBy: 'ADMIN',
  });
  assert.equal(pending.status, 'FINAL_RECEIPT_RECEIVED');
  const historical = await checkout([product('historical', 990006)],
    { ...buyer, name: 'Histórico', phone: '0981000004' });
  const cancelled = await checkout([product('cancelled', 990007)],
    { ...buyer, name: 'Cancelado', phone: '0981000005' }, null);
  await customerCancelOrder(cancelled.id);
  const batches = await listFulfillmentBatches();
  const batchFor = order => batches.find(b => b.items.some(i => i.orderId === order.id));
  assert.equal(batchFor(sibling).buyerGroupId, now.buyerGroupId);
  assert.notEqual(batchFor(sibling).fulfillmentBatchId, nowId);
  const balanceId = await prepare(batchFor(balance));
  const pendingId = await prepare(batchFor(pending));
  const historicalId = batchFor(historical).fulfillmentBatchId;
  await query("UPDATE fulfillment_batches SET status='LEGACY_FROZEN', auto_attach=false WHERE fulfillment_batch_id=$1", [historicalId]);

  const business = async () => ({
    orders: (await query('SELECT order_id, order_snapshot FROM checkout_attempts ORDER BY order_id')).rows,
    appointments: (await query('SELECT * FROM pickup_appointments ORDER BY order_id')).rows,
    items: (await query('SELECT * FROM fulfillment_batch_items ORDER BY order_id, product_id')).rows,
  });
  const original = await business();

  // Replace the external blob list with the actual relational checkout snapshots.
  const sandbox = { adminAuthorized, jsonResponse, randomUUID, normalizeProductId, orderItems, isOwnerRetainedOrder, readDeliveredPickupItems,
    database: () => ({ pool }), listOrders: async () => (await listOrderSnapshots()).map(order => withPaymentState(order)) };
  runInNewContext(`${ordersEndpoint}\n;globalThis.handleOrders = handler;`, sandbox);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept(dialog.type() === 'prompt' ? 'Autorización de prueba aislada' : undefined));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/admin') return route.fulfill({ contentType: 'text/html', body:
      '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/site.css"><script defer src="/admin.js"></script><main></main></html>' });
    if (url.pathname === '/site.css') return route.fulfill({ contentType: 'text/css', body: adminCss });
    if (url.pathname === '/admin.js') return route.fulfill({ contentType: 'text/javascript', body: adminScript });
    const headers = { 'x-admin-token': token, 'content-type': 'application/json' };
    if (url.pathname === '/api/admin/orders') {
      const response = await sandbox.handleOrders(new Request(url, { headers }));
      return route.fulfill({ status: response.status, json: await response.json() });
    }
    if (url.pathname === '/api/admin/fulfillment-batches') {
      const method = request.method();
      const response = await batchHandler(new Request(url, { method, headers, body: request.postData() ?? undefined }));
      return route.fulfill({ status: response.status, json: await response.json() });
    }
    if (url.pathname === '/api/admin/order' || (url.pathname === '/api/admin/pickup' && url.searchParams.has('id'))) {
      const found = (await sandbox.listOrders()).find(row => row.id === url.searchParams.get('id'));
      return route.fulfill({ json: url.pathname.endsWith('/order')
        ? { order: { ...found, fulfillments: deriveOrderFulfillmentParts(found) } }
        : { fulfillments: await pickupFulfillments(found) } });
    }
    return route.fulfill({ json: { ok: true, products: [], queue: [], upcoming: [] } });
  });

  const tab = name => page.locator(`[data-admin-tab="${name}"]`).click();
  const filter = value => page.locator(`[data-admin-order-filter="${value}"]`).click();
  const row = order => page.locator(`[data-order-row="${order.id}"]`);
  const deliver = async batchId => {
    await tab('buyer-sheets');
    await page.locator('[data-fulfillment-filter]').selectOption('UNDELIVERED');
    const button = page.locator(`[data-deliver-batch="${batchId}"]`);
    await button.click();
    await button.waitFor({ state: 'hidden' });
    await tab('orders');
  };

  await page.goto(`${origin}/admin`);
  await tab('orders');
  await row(mixed).waitFor();
  await row(sibling).waitFor();
  assert.equal(await row(cancelled).count(), 0);
  await deliver(nowId);
  await row(mixed).getByText('Entrega parcial').waitFor();
  await row(mixed).getByRole('button', { name: 'Abrir pedido' }).click();
  const handedOver = row(mixed).locator('[data-admin-item-delivery="now"]');
  await handedOver.waitFor();
  assert.equal(await handedOver.innerText(), 'Entregado en Planillas');
  const outstanding = row(mixed).locator('[data-admin-item-delivery="later"]');
  await outstanding.waitFor();
  assert.equal(await outstanding.innerText(), 'Sin entrega confirmada');
  assert.equal((await pickupFulfillments(mixed)).find(part => part.timingKey === 'IMMEDIATE').appointment.slotKey, slotKey);

  await deliver(laterId);
  await row(mixed).waitFor({ state: 'hidden' });
  await row(sibling).waitFor();
  await deliver(balanceId);
  await row(balance).waitFor({ state: 'hidden' });
  await deliver(pendingId);
  await row(pending).waitFor({ state: 'hidden' });
  await deliver(historicalId);
  await row(historical).waitFor({ state: 'hidden' });

  await filter('WAITING');
  await row(balance).getByText('Entrega completa').waitFor();
  await row(balance).getByRole('button', { name: 'Abrir pedido' }).click();
  await row(balance).locator('[data-admin-receipt-upload]').waitFor();
  await filter('RECEIPT');
  await row(pending).getByText('Entrega completa').waitFor();
  await row(pending).getByRole('button', { name: 'Abrir pedido' }).click();
  await row(pending).locator('[data-confirm-payment-form]').waitFor();
  await filter('CANCELLED');
  await row(cancelled).waitFor();
  await filter('ALL');
  await row(historical).getByText('Entrega completa').waitFor();

  await page.reload();
  await tab('orders');
  await row(sibling).waitFor();
  for (const order of [mixed, balance, pending, historical, cancelled]) assert.equal(await row(order).count(), 0);
  const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/orders' && response.ok());
  await page.locator('#admin-refresh-orders').click();
  await refreshed;
  await row(sibling).waitFor();
  assert.equal(await row(mixed).count(), 0);
  await tab('buyer-sheets');
  await page.locator('[data-fulfillment-filter]').selectOption('DELIVERED');
  for (const id of [nowId, laterId, historicalId, balanceId, pendingId]) {
    await page.locator(`[data-fulfillment-batch="${id}"]`).waitFor();
  }
  assert.deepEqual(await business(), original);
  assert.deepEqual(errors, []);
});
