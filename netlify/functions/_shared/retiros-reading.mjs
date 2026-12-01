import { loadBaseCatalog, PICKUP_RULES } from './commerce.mjs';
import { database, snapshotWithReservation } from './inventory-database.mjs';
import { itemPaymentEligibility } from './item-payment-eligibility.mjs';
import { orderSchedulingEligible } from './order-fulfillments.mjs';
import { timingKeyForItem, normalizeProductId } from './fulfillment-batches-core.mjs';
import { readScheduledPickupRows, validPickupDate, withPickupReadSnapshot } from './pickup-calendar.mjs';

const byOrder = (values, row) => {
  if (!values.has(row.order_id)) values.set(row.order_id, []);
  values.get(row.order_id).push(row);
  return values;
};

export function validRetirosRange(start, end) {
  if (!validPickupDate(start) || !validPickupDate(end)) return false;
  const days = (Date.parse(end) - Date.parse(start)) / 86400000;
  return days >= 1 && days <= 28;
}

function whatsAppNumber(value) {
  const phone = String(value || '').trim();
  if (!/^\+?[\d\s().-]+$/.test(phone)) return null;
  let digits = phone.replace(/\D/g, '');
  const international = phone.startsWith('+') || digits.startsWith('00');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (!international && /^09\d{8}$/.test(digits)) return '595' + digits.slice(1);
  if (digits.startsWith('595')) return /^5959\d{8}$/.test(digits) ? digits : null;
  return international && /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

function productPhoto(value, origin) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin || url.username || url.password) return null;
    if (/^\/(?:images|assets|inventory\/item-\d+)\//.test(url.pathname)) return url.pathname;
    if (url.pathname === '/.netlify/functions/product-photo' && url.searchParams.has('key')) {
      return url.pathname + '?key=' + encodeURIComponent(url.searchParams.get('key'));
    }
  } catch {
    return null;
  }
  return null;
}

export async function readRetiros(start, end, origin, {
  client = database().pool,
  catalog = loadBaseCatalog,
} = {}) {
  const snapshot = await withPickupReadSnapshot(client, async tx => {
    const rows = await readScheduledPickupRows(tx, start, end);
    if (!rows.length) return { rows, decisions: [], batches: [] };
    const ids = [...new Set(rows.map(row => row.order_id))];
    const { rows: decisions } = await tx.query(
      'SELECT * FROM item_payment_decisions WHERE order_id=ANY($1::text[]) ORDER BY created_at,id', [ids]);
    const { rows: batches } = await tx.query(`SELECT member.order_id,member.product_id,batch.status
      FROM fulfillment_batch_items member
      JOIN fulfillment_batches batch USING (fulfillment_batch_id)
      WHERE member.order_id=ANY($1::text[]) AND batch.merged_into_batch_id IS NULL`, [ids]);
    return { rows, decisions, batches };
  });
  let products = [];
  if (snapshot.rows.length) {
    try {
      products = await catalog(origin);
    } catch {
      // Frozen order labels and photos are sufficient when catalog enrichment fails.
      console.warn('RETIROS_CATALOG_UNAVAILABLE');
    }
  }
  const catalogById = new Map(products.map(product => [product.id, product]));
  const decisionsByOrder = snapshot.decisions.reduce(byOrder, new Map());
  const batchesByOrder = snapshot.batches.reduce(byOrder, new Map());
  const appointments = snapshot.rows.map(row => {
    const order = snapshotWithReservation(row);
    const orderItems = Array.isArray(order.items) ? order.items : [];
    const part = orderItems.filter(item => timingKeyForItem(item) === row.timing_key);
    const hasSavedMembership = Array.isArray(row.item_ids);
    const items = hasSavedMembership ? part.filter(item => row.item_ids.includes(item.productId)) : part;
    const membershipUncertain = !hasSavedMembership || !items.length ||
      new Set(items.map(item => item.productId)).size !== items.length || items.length !== row.item_ids?.length;
    const funding = new Map(itemPaymentEligibility(order, decisionsByOrder.get(row.order_id))
      .map(item => [item.productId, item]));
    const fulfillment = new Map((batchesByOrder.get(row.order_id) || [])
      .map(item => [item.product_id, item.status]));
    const activeCommittedOrder = Boolean(row.committed_at) && orderSchedulingEligible(order);
    const pendingReceipt = (order.payments || []).some(payment =>
      payment.verificationStatus === 'PENDING' && payment.voidedAt == null);
    const [date, time] = row.slot_key.split('|');
    const [startTime, endTime] = time.split('-');
    return {
      key: row.order_id + '|' + row.timing_key,
      orderId: row.order_id,
      customer: order.buyer?.name || 'Comprador sin nombre',
      whatsapp: whatsAppNumber(order.buyer?.phone),
      date, startTime, endTime,
      needsReschedule: Boolean(row.needs_reschedule),
      membershipUncertain,
      pendingReceipt,
      items: items.map(item => {
        const product = catalogById.get(item.productId);
        const payment = funding.get(item.productId);
        const status = fulfillment.get(normalizeProductId(item.productId)) || null;
        // A mixed line with no funds assigned has no reliable individual balance.
        const paymentUncertain = !payment || payment.reviewRequired ||
          (payment.source === 'EXPLICIT_ALLOCATION' && !payment.handoverEligible && payment.fundedPYG === 0);
        return {
          number: item.itemNumber ?? null,
          title: item.title || product?.title || 'Artículo sin descripción',
          description: item.description || product?.description || '',
          quantity: item.quantity ?? null,
          photo: productPhoto(item.image, origin) || productPhoto(product?.images?.[0], origin),
          fulfillment: status,
          verifiedPYG: paymentUncertain ? null : payment.fundedPYG,
          duePYG: paymentUncertain ? null : Math.max(0, payment.collectionRequiredPYG - payment.fundedPYG),
          deliveryUncertain: status !== 'DELIVERED' && (membershipUncertain || !activeCommittedOrder ||
            !['OPEN', 'PREPARED'].includes(status) || paymentUncertain || !Number.isInteger(item.quantity) || item.quantity < 1),
        };
      }),
    };
  });
  return { timezone: PICKUP_RULES.timezone, refreshedAt: new Date().toISOString(), appointments };
}
