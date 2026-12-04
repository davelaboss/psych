import { requirePickupWrites } from './_shared/pickup-write-control.mjs';
import { getAuthorizedOrder, jsonResponse, PICKUP_RULES } from './_shared/commerce.mjs';
import { changePickup, pickupFulfillments } from './_shared/pickup.mjs';
import { dispatchSellerNotificationsSafely } from './_shared/seller-notifications.mjs';
import { changeCoordinatedPickup, customerCoordinatedPickup } from './_shared/coordinated-pickup.mjs';

export default async function handler(request) {
  if (!['GET', 'POST'].includes(request.method)) return jsonResponse({ error: 'Método no permitido.' }, 405);
  try {
    const params = request.method === 'GET' ? new URL(request.url).searchParams : await request.json();
    const orderId = String(params.get?.('id') ?? params.orderId ?? '').trim();
    const access = String(params.get?.('access') ?? params.access ?? '').trim();
    if (request.method === 'POST') await requirePickupWrites();
    const order = await getAuthorizedOrder(orderId, access, { readOnly: true });
    if (!order) return jsonResponse({ error: 'No encontramos ese pedido o el enlace privado no es válido.' }, 404);
    if (request.method === 'POST') {
      const slotKey = String(params.slotKey || '');
      if (!slotKey) return jsonResponse({ error: 'Elegí un horario.' }, 400);
      if (params.action === 'coordinate') {
        await changeCoordinatedPickup({ orderId, id: params.id, slotKey,
          revisions: { [orderId]: params.revisions }, actor: 'CUSTOMER' });
      } else {
        const timingKey = String(params.timingKey || '').trim();
        if (!timingKey) return jsonResponse({ error: 'Falta el tipo de retiro.' }, 400);
        await changePickup({ orderId, timingKey, slotKey, actor: 'CUSTOMER',
          itemIds: params.itemIds, expectedRevision: params.expectedRevision });
      }
      await dispatchSellerNotificationsSafely();
    }
    return jsonResponse({ ok: true, normalWindow: PICKUP_RULES.normalPickup, fulfillments: await pickupFulfillments(order), coordinated: await customerCoordinatedPickup(orderId) });
  } catch (error) {
    if (!error.status) console.error('Customer pickup failed', { code: error.code || 'unknown' });
    return jsonResponse({ error: error.status ? error.message : 'No se pudo agendar el retiro.' }, error.status || 500);
  }
}
