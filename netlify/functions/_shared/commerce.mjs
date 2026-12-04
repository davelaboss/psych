import { catalogBatchProducts } from './volume2-public.mjs';
import { applyReviewDisposition, isReviewArchived, reviewDisposition, withItem031Availability } from './review-dispositions.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { getStore } from '@netlify/blobs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { liquidationPrice, newPurchaseTerms, withCartPricing } from './liquidation.mjs';
import { withPublicPurchaseAvailability } from './purchase-eligibility.mjs';
import { applyOwnerWithdrawal } from './owner-withdrawal.mjs';
import { ownerRetentionProduct, isOwnerRetainedOrder } from './owner-retention-core.mjs';
import { dispatchSellerNotificationsSafely } from './seller-notifications.mjs';

export const SALES_OPEN_AT =
  Date.parse('2026-10-01T00:00:00-03:00');

export const SALES_CLOSE_AT =
  Date.parse('2026-12-01T00:00:00-03:00');

export const PICKUP_RULES = Object.freeze({
  timezone: 'America/Asuncion',

  defaultCapacityPerWindow: 4,
  normalPickup: Object.freeze({ startDate: '2026-12-06', endDate: '2026-12-12' }),

  mainPickup: {
    startDate: '2026-10-01',
    endDate: '2026-12-12',

    monday: [
      ['08:00', '20:00'],
    ],

    tuesday: [
      ['08:00', '12:00'],
      ['13:00', '16:00'],
    ],

    wednesday: [
      ['08:00', '20:00'],
    ],

    thursday: [
      ['08:00', '20:00'],
    ],

    friday: [
      ['08:00', '20:00'],
    ],

    saturday: [
      ['14:00', '17:00'],
    ],

    sunday: [
      ['08:00', '20:00'],
    ],
  },

  exceptions: {
    '2026-12-01': [['08:00', '20:00']],
    '2026-12-05': [['08:00', '20:00']],
    '2026-12-08': [['08:00', '20:00']],
    '2026-12-12': [['08:00', '20:00']],
  },

  delayedFinalPayment: {
    startDate: '2026-12-01',
    endDate: '2026-12-08',
  },

  delayedPickup: {
    startDate: '2026-12-09',
    endDate: '2026-12-12',
    mode: 'OPEN_DAY',
  },
});


function ordersStore() {
  return getStore({
    name: 'mudanza-orders',
    consistency: 'strong',
  });
}


function productOverrideStore() {
  return getStore({
    name: 'mudanza-product-overrides',
    consistency: 'strong',
  });
}


export function productMediaStore() {
  return getStore({
    name: 'mudanza-product-media',
    consistency: 'strong',
  });
}


export async function getProductOverride(productId) {
  return productOverrideStore().get(
    `product:${productId}`,
    {
      type: 'json',
      consistency: 'strong',
    }
  );
}


export async function saveProductOverride(productId, override) {
  const saved = {
    ...override,
    productId,
    updatedAt: Date.now(),
  };

  await productOverrideStore().setJSON(
    `product:${productId}`,
    saved
  );

  return saved;
}


export async function listProductOverrides(dependencies = {}) {
  const store = dependencies.store || productOverrideStore();
  const result = await store.list({
    prefix: 'product:',
  });

  const blobs = result.blobs || [];
  const overrides = new Array(blobs.length);
  let nextIndex = 0;

  // Bound network pressure while retaining list order, including duplicate IDs.
  await Promise.all(Array.from({ length: Math.min(8, blobs.length) }, async () => {
    while (nextIndex < blobs.length) {
      const index = nextIndex++;
      overrides[index] = await store.get(blobs[index].key, {
        type: 'json',
        consistency: 'strong',
      });
    }
  }));

  return overrides.filter(Boolean);
}


function applyProductOverride(product, override) {
  if (!override) {
    return product;
  }

  const next = {
    ...product,
    ...(override.publicFields || {}),
  };

  if (
    Object.prototype.hasOwnProperty.call(
      override,
      'images'
    )
  ) {
    next.images = Array.isArray(override.images)
      ? override.images
      : [];
  }

  return next;
}


export function receiptStore() {
  return getStore({
    name: 'mudanza-receipts',
    consistency: 'strong',
  });
}


export function jsonResponse(data, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      'cache-control': 'no-store',
    },
  });
}


export function randomAccessToken() {
  return randomBytes(32).toString('base64url');
}

export function cartSessionIdFromRequest(request) {
  const cookie = request.headers.get('cookie') || '';
  const value = cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('psych_cart_session='))?.slice('psych_cart_session='.length);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value || '') ? value : null;
}


export function hashAccessToken(token) {
  return createHash('sha256')
    .update(String(token || ''))
    .digest('hex');
}


