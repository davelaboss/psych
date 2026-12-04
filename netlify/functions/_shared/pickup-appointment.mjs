import { timingKeyForItem } from './fulfillment-batches-core.mjs';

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
