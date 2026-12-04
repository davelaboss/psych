import { database, inventoryTransaction, snapshotWithReservation } from './inventory-database.mjs';
import { PICKUP_RULES } from './commerce.mjs';
import { deriveOrderFulfillmentParts, orderSchedulingEligible } from './order-fulfillments.mjs';
import { readItemPaymentDecisions } from './item-payment-decisions.mjs';
import { pickupWritesPaused, requirePickupWrites } from './pickup-write-control.mjs';
import { queueOrderNotifications } from './seller-notifications.mjs';
import { validPickupDate } from './pickup-calendar.mjs';
import { activeOrderSql, appointmentJson, availablePickupSlots, normalPickupSlotKeys } from './pickup.mjs';
import { normalizeProductId } from './fulfillment-batches-core.mjs';
import { appointmentItems, coordinationPrefix, isCoordinatedPickup, pickupTime, pickupVisitSql, readDeliveredPickupItems } from './pickup-appointment.mjs';

const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const idPattern = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const serverCalendarLock = 'coordinated-appointments';
const scheduled = "status='SCHEDULED'";
const isDelivered = (ids, itemId) => ids.has(normalizeProductId(itemId));
const outstandingItems = (order, delivered) => (order.items || []).filter(item => !isDelivered(delivered, item.productId));

function eligibleForCustomerCoordination(parts, items, existingVisit) {
  if (!items.length) return false;
  const pendingIds = new Set(items.map(item => item.productId));
  const pendingParts = parts.filter(part => part.itemIds.some(id => pendingIds.has(id)));
  const pendingAreFunded = pendingParts.every(part => part.itemIds.every(id => !pendingIds.has(id) || part.schedulableItemIds.includes(id)));
  return pendingAreFunded && (pendingParts.length > 1 || Boolean(existingVisit));
}

function validateSlot(slot) {
  const [date, time, extra] = typeof slot === 'string' ? slot.split('|') : [];
  const [start, end, extraTime] = time?.split('-') || [];
  if (!validPickupDate(date) || date.startsWith('0000') || !timePattern.test(start) ||
      !(timePattern.test(end) || end === '24:00') || start >= end || extra !== undefined || extraTime !== undefined) {
    throw fail('Indicá una fecha válida y un horario de inicio y fin en hora de Paraguay.', 400);
  }
}

function activeRevisions(rows) {
  return Object.fromEntries(rows.map(row => [row.timing_key, row.revision]));
}

function sameRevisions(actual, expected) {
  return expected && Object.keys(expected).length === Object.keys(actual).length &&
    Object.entries(actual).every(([key, revision]) => expected[key] === revision);
}

async function lockWindow(client, key) {
  await client.query('INSERT INTO pickup_windows(slot_key) VALUES($1) ON CONFLICT DO NOTHING', [key]);
  await client.query('SELECT slot_key FROM pickup_windows WHERE slot_key=$1 FOR UPDATE', [key]);
}

export async function ownerPickupEditor(orderId, client = database().pool) {
  const { rows } = await client.query(`SELECT c.order_id, c.order_snapshot, c.committed_at, c.expires_at FROM checkout_attempts c
    WHERE c.order_id=$1 OR c.order_id IN (SELECT other.order_id FROM buyer_group_orders anchor
      JOIN buyer_group_orders other USING (buyer_group_id) WHERE anchor.order_id=$1)
      OR c.order_id IN (SELECT member.order_id FROM pickup_appointments anchor JOIN pickup_appointments member USING (timing_key)
        WHERE anchor.order_id=$1 AND anchor.status='SCHEDULED' AND member.status='SCHEDULED' AND anchor.timing_key LIKE 'COORDINATED:%')
    ORDER BY (c.order_id=$1) DESC,c.order_id`, [orderId]);
  const ids = rows.map(row => row.order_id);
  const appointments = (await client.query(`SELECT * FROM pickup_appointments WHERE order_id=ANY($1::text[]) AND ${scheduled}
    ORDER BY slot_key,timing_key`, [ids])).rows;
  const delivered = await readDeliveredPickupItems(client, ids);
  return { writesPaused: await pickupWritesPaused(), orders: rows.map(row => {
    const order = snapshotWithReservation(row);
    const own = appointments.filter(appointment => appointment.order_id === row.order_id);
    return { orderId: row.order_id, revisions: activeRevisions(own),
      appointments: own.map(appointment => ({ ...appointmentJson(appointment),
        itemIds: appointmentItems(order, appointment.timing_key, appointment.item_ids).map(item => item.productId) })),
      items: (order.items || []).map(item => ({ productId: item.productId, itemNumber: item.itemNumber,
        title: item.title, quantity: item.quantity, saleMode: item.saleMode,
        delivered: isDelivered(delivered.get(row.order_id), item.productId), window: PICKUP_RULES.normalPickup,
        originalStart: item.pickupWindowStart || item.pickupAvailableDate || null, originalEnd: item.pickupWindowEnd || null })) };
  }) };
}

