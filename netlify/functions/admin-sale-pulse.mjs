import {
  adminAuthorized,
  jsonResponse,
  loadCatalog,
} from './_shared/commerce.mjs';
import { database, readPurchasableInventory, snapshotWithReservation } from './_shared/inventory-database.mjs';
import {isOwnerRetainedOrder} from './_shared/owner-retention-core.mjs';
import { deriveOrderFulfillmentParts, orderSchedulingEligible } from './_shared/order-fulfillments.mjs';
import { isCoordinatedPickup } from './_shared/pickup-appointment.mjs';
import { readCampaignPanel, updateRegularCampaign } from './_shared/regular-campaign.mjs';
import {
  ANALYTICS_RETENTION_DAYS,
  buildSalePulseSnapshot,
  completeMarketingInventory,
  paymentsRequiringAttention,
} from './_shared/sale-pulse.mjs';

function eventRow(row) {
  return {
    occurredAt: row.occurred_at,
    eventType: row.event_type,
    sessionHash: row.anonymous_session_hash,
    productId: row.product_id,
    campaignSource: row.campaign_source,
    category: row.category,
    filters: row.filter_context,
    resultPosition: row.result_position == null ? null : Number(row.result_position),
    resultCount: row.result_count == null ? null : Number(row.result_count),
  };
}

function operationalCounts(orderRows, appointmentRows, fulfillmentRows, decisions = []) {
  const scheduledRows = appointmentRows.filter(row => row.status === 'SCHEDULED');
  const appointments = new Map(scheduledRows.map((row) => [
    `${row.order_id}\0${row.timing_key}`,
    row,
  ]));
  const delivered = new Set(fulfillmentRows
    .filter((row) => row.all_delivered === true)
    .map((row) => `${row.order_id}\0${row.timing_key}`));
  let eligiblePickupsUnscheduled = 0;
  const pendingVisits = new Set();

  for (const row of orderRows) {
    const order = { ...snapshotWithReservation(row), id: row.order_id };
    const active = orderSchedulingEligible(order);
    const coordinated = scheduledRows.filter(appointment => appointment.order_id === order.id &&
      isCoordinatedPickup(appointment.timing_key) && (active || appointment.changed_by === 'ADMIN'));
    if (!active && !coordinated.length) continue;
    for (const part of deriveOrderFulfillmentParts(order, decisions.filter(e => e.order_id === row.order_id))) {
      const key = `${row.order_id}\0${part.timingKey}`;
      if (delivered.has(key)) continue;
      const covered = new Set();
      for (const appointment of coordinated) {
        const members = (appointment.item_ids || []).filter(id => part.itemIds.includes(id));
        if (!members.length) continue;
        pendingVisits.add(appointment.timing_key);
        members.forEach(id => covered.add(id));
      }
      if (active && appointments.has(key)) pendingVisits.add(key);
      else if (active && part.schedulableItemIds.some(id => !covered.has(id))) eligiblePickupsUnscheduled += 1;
    }
  }

  return {
    paymentsRequiringAttention: paymentsRequiringAttention(
      orderRows.map((row) => row.order_snapshot || {})
    ),
    eligiblePickupsUnscheduled,
    scheduledPickupsPending: pendingVisits.size,
  };
}

