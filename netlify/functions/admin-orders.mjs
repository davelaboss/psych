import {
  adminAuthorized,
  jsonResponse,
  listOrders,
} from './_shared/commerce.mjs';
import { database } from './_shared/inventory-database.mjs';
import { normalizeProductId, orderItems } from './_shared/fulfillment-batches-core.mjs';
import { isOwnerRetainedOrder } from './_shared/owner-retention-core.mjs';
import { readDeliveredPickupItems } from './_shared/pickup-appointment.mjs';
import { randomUUID } from 'node:crypto';

export async function adminOrderDeliveries(orders, client) {
  if (!orders.length) return new Map();
  // Listing orders only reads committed Planilla assignments, including historical deliveries.
  const delivered = await readDeliveredPickupItems(client ?? database().pool, orders.map(order => order.id));
  return new Map(orders.map(order => {
    const items = orderItems(order);
    const assigned = delivered.get(order.id);
    const deliveredProductIds = items.map(item => normalizeProductId(item?.productId))
      .filter(productId => productId && assigned.has(productId));
    return [order.id, {
      deliveredProductIds,
      fullyDelivered: items.length > 0 && deliveredProductIds.length === items.length,
    }];
  }));
}


export default async function handler(request) {
  if (!await adminAuthorized(request)) {
    return jsonResponse(
      { error: 'Acceso no autorizado.' },
      401
    );
  }

  if (request.method !== 'GET') {
    return jsonResponse(
      { error: 'Método no permitido.' },
      405
    );
  }

  const orders =
    await listOrders();
  let deliveries;
  try {
    deliveries = await adminOrderDeliveries(orders);
  } catch (error) {
    const errorReference = `PEDIDOS-${randomUUID()}`;
    console.error('ADMIN_ORDERS_DELIVERY_LOOKUP_FAILED', {
      errorReference,
      code: typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : 'UNKNOWN',
    });
    return jsonResponse({
      error: `No se pudo verificar el estado de entrega de los pedidos. Intentá nuevamente. Referencia: ${errorReference}.`,
      code: 'ORDER_DELIVERY_LOOKUP_FAILED',
      errorReference,
    }, 503);
  }

  return jsonResponse({
    ok: true,

    orders: orders.map(
      (order) => ({
        id: order.id,

        createdAt:
          order.createdAt,

        updatedAt:
          order.updatedAt,

        status:
          order.status,

        ...(isOwnerRetainedOrder(order) ? {
          ownerRetention: {
            kind: order.ownerRetention.kind,
            correctionId: order.ownerRetention.correctionId,
          },
        } : {}),

        ...deliveries.get(order.id),
        hasPendingPayment: order.payments.some(payment => payment.verificationStatus === 'PENDING'),

        holdExpiresAt:
          order.holdExpiresAt || null,

        reservationState:
          order.reservationState || null,

        buyer: {
          name:
            order.buyer?.name || '',

          phone:
            order.buyer?.phone || '',

          email:
            order.buyer?.email || '',
        },

        totals:
          order.totals,

        paidAmountPYG:
          order.paidAmountPYG,

        remainingBalancePYG:
          order.remainingBalancePYG,

        itemCount:
          (order.items || []).reduce(
            (sum, item) =>
              sum +
              Number(item.quantity || 0),
            0
          ),

        hasReceipt:
          order.payments.some(payment => Boolean(payment.receipt)),
      })
    ),
  });
}