export async function customerCoordinatedPickup(orderId, client = database().pool) {
  const row = (await client.query('SELECT * FROM checkout_attempts WHERE order_id=$1', [orderId])).rows[0];
  if (!row) return { appointments: [], option: null };
  const order = snapshotWithReservation(row);
  const rows = (await client.query(`SELECT * FROM pickup_appointments WHERE order_id=$1 AND ${scheduled} ORDER BY slot_key,timing_key`, [orderId])).rows;
  const coordinated = rows.filter(appointment => isCoordinatedPickup(appointment.timing_key));
  const appointments = coordinated.map(appointment => ({ ...appointmentJson(appointment),
    items: appointmentItems(order, appointment.timing_key, appointment.item_ids).map(item => ({
      itemNumber: item.itemNumber, title: item.title, pickupWindowStart: item.pickupWindowStart, pickupWindowEnd: item.pickupWindowEnd,
    })) }));
  const decisions = await readItemPaymentDecisions(orderId, client);
  const parts = deriveOrderFulfillmentParts(order, decisions);
  const customerAppointment = coordinated.find(appointment => appointment.changed_by === 'CUSTOMER');
  const delivered = (await readDeliveredPickupItems(client, [orderId])).get(orderId);
  const remaining = outstandingItems(order, delivered);
  const eligible = eligibleForCustomerCoordination(parts, remaining, customerAppointment) &&
    coordinated.every(appointment => appointment.changed_by === 'CUSTOMER');
  const remainingIds = new Set(remaining.map(item => item.productId));
  const replacedKeys = rows.filter(row => {
    if (row === customerAppointment) return true;
    const members = appointmentItems(order, row.timing_key, row.item_ids);
    return members.length && members.every(item => remainingIds.has(item.productId));
  }).map(row => row.timing_key);
  const option = eligible && !await pickupWritesPaused() ? {
    appointment: appointmentJson(customerAppointment), revisions: activeRevisions(rows),
    slots: await availablePickupSlots(normalPickupSlotKeys(remaining), orderId, replacedKeys,
      appointmentJson(customerAppointment)),
  } : null;
  return { appointments, option };
}