export async function loadSalePulseSnapshot(origin, dependencies = {}) {
  const query = dependencies.query || ((sql, params) => database().pool.query(sql, params));
  const loadProducts = dependencies.loadProducts || loadCatalog;
  await query(`DELETE FROM sale_analytics_events
    WHERE occurred_at < clock_timestamp() - $1::interval`, [`${ANALYTICS_RETENTION_DAYS} days`]);

  const [trackingResult, eventResult, orderResult, appointmentResult, fulfillmentResult, products, purchasableInventory, decisionResult] = await Promise.all([
    query('SELECT min(occurred_at) AS tracking_started_at FROM sale_analytics_events'),
    query(`SELECT occurred_at,event_type,anonymous_session_hash,product_id,campaign_source,
        category,filter_context,result_position,result_count
      FROM sale_analytics_events
      WHERE occurred_at >= clock_timestamp() - interval '7 days'
      ORDER BY occurred_at,event_id`),
    query(`SELECT order_id,committed_at,expires_at,order_snapshot,
        expires_at IS NOT NULL AND expires_at<=clock_timestamp() AS reservation_expired
      FROM checkout_attempts ORDER BY created_at,order_id`),
    query(`SELECT order_id,timing_key,status,item_ids,changed_by
      FROM pickup_appointments`),
    query(`SELECT membership.order_id,batch.timing_key,
        bool_and(batch.status='DELIVERED') AS all_delivered
      FROM fulfillment_batch_items membership
      JOIN fulfillment_batches batch USING (fulfillment_batch_id)
      WHERE batch.merged_into_batch_id IS NULL
      GROUP BY membership.order_id,batch.timing_key`),
    loadProducts(origin),
    readPurchasableInventory({ query }),
    query('SELECT * FROM item_payment_decisions ORDER BY created_at,id'),
  ]);

  const orderRows = orderResult.rows || [];
  return buildSalePulseSnapshot({
    events: (eventResult.rows || []).map(eventRow),
    products,
    purchasableInventory: completeMarketingInventory(products, purchasableInventory),
    orders: orderRows.filter((row) => row.committed_at && !isOwnerRetainedOrder(row.order_snapshot)).map((row) => ({
      committedAt: row.committed_at,
      items: Array.isArray(row.order_snapshot?.items) ? row.order_snapshot.items : [],
    })),
    operationalCounts: operationalCounts(
      orderRows,
      appointmentResult.rows || [],
      fulfillmentResult.rows || [],
      decisionResult.rows || []
    ),
    trackingStartedAt: trackingResult.rows?.[0]?.tracking_started_at || null,
    generatedAt: Date.now(),
  });
}

export function createAdminSalePulseHandler({
  authorized = adminAuthorized,
  loadSnapshot = loadSalePulseSnapshot,
  loadCampaign = readCampaignPanel,
  updateCampaign = updateRegularCampaign,
} = {}) {
  return async function handler(request) {
    if (!await authorized(request)) {
      return jsonResponse({ error: 'Acceso no autorizado.' }, 401);
    }
    if (!['GET', 'POST'].includes(request.method)) {
      return jsonResponse({ error: 'Método no permitido.' }, 405);
    }
    try {
      const origin = new URL(request.url).origin;
      if (request.method === 'POST') {
        const text = await request.text();
        if (text.length > 4096) return jsonResponse({ error: 'Solicitud demasiado grande.' }, 400);
        let body;
        try { body = JSON.parse(text); } catch { return jsonResponse({ error: 'Solicitud no válida.' }, 400); }
        let snapshot;
        const result = await updateCampaign({ body, loadPacket: async () => {
          snapshot = await loadSnapshot(origin);
          return snapshot.marketingPacket;
        } });
        return jsonResponse({ ok: true, campaign: result.campaign,
          ...(result.packet ? { salePulse: { ...snapshot, marketingPacket: result.packet, regularCampaign: result.campaign } } : {}) });
      }
      const snapshot = await loadSnapshot(origin);
      // A failed campaign read must not disable inventory/analytics or authorize selection.
      try { snapshot.regularCampaign = await loadCampaign(); }
      catch { snapshot.regularCampaign = { status: 'UNAVAILABLE' }; }
      return jsonResponse({
        ok: true,
        salePulse: snapshot,
      });
    } catch (error) {
      return jsonResponse({
        error: error instanceof Error ? error.message : 'No se pudo generar el pulso de venta.',
      }, Number(error?.status || 500));
    }
  };
}

export default createAdminSalePulseHandler();