export function makeOrderId() {
  const suffix = randomBytes(4)
    .toString('hex')
    .toUpperCase();

  return `VM-2026-${suffix}`;
}


export function bankInstructions() {
  const bankName =
    process.env.BANK_NAME || '';

  const accountName =
    process.env.BANK_ACCOUNT_NAME || '';

  const accountNumber =
    process.env.BANK_ACCOUNT_NUMBER || '';

  const identification =
    process.env.BANK_IDENTIFICATION || '';

  const currency =
    process.env.BANK_CURRENCY || '';

  const alias =
    process.env.BANK_ALIAS || '';

  const configured =
    Boolean(
      bankName &&
      accountName &&
      accountNumber
    );

  return {
    configured,
    bankName,
    accountName,
    accountNumber,
    identification,
    currency,
    alias,
  };
}


export function isLocalRequest(request) {
  const hostname =
    new URL(request.url).hostname;

  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1'
  );
}


export function salesAreOpen(request) {
  if (isLocalRequest(request)) {
    return true;
  }

  const now = Date.now();

  return (
    now >= SALES_OPEN_AT &&
    now < SALES_CLOSE_AT
  );
}


function parseEmbeddedCatalog(html) {
  const marker = '\\"products\\":[';
  const markerIndex = html.indexOf(marker);

  if (markerIndex === -1) {
    throw new Error(
      'No se encontró el inventario del sitio.'
    );
  }

  const start =
    markerIndex + marker.length - 1;

  let depth = 0;
  let end = -1;
  let inString = false;

  for (let i = start; i < html.length; i += 1) {
    if (
      html[i] === '\\' &&
      html[i + 1] === '"'
    ) {
      inString = !inString;
      i += 1;
      continue;
    }

    if (inString) {
      continue;
    }

    if (html[i] === '[') {
      depth += 1;
    }

    if (html[i] === ']') {
      depth -= 1;

      if (depth === 0) {
        end = i;
        break;
      }
    }
  }

  if (end === -1) {
    throw new Error(
      'El inventario embebido está incompleto.'
    );
  }

  const escapedJson =
    html.slice(start, end + 1);

  const normalizedJson =
    escapedJson.replace(/\\"/g, '"');

  const products =
    JSON.parse(normalizedJson);

  if (!Array.isArray(products)) {
    throw new Error(
      'El inventario no tiene el formato esperado.'
    );
  }

  return products;
}


export async function loadBaseCatalog(origin, { catalogRoot = '.' } = {}) {
  // Netlify bundles this same committed storefront source via included_files.
  // Keep the origin argument for existing consumers; no HTTP lookup is needed.
  const html = await readFile(path.join(catalogRoot, 'index.html'), 'utf8');

  const staticProducts =
    parseEmbeddedCatalog(html);

  const merchandisingProducts =
    catalogBatchProducts();

  const byId = new Map();

  for (const product of [
    ...staticProducts,
    ...merchandisingProducts,
  ]) {
    if (product?.id) {
      byId.set(product.id, product);
    }
  }

  return [...byId.values()]
    .filter(
      (product) =>
        product.status !== 'UNLISTED' && !isReviewArchived(product)
    )
    .sort(
      (a, b) =>
        Number(a.itemNumber) -
        Number(b.itemNumber)
    );
}


export async function loadCatalog(origin, dependencies = {}) {
  // These reads have no ordering dependency. Dynamic state is fresh per call.
  const [products, overrides, committedInventory] = await Promise.all([
    (dependencies.loadBaseCatalog || loadBaseCatalog)(origin),
    (dependencies.listProductOverrides || listProductOverrides)(),
    (dependencies.readCommittedInventory || readCommittedInventory)(),
  ]);

  const overrideById =
    new Map(
      overrides.map(
        (override) => [
          override.productId,
          override,
        ]
      )
    );

  return products
    .filter(product => !isReviewArchived(product))
    .map(
      (product) => {
        const rawSource = applyProductOverride(
          product,
          overrideById.get(product.id)
        );
        const inventory = committedInventory.get(product.id);
        if (reviewDisposition(product)?.disposition === 'REGALADO' && Number(inventory?.committed_quantity) > 0) {
          return { ...rawSource, status: 'NEEDS_REVIEW', quantityRemaining: 0 };
        }
        const source = applyReviewDisposition(rawSource);
        // The additional plant is separate from the paid unit confirmed by David.
        // Fail closed if its operational row is missing or not yet reconciled.
        if (source.id === 'real-20260828-31' && source.itemNumber === 31 &&
            (!inventory || Number(inventory.committed_quantity) < 1 || Number(inventory.capacity) < 2)) {
          return withItem031Availability({ ...source, status: 'NEEDS_REVIEW', quantityRemaining: 0 });
        }
        if (!inventory) return source;
        const remaining = Math.max(0,
          Math.min(source.id === 'real-20260828-31' && source.itemNumber === 31
            ? 2 : Number(source.quantityRemaining ?? source.quantityTotal ?? 1), inventory.capacity)
            - inventory.committed_quantity);
        return withItem031Availability(applyReviewDisposition({
          ...source,
          description: inventory.committed_quantity > 0 && typeof source.description === 'string'
            ? source.description.replace(/\bHay \d+ unidades disponibles\b/i,
              remaining > 0 ? `Hay ${remaining} unidades disponibles` : 'No quedan unidades disponibles')
            : source.description,
          quantityRemaining: remaining,
          quantitySold: Math.max(Number(source.quantitySold || 0),
            Number(source.quantityTotal ?? 1) - remaining),
          status: source.status === 'AVAILABLE' && remaining === 0 ? 'SOLD' : source.status,
        }));
      }
    )
    .map(product => applyOwnerWithdrawal(product, committedInventory.get(product.id)))
    .map(product => ownerRetentionProduct(product, committedInventory.get(product.id)))
    .map(correctItem054058DefectNote)
    .sort(
      (a, b) =>
        Number(a.itemNumber) -
        Number(b.itemNumber)
    );
}


function publicStatus(product) {
  return String(product?.status || '').trim().toUpperCase();
}


export function projectPublicCatalog(products, deliveryRows, requestedSlug = '') {
  const deliveryByProduct = new Map();

  for (const row of Array.isArray(deliveryRows) ? deliveryRows : []) {
    const productId = String(row?.product_id ?? row?.productId ?? '').trim();
    if (!productId) continue;

    const state = deliveryByProduct.get(productId) || {
      activeLines: 0,
      memberships: 0,
      allDelivered: true,
      ambiguousQuantity: false,
    };
    const quantity = Number(row?.quantity);
    const hasMembership = Boolean(row?.fulfillment_batch_id ?? row?.fulfillmentBatchId);
    const batchStatus = String(row?.batch_status ?? row?.batchStatus ?? '').toUpperCase();
    const mergedIntoBatchId = row?.merged_into_batch_id ?? row?.mergedIntoBatchId ?? null;

    state.activeLines += 1;
    if (hasMembership) state.memberships += 1;
    if (!Number.isFinite(quantity) || quantity !== 1) state.ambiguousQuantity = true;
    if (!hasMembership || mergedIntoBatchId || batchStatus !== 'DELIVERED') {
      state.allDelivered = false;
    }
    deliveryByProduct.set(productId, state);
  }

  const visible = [];
  const hiddenDelivered = [];

  for (const product of Array.isArray(products) ? products : []) {
    if (['UNLISTED', 'NEEDS_REVIEW'].includes(publicStatus(product))) continue;

    const remaining = Number(product?.quantityRemaining ?? 0);
    const delivery = deliveryByProduct.get(String(product?.id || ''));
    const hideAsDelivered = remaining <= 0 &&
      delivery?.activeLines > 0 &&
      delivery.memberships === delivery.activeLines &&
      delivery.allDelivered &&
      !delivery.ambiguousQuantity;

    if (hideAsDelivered) hiddenDelivered.push(product);
    else visible.push(product);
  }

  const slug = String(requestedSlug || '').trim();
  const deliveredProduct = slug
    ? hiddenDelivered.find(product => product?.slug === slug)
    : null;

  return {
    products: visible,
    deliveredProduct: deliveredProduct ? {
      id: deliveredProduct.id,
      slug: deliveredProduct.slug,
      title: deliveredProduct.title,
      itemNumber: deliveredProduct.itemNumber,
      category: deliveredProduct.category,
    } : null,
  };
}


export async function loadSaleCatalog(origin, options = {}, dependencies = {}) {
  const [products, state] = await Promise.all([
    (dependencies.loadCatalog || loadCatalog)(origin),
    (dependencies.readSalePricingState || readSalePricingState)(options.cartSessionId || null),
  ]);
  return products.map(product => withPublicPurchaseAvailability(state.cartPrices.has(product.id)
    ? withCartPricing(product, state.cartPrices.get(product.id))
    : liquidationPrice(newPurchaseTerms(product), state.inventory.get(product.id), dependencies.enabled),
    state.inventory.get(product.id)));
}

export async function loadPublicCatalog(origin, options = {}, dependencies = {}) {
  const loadAuthoritativeCatalog = dependencies.loadCatalog || ((origin) => loadSaleCatalog(origin, options));
  const readDeliveryRows = dependencies.readFulfillmentDeliveryRows || readFulfillmentDeliveryRows;
  const [products, deliveryRows] = await Promise.all([
    loadAuthoritativeCatalog(origin),
    readDeliveryRows(),
  ]);
  return projectPublicCatalog(products, deliveryRows, options.requestedSlug);
}


const ITEM_058_FREEZER_DEFECT_NOTE =
  'Desgaste por uso normal con detalles. Burlete superior con pequeño corte que no afecta el sellado. Compartimiento inferior con reparación de una grieta.';


function correctItem054058DefectNote(product) {
  if (
    Number(product?.itemNumber) === 54 &&
    product.knownDefects === ITEM_058_FREEZER_DEFECT_NOTE
  ) {
    return {
      ...product,
      knownDefects: '',
    };
  }

  if (
    Number(product?.itemNumber) === 58 &&
    !product.knownDefects
  ) {
    return {
      ...product,
      knownDefects: ITEM_058_FREEZER_DEFECT_NOTE,
    };
  }

  return product;
}

export {
  claimCartLease, updateCartLease, releaseCartLease, getCartLeaseStatus,
  transitionCartLeaseToOrder, getCartCheckoutAttempt, recordOrderReceipt,
  commitInventoryHold, confirmOrderPayment, updateProductCapacity, cancelOrder,
  customerCancelOrder,
  refreshOrderReservation,
} from './inventory-database.mjs';
import {
  getOrderSnapshot,
  listOrderSnapshots,
  readCommittedInventory,
  readFulfillmentDeliveryRows,
  readSalePricingState,
} from './inventory-database.mjs';
import { recoverOrderBlob, readRecoverableOrder } from './order-recovery.mjs';
import { publicPayments, withPaymentState } from './order-payments.mjs';
import { deriveOrderFulfillmentParts } from './order-fulfillments.mjs';

export async function writeNewOrder(order) {
  try {
    const recovered = await recoverOrderBlob(order.id);
    if (!recovered) throw new Error('No encontramos la reserva del pedido.');
    await dispatchSellerNotificationsSafely();
    return withPaymentState(recovered);
  } catch (error) {
    const failure = new Error('El pedido quedó reservado y se puede recuperar reintentando la compra.');
    failure.status = 503;
    throw failure;
  }
}

export async function getOrder(orderId) { return withPaymentState(await readRecoverableOrder(orderId)); }

export async function getAuthorizedOrder(
  orderId,
  accessToken,
  { readOnly = false } = {}
) {
  const order =
    readOnly ? await getOrderSnapshot(orderId) : await getOrder(orderId);

  if (!order) {
    return null;
  }

  if (
    order.accessTokenHash !==
    hashAccessToken(accessToken)
  ) {
    return null;
  }

  return order;
}


export function publicOrder(order) {
  order = withPaymentState(order);
  return {
    id: order.id,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,

    status: order.status,
    ...(isOwnerRetainedOrder(order) ? { ownerRetention: {kind:order.ownerRetention.kind,
      correctionId:order.ownerRetention.correctionId,recordedAt:order.ownerRetention.recordedAt} } : {}),
    cancelledBy: order.cancelledBy || null,

    buyer: {
      name: order.buyer.name,
      phone: order.buyer.phone,
      email: order.buyer.email || '',
    },

    items: order.items,
    fulfillments: deriveOrderFulfillmentParts(order),

    totals: order.totals,
    grossOrderTotalPYG: order.grossOrderTotalPYG,
    paidAmountPYG: order.paidAmountPYG,
    refundedAmountPYG: order.refundedAmountPYG,
    adjustedOrderTotalPYG: order.adjustedOrderTotalPYG,
    netReceivedPYG: order.netReceivedPYG,
    remainingBalancePYG: order.remainingBalancePYG,
    payments: publicPayments(order),

    holdExpiresAt:
      order.holdExpiresAt || null,

    reservationState:
      order.reservationState || null,

    reservationRenewed:
      Boolean(order.reservationRenewed),

    reservationRenewedAt:
      order.reservationRenewedAt || null,

    receipt: order.receipt
      ? {
          fileName:
            order.receipt.fileName,

          contentType:
            order.receipt.contentType,

          uploadedAt:
            order.receipt.uploadedAt,
        }
      : null,

    pickup: order.pickup || null,

    bank: bankInstructions(),
  };
}

export { adminAuthorized } from './admin-sessions.mjs';

export async function listOrders() {
  const store = ordersStore();

  const result = await store.list();

  const orders = [];

  for (const blob of result.blobs) {
    const order = await store.get(
      blob.key,
      {
        type: 'json',
        consistency: 'strong',
      }
    );

    if (order) {
      orders.push(order);
    }
  }

  const snapshots = await listOrderSnapshots();
  const byId = new Map(orders.map(order => [order.id, order]));
  for (const snapshot of snapshots) byId.set(snapshot.id, snapshot);
  orders.splice(0, orders.length, ...[...byId.values()].map(withPaymentState));

  orders.sort(
    (a, b) =>
      Number(b.createdAt || 0) -
      Number(a.createdAt || 0)
  );

  return orders;
}