export async function changeCoordinatedPickup({ orderId, id, slotKey, selections, revisions, actor }, dependencies = {}) {
  if (!['ADMIN', 'CUSTOMER'].includes(actor)) throw fail('Acceso no autorizado.', 401);
  if (typeof id !== 'string' || !idPattern.test(id)) throw fail('Identificador de retiro inválido.', 400);
  const owner = actor === 'ADMIN';
  if (slotKey !== null || !owner) validateSlot(slotKey);
  const requested = new Map();
  if (owner && slotKey !== null) {
    if (!Array.isArray(selections) || !selections.length) throw fail('Seleccioná los artículos para el retiro.', 400);
    for (const selection of selections) {
      const { orderId: selectedId, itemIds } = selection || {};
      if (typeof selectedId !== 'string' || !selectedId || requested.has(selectedId) ||
          !Array.isArray(itemIds) || !itemIds.length || new Set(itemIds).size !== itemIds.length ||
          itemIds.some(itemId => typeof itemId !== 'string' || !itemId)) throw fail('La selección de artículos no es válida.', 400);
      requested.set(selectedId, itemIds);
    }
  }
  const timingKey = coordinationPrefix + id.toLowerCase();
  const run = dependencies.transaction ?? inventoryTransaction;
  const notify = dependencies.queueNotifications ?? queueOrderNotifications;
  return run(async client => {
    await requirePickupWrites(client, { lock: true });
    // Serialize membership discovery across concurrent coordinated edits. Normal
    // per-order actions share the checkout locks and then the sorted date locks.
    await lockWindow(client, serverCalendarLock);
    const previous = (await client.query(`SELECT order_id,changed_by FROM pickup_appointments
      WHERE timing_key=$1 AND ${scheduled}`, [timingKey])).rows;
    if (previous.length && (!previous.some(row => row.order_id === orderId) ||
        (!owner && (previous.length > 1 || previous[0].changed_by !== 'CUSTOMER')))) {
      throw fail('Este retiro está gestionado por el propietario o no pertenece al pedido.');
    }
    if (!previous.length && slotKey === null) throw fail('El retiro ya no está agendado.');
    if (!previous.length && (await client.query('SELECT 1 FROM pickup_appointments WHERE timing_key=$1 LIMIT 1', [timingKey])).rows.length) {
      throw fail('Ese retiro fue cancelado. Actualizá la página antes de crear otro.');
    }
    if (owner && !previous.length && !requested.has(orderId)) throw fail('Incluí artículos del pedido abierto para crear el retiro.');
    const ids = [...new Set([orderId, ...requested.keys(), ...previous.map(row => row.order_id)])].sort();
    const orderRows = (await client.query(`SELECT * FROM checkout_attempts WHERE order_id=ANY($1::text[]) ORDER BY order_id FOR UPDATE`, [ids])).rows;
    if (orderRows.length !== ids.length) throw fail('Pedido no encontrado.', 404);
    if (requested.size > 1 || requested.size && !requested.has(orderId)) {
      const membershipIds = [...new Set([orderId, ...requested.keys()])];
      const memberships = (await client.query(`SELECT buyer_group_id FROM buyer_group_orders
        WHERE order_id=ANY($1::text[]) ORDER BY order_id FOR SHARE`, [membershipIds])).rows;
      if (memberships.length !== membershipIds.length || new Set(memberships.map(row => row.buyer_group_id)).size !== 1) {
        throw fail('Los pedidos seleccionados deben pertenecer al mismo comprador en Admin.');
      }
    }
    const orders = new Map(orderRows.map(row => [row.order_id, snapshotWithReservation(row)]));
    const delivered = slotKey !== null ? await readDeliveredPickupItems(client, ids, { lock: true }) : new Map();
    if (!owner) {
      const remaining = outstandingItems(orders.get(orderId), delivered.get(orderId));
      if (!remaining.length) throw fail('El pedido no tiene artículos pendientes de retiro.');
      requested.set(orderId, remaining.map(item => item.productId));
    }
    const items = [];
    let customerEligible = true;
    for (const [selectedId, itemIds] of requested) {
      const order = orders.get(selectedId);
      const selected = (order.items || []).filter(item => itemIds.includes(item.productId));
      if (!itemIds.length || selected.length !== itemIds.length) throw fail('Seleccioná únicamente artículos que pertenecen a cada pedido.');
      const decisions = await readItemPaymentDecisions(selectedId, client);
      const parts = deriveOrderFulfillmentParts(order, decisions);
      if (owner) {
        const allowed = new Set(parts.flatMap(part => part.schedulableItemIds));
        customerEligible &&= itemIds.every(itemId => allowed.has(itemId) && !isDelivered(delivered.get(selectedId), itemId));
      } else {
        customerEligible = eligibleForCustomerCoordination(parts, selected, previous.length > 0);
      }
      items.push(...selected);
    }
    const existing = (await client.query(`SELECT * FROM pickup_appointments
      WHERE order_id=ANY($1::text[]) AND ${scheduled} ORDER BY order_id,timing_key FOR UPDATE`, [ids])).rows;
    const current = existing.filter(row => row.timing_key === timingKey);
    const sameItems = (a, b) => a?.length === b?.length && a?.every(item => b.includes(item));
    if (slotKey !== null && current.length === requested.size && current.every(row =>
      pickupTime(row.slot_key) === slotKey && sameItems(row.item_ids, requested.get(row.order_id)) && row.changed_by === actor)) {
      return { timingKey, ownerException: current[0].slot_key.endsWith('|OWNER_EXCEPTION') };
    }
    for (const selectedId of ids) {
      if (!sameRevisions(activeRevisions(existing.filter(row => row.order_id === selectedId)), revisions?.[selectedId])) {
        throw fail('Los retiros cambiaron. Actualizá la página antes de guardar.');
      }
    }
    const moveFrom = [];
    for (const row of existing) {
      const chosen = requested.get(row.order_id);
      if (row.timing_key === timingKey || !chosen) continue;
      const membership = appointmentItems(orders.get(row.order_id), row.timing_key, row.item_ids).map(item => item.productId);
      if (!membership.some(item => chosen.includes(item))) continue;
      if (!owner && isCoordinatedPickup(row.timing_key) && row.changed_by === 'ADMIN') {
        throw fail('Algunos artículos ya tienen un retiro gestionado por el propietario.');
      }
      moveFrom.push({ row, remaining: membership.filter(item => !chosen.includes(item)) });
    }
    const days = [...new Set([slotKey, ...current.map(row => row.slot_key), ...moveFrom.map(({ row }) => row.slot_key)]
      .filter(Boolean).map(slot => slot.split('|')[0]))].sort();
    for (const day of days) await lockWindow(client, day);

    let ownerException = false;
    if (slotKey !== null) {
      const replaced = [...current, ...moveFrom.filter(entry => !entry.remaining.length).map(entry => entry.row)];
      // An uncommitted hold can expire while a booking waits for the date lock.
      customerEligible &&= [...requested.keys()].every(id => orderSchedulingEligible(orders.get(id)));
      const regularWindow = normalPickupSlotKeys(items).includes(slotKey);
      const occupied = (await client.query(`SELECT DISTINCT ${pickupVisitSql('a')} AS visit,a.order_id,a.timing_key
        FROM pickup_appointments a JOIN checkout_attempts c USING (order_id)
        WHERE a.status='SCHEDULED' AND (a.timing_key LIKE 'COORDINATED:%' AND a.changed_by='ADMIN' OR ${activeOrderSql('c')})
          AND split_part(a.slot_key,'|',1)=split_part($1,'|',1)
          AND split_part(split_part(a.slot_key,'|',2),'-',1)<split_part(split_part($1,'|',2),'-',2)
          AND split_part(split_part(a.slot_key,'|',2),'-',2)>split_part(split_part($1,'|',2),'-',1)`, [slotKey])).rows;
      const count = new Set(occupied.filter(row => !replaced.some(old => old.order_id === row.order_id && old.timing_key === row.timing_key))
        .map(row => JSON.stringify(row.visit))).size;
      const blocked = (await client.query(`SELECT 1 FROM pickup_blackouts WHERE pickup_date=split_part($1,'|',1)::date
        AND start_time<split_part(split_part($1,'|',2),'-',2)::time
        AND end_time>split_part(split_part($1,'|',2),'-',1)::time LIMIT 1`, [slotKey])).rows.length > 0;
      ownerException = !customerEligible || !regularWindow || blocked || count >= PICKUP_RULES.defaultCapacityPerWindow;
      if (!owner && ownerException) throw fail('Ese horario no está disponible para todos los artículos del pedido.');
    }

    for (const { row, remaining } of [...moveFrom, ...current.filter(row => !requested.has(row.order_id)).map(row => ({ row, remaining: [] }))]) {
      await client.query(`UPDATE pickup_appointments SET item_ids=$3,slot_key=$4,status=$5,
        revision=revision+1,updated_at=clock_timestamp() WHERE order_id=$1 AND timing_key=$2`,
      [row.order_id, row.timing_key, remaining.length ? remaining : row.item_ids, remaining.length ? row.slot_key : null,
        remaining.length ? 'SCHEDULED' : 'CANCELLED']);
    }
    if (slotKey === null) return { timingKey, ownerException: false };
    const storedSlot = ownerException ? slotKey + '|OWNER_EXCEPTION' : slotKey;
    await client.query('INSERT INTO pickup_windows(slot_key) VALUES($1) ON CONFLICT DO NOTHING', [storedSlot]);
    for (const [selectedId, itemIds] of requested) {
      const saved = (await client.query(`INSERT INTO pickup_appointments(order_id,timing_key,slot_key,status,changed_by,item_ids)
        VALUES($1,$2,$3,'SCHEDULED',$4,$5) ON CONFLICT (order_id,timing_key) DO UPDATE
        SET slot_key=EXCLUDED.slot_key,status='SCHEDULED',changed_by=EXCLUDED.changed_by,item_ids=EXCLUDED.item_ids,
        revision=pickup_appointments.revision+1,updated_at=clock_timestamp() RETURNING revision`,
      [selectedId, timingKey, storedSlot, actor, itemIds])).rows[0];
      const old = current.find(row => row.order_id === selectedId) || moveFrom.find(entry => entry.row.order_id === selectedId)?.row;
      // Keep the usual seller notification pair to one pair per visit.
      if (selectedId !== requested.keys().next().value) continue;
      await notify(client, { key: `pickup:${selectedId}:${timingKey}:${saved.revision}`, order: orders.get(selectedId),
        type: old ? 'PICKUP_CHANGED' : 'PICKUP_SCHEDULED', details: { oldSlot: pickupTime(old?.slot_key), slot: slotKey, actor,
          timingKey, appointmentRevision: saved.revision, itemIds,
          timingLabel: ownerException ? 'Excepción autorizada por el propietario' : 'Retiro coordinado' } });
    }
    return { timingKey, ownerException };
  });
}
