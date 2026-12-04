import { requirePickupWrites } from './_shared/pickup-write-control.mjs';
import { adminAuthorized, jsonResponse, PICKUP_RULES } from './_shared/commerce.mjs';
import { changePickup, listUpcomingPickups, pickupFulfillments } from './_shared/pickup.mjs';
import { getOrderSnapshot } from './_shared/inventory-database.mjs';
import { dispatchSellerNotificationsSafely } from './_shared/seller-notifications.mjs';
import { readItemPaymentDecisions } from './_shared/item-payment-decisions.mjs';
import { changeCoordinatedPickup, ownerPickupEditor } from './_shared/coordinated-pickup.mjs';

export default async function handler(request) {
  if (!await adminAuthorized(request)) return jsonResponse({ error: 'Acceso no autorizado.' }, 401);
  if (!['GET', 'POST'].includes(request.method)) return jsonResponse({ error: 'Método no permitido.' }, 405);
  try {
    const params = request.method === 'GET' ? new URL(request.url).searchParams : await request.json();
    const orderId = String(params.get?.('id') ?? params.orderId ?? '').trim();
    if (!orderId && request.method === 'GET') return jsonResponse({ ok: true, upcoming: await listUpcomingPickups() });
    if (request.method === 'POST') await requirePickupWrites();
    const order = await getOrderSnapshot(orderId);
    if (!order) return jsonResponse({ error: 'Pedido no encontrado.' }, 404);
    let coordinated = null;
    if (request.method === 'POST') {
      if (params.action === 'coordinate') {
        coordinated = await changeCoordinatedPickup({ orderId, id: params.id, slotKey: params.slotKey,
          selections: params.selections, revisions: params.revisions, actor: 'ADMIN' });
      } else {
        const timingKey = String(params.timingKey || '').trim();
        if (!timingKey) return jsonResponse({ error: 'Falta el tipo de retiro.' }, 400);
        await changePickup({ orderId, timingKey, slotKey: params.slotKey || null, actor: 'ADMIN',
          itemIds: params.itemIds, expectedRevision: params.expectedRevision });
      }
      await dispatchSellerNotificationsSafely();
    }
    return jsonResponse({ ok: true, normalWindow: PICKUP_RULES.normalPickup, fulfillments: await pickupFulfillments(order),
      decisions: await readItemPaymentDecisions(orderId), editor: await ownerPickupEditor(orderId), coordinated });
  } catch (error) {
    if (!error.status) console.error('Admin pickup failed', { code: error.code || 'unknown' });
    return jsonResponse({ error: error.status ? error.message : 'No se pudo actualizar el retiro.' }, error.status || 500);
  }
}
