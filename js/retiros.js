const api = '/api/retiros';
const timezone = 'America/Asuncion';
const login = document.querySelector('#retiros-login');
const appointments = document.querySelector('#appointments');

async function request(path, options = {}) {
  const response = await fetch(api + path, {
    cache: 'no-store',
    signal: options.signal || AbortSignal.timeout(15000),
    ...options,
  });
  if (response.status === 401) throw Object.assign(new Error('La sesión venció o la clave es incorrecta.'), { status: 401 });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'No se pudo conectar con Retiros.');
  return data;
}

if (login) {
  login.addEventListener('submit', async event => {
    event.preventDefault();
    const input = login.querySelector('input');
    const button = login.querySelector('button');
    const status = login.querySelector('#login-status');
    button.disabled = true;
    status.textContent = 'Ingresando…';
    try {
      await request('', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: input.value.trim() }),
      });
      input.value = '';
      location.reload();
    } catch (error) {
      status.textContent = error.status === 401 ? 'La clave es incorrecta.' : 'No se pudo ingresar. Intentá nuevamente.';
      button.disabled = false;
      input.focus();
    }
  });
}

const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
const localTime = new Intl.DateTimeFormat('es-PY', {
  timeZone: timezone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const dayLabel = new Intl.DateTimeFormat('es-PY', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
const shortDate = new Intl.DateTimeFormat('es-PY', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const money = new Intl.NumberFormat('es-PY', { style: 'currency', currency: 'PYG', maximumFractionDigits: 0 });
const asDate = date => new Date(date + 'T12:00:00Z');
const offset = (date, days) => new Date(asDate(date).getTime() + days * 86400000).toISOString().slice(0, 10);
const monday = date => offset(date, -((asDate(date).getUTCDay() + 6) % 7));

function element(tag, content = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = content;
  if (className) node.className = className;
  return node;
}

const fulfillmentLabels = {
  OPEN: 'Planilla abierta',
  PREPARED: 'Preparado',
  DELIVERED: 'Entregado',
  LEGACY_FROZEN: 'Planilla histórica',
};

function renderItem(item) {
  const row = element('li', '', 'item');
  const photo = element('div', '', 'product-photo');
  if (item.photo) {
    const image = element('img');
    image.alt = '';
    image.loading = 'lazy';
    image.addEventListener('error', () => photo.replaceChildren(element('span', 'Sin foto')), { once: true });
    image.src = item.photo;
    photo.append(image);
  } else {
    photo.append(element('span', 'Sin foto'));
  }
  const copy = element('div', '', 'item-copy');
  const itemNumber = item.number == null ? '' : 'Item ' + String(item.number).padStart(3, '0') + ' · ';
  copy.append(element('strong', itemNumber + item.title),
    element('p', item.quantity == null ? 'Cantidad sin verificar' : 'Cantidad: ' + item.quantity));
  if (item.description && item.description !== item.title) copy.append(element('p', item.description, 'item-description'));
  copy.append(element('p', fulfillmentLabels[item.fulfillment] || 'Planilla sin verificar', 'fulfillment'));
  if (item.verifiedPYG != null) copy.append(element('p', 'Pago verificado: ' + money.format(item.verifiedPYG)));
  if (item.duePYG > 0) {
    copy.append(element('p', 'Saldo pendiente: ' + money.format(item.duePYG), 'warning'));
  } else if (item.duePYG === 0) {
    copy.append(element('p', 'Sin saldo pendiente'));
  } else {
    copy.append(element('p', 'Pago por artículo: requiere revisión', 'warning'));
  }
  if (item.deliveryUncertain) copy.append(element('p', 'Revisar elegibilidad de entrega', 'warning'));
  row.append(photo, copy);
  return row;
}

function renderAppointment(entry, open) {
  const card = element('details', '', 'appointment');
  card.dataset.key = entry.key;
  card.open = open;
  const summary = element('summary');
  summary.append(element('span', entry.startTime + '–' + entry.endTime, 'slot'),
    element('strong', entry.customer));
  const labels = [];
  if (entry.needsReschedule) labels.push('Necesita reprogramar');
  if (entry.membershipUncertain) labels.push('Artículos por verificar');
  if (labels.length) summary.append(element('span', labels.join(' · '), 'warning'));
  const details = element('div', '', 'appointment-content');
  details.append(element('p', 'Pedido ' + entry.orderId, 'order'));
  if (entry.whatsapp) {
    const link = element('a', 'Abrir WhatsApp', 'whatsapp');
    link.href = 'https://wa.me/' + entry.whatsapp;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    details.append(link);
  }
  if (entry.pendingReceipt) details.append(element('p', 'Comprobante pendiente de verificación en el pedido', 'warning'));
  if (entry.membershipUncertain) {
    details.append(element('p', 'Confirmá los artículos de este turno con David antes de prepararlos.', 'warning'));
  }
  if (entry.items.length) {
    const list = element('ul', '', 'items');
    list.append(...entry.items.map(renderItem));
    details.append(list);
  } else {
    details.append(element('p', 'No hay artículos confirmados para este turno.'));
  }
  card.append(summary, details);
  return card;
}

if (appointments) {
  const grid = document.querySelector('#calendar-grid');
  const status = document.querySelector('#calendar-status');
  const lastUpdated = document.querySelector('#last-updated');
  const period = document.querySelector('#period');
  const views = [...document.querySelectorAll('[data-view]')];
  const steps = { agenda: 28, day: 1, week: 7, four: 28 };
  let selected = localDate.format(new Date());
  let view = 'agenda';
  let data = null;
  let rangeKey;
  let inFlight;
  let lastStarted = -Infinity;
  let signingOut = false;
  let previousFailure = false;

  function range() {
    const start = ['week', 'four'].includes(view) ? monday(selected) : selected;
    return { start, end: offset(start, steps[view]) };
  }

  function render() {
    const { start, end } = range();
    period.textContent = view === 'day' ? dayLabel.format(asDate(selected))
      : shortDate.format(asDate(start)) + ' – ' + shortDate.format(asDate(offset(end, -1)));
    const entries = data?.appointments || [];
    const openCards = new Set([...appointments.querySelectorAll('details[open]')].map(card => card.dataset.key));
    grid.replaceChildren();
    if (view === 'week' || view === 'four') {
      const dates = element('div', '', 'date-grid');
      for (const name of ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do']) dates.append(element('span', name, 'weekday'));
      for (let index = 0; index < steps[view]; index++) {
        const date = offset(start, index);
        const count = entries.filter(entry => entry.date === date).length;
        const button = element('button', String(Number(date.slice(-2))));
        button.type = 'button';
        button.setAttribute('aria-label', dayLabel.format(asDate(date)) + (data ? ', ' + count + ' turnos' : ''));
        button.setAttribute('aria-pressed', String(date === selected));
        if (count) button.append(element('span', String(count), 'count'));
        button.onclick = () => { selected = date; render(); grid.querySelector('[aria-pressed="true"]')?.focus(); };
        dates.append(button);
      }
      grid.append(dates);
    }
    appointments.replaceChildren();
    if (!data) return;
    const dates = view === 'agenda' ? [...new Set(entries.map(entry => entry.date))] : [selected];
    for (const date of dates) {
      appointments.append(element('h2', dayLabel.format(asDate(date))));
      const dayEntries = entries.filter(entry => entry.date === date);
      if (dayEntries.length) {
        appointments.append(...dayEntries.map(entry => renderAppointment(entry, openCards.has(entry.key))));
      } else {
        appointments.append(element('p', 'No hay turnos para este día.', 'empty'));
      }
    }
    if (!dates.length) appointments.append(element('p', 'No hay turnos en este período.', 'empty'));
  }

  function clearCalendar() {
    data = null;
    lastUpdated.textContent = 'Sin actualización';
    render();
  }

  async function refresh({ manual = false } = {}) {
    if (signingOut) return;
    const { start, end } = range();
    const key = start + '/' + end;
    const changedRange = rangeKey !== key;
    if (!changedRange && !manual && (inFlight || Date.now() - lastStarted < 500)) return;
    inFlight?.abort();
    rangeKey = key;
    if (changedRange) {
      previousFailure = false;
      clearCalendar();
    }
    if (!previousFailure) {
      status.textContent = data ? '' : 'Cargando turnos…';
      status.className = '';
    }
    const controller = new AbortController();
    inFlight = controller;
    lastStarted = Date.now();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const result = await request('?start=' + start + '&end=' + end, { signal: controller.signal });
      if (inFlight !== controller) return;
      const changed = !data || JSON.stringify(data.appointments) !== JSON.stringify(result.appointments);
      data = result;
      lastUpdated.textContent = 'Actualizado a las ' + localTime.format(new Date(result.refreshedAt)) + ' · hora de Paraguay';
      previousFailure = false;
      status.textContent = '';
      status.className = '';
      if (changed) render();
    } catch (error) {
      if (inFlight !== controller) return;
      if (error.status === 401) {
        clearCalendar();
        location.reload();
        return;
      }
      previousFailure = true;
      status.textContent = data
        ? 'No se pudo actualizar. Se muestran datos desactualizados.'
        : 'No se pudieron cargar los turnos. Intentá actualizar.';
      status.className = 'warning';
    } finally {
      clearTimeout(timeout);
      if (inFlight === controller) inFlight = null;
    }
  }

  for (const button of views) {
    button.onclick = () => {
      if (view === button.dataset.view) return;
      view = button.dataset.view;
      views.forEach(choice => choice.setAttribute('aria-pressed', String(choice === button)));
      void refresh({ manual: true });
      render();
    };
  }
  document.querySelector('#previous').onclick = () => { selected = offset(selected, -steps[view]); void refresh({ manual: true }); };
  document.querySelector('#next').onclick = () => { selected = offset(selected, steps[view]); void refresh({ manual: true }); };
  document.querySelector('#today').onclick = () => {
    selected = localDate.format(new Date());
    void refresh({ manual: true });
    render();
  };
  document.querySelector('#refresh').onclick = () => { void refresh({ manual: true }); };
  document.querySelector('#logout').onclick = async event => {
    const button = event.currentTarget;
    signingOut = true;
    button.disabled = true;
    inFlight?.abort();
    inFlight = null;
    clearCalendar();
    try {
      await request('', { method: 'DELETE' });
      location.reload();
    } catch {
      signingOut = false;
      button.disabled = false;
      status.textContent = 'No se pudo cerrar la sesión. Intentá nuevamente.';
      status.className = 'warning';
    }
  };

  const refreshVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
  setInterval(refreshVisible, 45000);
  window.addEventListener('focus', refreshVisible);
  document.addEventListener('visibilitychange', refreshVisible);
  window.addEventListener('pagehide', () => {
    inFlight?.abort();
    inFlight = null;
    clearCalendar();
  });
  window.addEventListener('pageshow', event => { if (event.persisted) void refresh({ manual: true }); });
  void refresh();
}
