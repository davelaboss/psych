import { FULFILLMENT_LOCK, normalizeProductId, timingKeyForItem } from './fulfillment-batches-core.mjs';

export const coordinationPrefix = 'COORDINATED:';
export const isCoordinatedPickup = key => key?.startsWith(coordinationPrefix) === true;
export const pickupTime = slot => slot?.split('|').slice(0, 2).join('|') ?? null;
export const isPickupException = slot => slot?.split('|')[2] === 'OWNER_EXCEPTION';

// Coordinated rows always carry explicit Item membership. Older rows may only
// identify a timing part, so continue resolving those against the order snapshot.
export function appointmentItems(order, timingKey, itemIds) {
  return (order?.items || []).filter(item =>
    (isCoordinatedPickup(timingKey) || timingKeyForItem(item) === timingKey) &&
    (itemIds == null ? !isCoordinatedPickup(timingKey) : itemIds.includes(item.productId)));
}

// A visit can have several order rows. Each uncoordinated row is its own visit.
export const pickupVisitSql = alias => `CASE WHEN ${alias}.timing_key LIKE 'COORDINATED:%'
  THEN ARRAY[${alias}.timing_key] ELSE ARRAY[${alias}.order_id,${alias}.timing_key] END`;

export async function readDeliveredPickupItems(client, orderIds, { lock = false } = {}) {
  if (lock) {
    // Checkout rows are already locked. Do not wait on a delivery operation
    // that may be waiting on those same rows to verify the handover payment.
    const { acquired } = (await client.query('SELECT pg_try_advisory_xact_lock_shared($1) AS acquired', [FULFILLMENT_LOCK])).rows[0];
    if (!acquired) throw Object.assign(new Error('Se está actualizando una entrega. Volvé a intentar.'), { status: 409 });
  }
  // A Planilla membership records delivery for the entire Item line, including
  // its quantity. A partially delivered order can still have other open lines.
  const { rows } = await client.query(`SELECT member.order_id, member.product_id FROM fulfillment_batch_items member
    JOIN fulfillment_batches batch USING (fulfillment_batch_id)
    WHERE member.order_id=ANY($1::text[]) AND batch.merged_into_batch_id IS NULL AND batch.status='DELIVERED'`, [orderIds]);
  const delivered = new Map(orderIds.map(id => [id, new Set()]));
  for (const row of rows) delivered.get(row.order_id).add(normalizeProductId(row.product_id));
  return delivered;
}
