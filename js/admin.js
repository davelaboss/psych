const ADMIN_SESSION_KEY = 'mudanza-admin-token';
const ADMIN_COOKIE_SESSION = 'cookie-session';

const ADMIN_STATE = {
  token: '',
  activeTab: 'overview',
  orders: [],
  ordersRequest: null,
  ordersUpdatedAt: null,
  ordersError: '',
  buyerGroups: [],
  fulfillmentBatches: [],
  fulfillmentRequest: null,
  fulfillmentError: false,
  fulfillmentFilter: 'OPEN',
  fulfillmentPreparing: false,
  inventory: [],
  batches: [],
  stats: {},
  orderFilter: 'ACTIVE',
  orderSearch: '',
  inventorySearch: '',
  inventoryBatch: 'ALL',
  inventoryStatus: 'ACTIVE',
  reviewSearch: '',
  pricingSearch: '',
  marketingPacket: null,
  marketingDate: '',
  marketingSlotKey: '',
  marketingLoadedKey: '',
  marketingLoadingKey: '',
  marketingError: '',
  salePulse: null,
  salePulseLoading: false,
  salePulseError: '',
};

window.addEventListener('load', function () {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';

  if (path !== '/admin') {
    return;
  }

  renderAdmin();
});


async function renderAdmin() {
  document.title =
    'Panel vendedor | Venta de Mudanza';

  // Remove the former per-tab plaintext credential. Existing users authenticate
  // once after deployment; only the server's HttpOnly cookie persists afterward.
  sessionStorage.removeItem(ADMIN_SESSION_KEY);
  try {
    await adminFetch('/api/admin/session');
    ADMIN_STATE.token = ADMIN_COOKIE_SESSION;
    await loadAdminDashboard();
  } catch (error) {
    if (error.status === 401) renderAdminLogin();
    else {
      const main = document.querySelector('main');
      main.innerHTML = '<section class="checkout-shell"><p role="alert">No se pudo comprobar la sesión. Intentá nuevamente.</p><button type="button" id="admin-retry-session" class="secondary-action">Reintentar</button></section>';
      document.getElementById('admin-retry-session').addEventListener('click', renderAdmin);
    }
  }
}


function renderAdminLogin() {
  const main =
    document.querySelector('main');

  main.innerHTML = `
    <section class="checkout-shell">
      <div class="page-heading">
        <span class="section-kicker">
          ADMINISTRACIÓN
        </span>

        <h1>
          Acceso vendedor
        </h1>

        <p>
          Ingresá tu clave privada.
        </p>
      </div>

      <form
        id="admin-login"
        class="checkout-card"
        style="max-width:520px"
      >
        <label>
          <span>
            Clave
          </span>

          <input
            type="password"
            name="token"
            required
            autocomplete="current-password"
          >
        </label>

        <label class="admin-editor-checkbox">
          <input type="checkbox" name="rememberMe">
          <span>Mantener sesión iniciada</span>
        </label>
        <p>Hasta 30 días en un dispositivo de confianza. Sin marcar: 12 horas.</p>

        <p
          id="admin-login-error"
          class="form-error"
          hidden
        ></p>

        <button
          class="primary-action"
          type="submit"
        >
          Entrar
        </button>
      </form>
    </section>
  `;

  document
    .getElementById('admin-login')
    .addEventListener(
      'submit',
      async function (event) {
        event.preventDefault();
        const form = event.currentTarget;

        const data =
          new FormData(
            form
          );

        const token =
          String(
            data.get('token') || ''
          );

        const errorBox =
          document.getElementById(
            'admin-login-error'
          );

        try {
          await adminFetch('/api/admin/session', { method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'login', token, rememberMe: data.get('rememberMe') === 'on' }) });
          form.querySelector('[name="token"]').value = '';
          ADMIN_STATE.token = ADMIN_COOKIE_SESSION;

          await loadAdminDashboard();
        } catch (error) {
          errorBox.textContent =
            error instanceof Error
              ? error.message
              : 'No se pudo ingresar.';

          errorBox.hidden = false;
        }
      }
    );
}


async function adminFetch(
  url,
  options = {}
) {
  const headers =
    new Headers(
      options.headers || {}
    );

  if (ADMIN_STATE.token && ADMIN_STATE.token !== ADMIN_COOKIE_SESSION) headers.set('x-admin-token', ADMIN_STATE.token);

  const response =
    await fetch(
      url,
      {
        ...options,
        credentials: 'same-origin',
        headers,
        cache:
          options.cache ||
          'no-store',
      }
    );

  const contentType =
    response.headers.get(
      'content-type'
    ) || '';

  if (
    !contentType.includes(
      'application/json'
    )
  ) {
    if (!response.ok) {
      throw new Error(
        `El servidor devolvió ${response.status}.`
      );
    }

    return response;
  }

  const data =
    await response.json();

  if (!response.ok) {
    throw Object.assign(new Error(
      data.error ||
      'No se pudo completar la operación.'
    ), { status: response.status, code: data.code });
  }

  return data;
}


async function fetchAdminOrders(
  token = ADMIN_STATE.token
) {
  // Existing callers reload after order actions and need a new snapshot.
  // Ordinary tab/button refreshes share pending work in refreshAdminOrders instead.
  while (ADMIN_STATE.ordersRequest?.token === token) {
    await ADMIN_STATE.ordersRequest.promise.catch(() => {});
  }

  const request = { token, promise: null };
  ADMIN_STATE.ordersRequest = request;
  ADMIN_STATE.ordersError = '';
  updateOrdersRefreshStatus();

  request.promise = (async () => {
    try {
      const response = await fetch('/api/admin/orders', {
        headers: token && token !== ADMIN_COOKIE_SESSION ? { 'x-admin-token': token } : {},
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const data = await response.json();
      if (!response.ok) {
        throw Object.assign(new Error(data.error || 'No se pudieron cargar los pedidos.'), {
          status: response.status, code: data.code, errorReference: data.errorReference,
        });
      }
      if (!Array.isArray(data.orders)) throw new Error('Respuesta de pedidos inválida.');
      const orders = data.orders;
      if (token === ADMIN_STATE.token) {
        const stats = buildAdminStats(orders, ADMIN_STATE.inventory);
        ADMIN_STATE.orders = orders;
        ADMIN_STATE.ordersUpdatedAt = Date.now();
        ADMIN_STATE.stats = stats;
        const count = document.querySelector('[data-admin-tab="orders"] span');
        if (count) count.textContent = ADMIN_STATE.stats.awaitingPayment;
      }
      return orders;
    } catch (error) {
      if (token === ADMIN_STATE.token) {
        const reference = error.code === 'ORDER_DELIVERY_LOOKUP_FAILED' &&
          /^PEDIDOS-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(error.errorReference)
          ? error.errorReference : null;
        ADMIN_STATE.ordersError = reference
          ? `No se pudo verificar el estado de entrega de los pedidos. Intentá nuevamente. Referencia: ${reference}.`
          : 'No se pudieron actualizar los pedidos. Intentá nuevamente.';
      }
      throw error;
    } finally {
      if (ADMIN_STATE.ordersRequest === request) ADMIN_STATE.ordersRequest = null;
      updateOrdersRefreshStatus();
    }
  })();
  return request.promise;
}


async function refreshAdminOrders({ ifStale = false, afterDelivery = false } = {}) {
  if (!afterDelivery && ADMIN_STATE.ordersRequest?.token === ADMIN_STATE.token) {
    return ADMIN_STATE.ordersRequest.promise.catch(() => {});
  }
  // A recent dashboard/action load also counts; this check schedules no work.
  if (ifStale && !ADMIN_STATE.ordersError && ADMIN_STATE.ordersUpdatedAt !== null &&
      Date.now() - ADMIN_STATE.ordersUpdatedAt < 30000) return;

  try {
    await fetchAdminOrders();
    if (ADMIN_STATE.activeTab === 'orders') renderOrdersTab({ preserveDetails: true });
  } catch {
    // The fetch keeps the last successful list and timestamp and exposes a retryable error.
  }
}


function updateOrdersRefreshStatus() {
  const button = document.getElementById('admin-refresh-orders');
  if (button) {
    button.disabled = Boolean(ADMIN_STATE.ordersRequest);
    button.textContent = button.disabled ? 'Actualizando pedidos…' : 'Actualizar pedidos';
  }
  const timestamp = document.getElementById('admin-orders-updated');
  if (timestamp) {
    timestamp.textContent = ADMIN_STATE.ordersUpdatedAt === null
      ? 'Sin actualización exitosa todavía.'
      : `Última actualización: ${new Date(ADMIN_STATE.ordersUpdatedAt).toLocaleString('es-PY', {
          timeZone: 'America/Asuncion', hourCycle: 'h23',
        })} (hora de Paraguay)`;
  }
  const error = document.getElementById('admin-orders-refresh-error');
  if (error) {
    error.textContent = ADMIN_STATE.ordersError;
    error.hidden = !ADMIN_STATE.ordersError;
  }
}


async function fetchBuyerGroups() {
  const data = await adminFetch(
    '/api/admin/buyer-groups'
  );
  return data.buyerGroups || [];
}


async function fetchFulfillmentBatches() {
  const data = await adminFetch(
    '/api/admin/fulfillment-batches'
  );
  return data.fulfillmentBatches || [];
}


async function fetchLegacyInventory() {
  return adminFetch(
    '/api/admin/legacy-inventory'
  );
}


async function fetchSalePulse({ prepareCampaign = false } = {}) {
  const data = await adminFetch('/api/admin/sale-pulse', prepareCampaign ? {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'prepare', campaignId: 'regular-chatgpt-daily-v1' }),
  } : {});
  return data.salePulse || null;
}


async function loadAdminDashboard() {
  const main =
    document.querySelector('main');

  main.innerHTML = `
    <section class="empty-cart">
      <span>
        Administración
      </span>

      <h1>
        Cargando panel vendedor…
      </h1>
    </section>
  `;

  try {
    const [
      orders,
      inventoryData,
      buyerGroups,
      fulfillmentBatches,
      salePulseResult,
    ] =
      await Promise.all([
        fetchAdminOrders(),
        fetchLegacyInventory(),
        fetchBuyerGroups(),
        fetchFulfillmentBatches(),
        fetchSalePulse()
          .then((value) => ({ value, error: '' }))
          .catch((error) => ({
            value: null,
            error: error instanceof Error ? error.message : 'No se pudo cargar Sale Pulse.',
          })),
      ]);

    ADMIN_STATE.orders =
      orders;

    ADMIN_STATE.buyerGroups =
      buyerGroups;

    ADMIN_STATE.fulfillmentBatches =
      fulfillmentBatches;

    ADMIN_STATE.inventory =
      inventoryData.products || [];

    ADMIN_STATE.batches =
      inventoryData.batches || [];

    ADMIN_STATE.stats =
      buildAdminStats(
        ADMIN_STATE.orders,
        ADMIN_STATE.inventory
      );

    ADMIN_STATE.salePulse = salePulseResult.value;
    ADMIN_STATE.salePulseError = salePulseResult.error;

    renderAdminShell();
  } catch (error) {
    if (
      error.status === 401
    ) {
      sessionStorage.removeItem(
        ADMIN_SESSION_KEY
      );

      ADMIN_STATE.token = '';

      renderAdminLogin();

      return;
    }

    main.innerHTML = `
      <section class="checkout-shell">
        <div class="admin-error-card">
          <span class="section-kicker">
            ADMINISTRACIÓN
          </span>

          <h1>
            No pudimos cargar el panel.
          </h1>

          <p>
            ${adminEscape(
              error instanceof Error
                ? error.message
                : 'Intentá nuevamente.'
            )}
          </p>

          <button
            id="admin-retry"
            class="primary-action"
            type="button"
          >
            Reintentar
          </button>
        </div>
      </section>
    `;

    document
      .getElementById(
        'admin-retry'
      )
      ?.addEventListener(
        'click',
        () => {
          loadAdminDashboard();
        }
      );
  }
}


function adminIsOwnerRetention(order) {
  return order?.id==='VM-2026-514DA2AA' && order.ownerRetention?.kind==='NO_CASH_OWNER_RETENTION' &&
    order.ownerRetention.correctionId==='owner-retention-VM-2026-514DA2AA-v1';
}

function buildAdminStats(
  orders,
  products
) {
  orders=orders.filter(order=>!adminIsOwnerRetention(order));
  const published =
    products.filter(
      (product) =>
        product.published
    ).length;

  const review =
    products.filter(
      (product) =>
        !product.published
    ).length;

  const sourceDrift =
    products.filter(
      (product) =>
        product.sourceSyncRequired
    ).length;

  const volume2 =
    products.filter(
      (product) =>
        product.batchId ===
        'volume2-2026-09'
    ).length;

  const initial =
    products.filter(
      (product) =>
        product.batchId !==
        'volume2-2026-09'
    ).length;

  const awaitingPayment =
    orders.filter(
      (order) =>
        [
          'AWAITING_INITIAL_PAYMENT',
          'RECEIPT_RECEIVED',
          'VERIFYING_PAYMENT',
        ].includes(
          order.status
        )
    ).length;

  const confirmed =
    orders.filter(
      (order) =>
        [
          'PAYMENT_CONFIRMED',
          'DEPOSIT_CONFIRMED',
          'PAID_IN_FULL',
          'READY_TO_SCHEDULE',
          'PICKUP_SCHEDULED',
          'PICKED_UP',
        ].includes(
          order.status
        )
    ).length;

  return {
    totalProducts:
      products.length,

    published,

    review,

    sourceDrift,

    volume2,

    initial,

    orderCount:
      orders.length,

    awaitingPayment,

    confirmed,
  };
}


function renderAdminShell() {
  injectAdminStyles();
  injectMarketingStyles();
  injectSalePulseStyles();

  const main =
    document.querySelector('main');

  main.innerHTML = `
    <section class="admin-shell-v2">
      <header class="admin-topbar">
        <div>
          <span class="section-kicker">
            PANEL DEL PROPIETARIO
          </span>

          <h1>
            Venta de mudanza
          </h1>

          <p>
            Inventario, revisión, precios y pedidos en un solo lugar.
          </p>
        </div>

        <div class="admin-top-actions">
          <a
            class="secondary-action"
            href="/"
            target="_blank"
            rel="noreferrer"
          >
            Ver sitio público ↗
          </a>

          <button
            id="admin-export"
            class="secondary-action"
            type="button"
          >
            Exportar inventario JSON
          </button>

          <button
            id="admin-logout"
            class="text-action"
            type="button"
          >
            Cerrar sesión
          </button>
          <button id="admin-revoke-sessions" class="text-action" type="button">Cerrar todas las sesiones</button>
        </div>
      </header>

      <nav
        class="admin-tabs-v2"
        aria-label="Secciones del panel"
      >
        ${adminTabButton(
          'overview',
          'Resumen'
        )}

        ${adminTabButton(
          'retiros',
          'Retiros'
        )}

        ${adminTabButton(
          'orders',
          'Pedidos',
          ADMIN_STATE.stats
            .awaitingPayment
        )}

        ${adminTabButton(
          'buyer-sheets',
          'Planillas',
          ADMIN_STATE.fulfillmentBatches.filter(
            (batch) => !batch.mergedIntoBatchId && batch.items.length > 0
          ).length
        )}

        ${adminTabButton(
          'inventory',
          'Inventario',
          ADMIN_STATE.stats
            .totalProducts
        )}

        ${adminTabButton(
          'pricing',
          'Precios'
        )}

        ${adminTabButton(
          'batches',
          'Lotes'
        )}

        ${adminTabButton(
          'marketing',
          'Marketing'
        )}
        ${adminTabButton('review', 'Revisión', ADMIN_STATE.stats.review)}
      </nav>

      <div
        id="admin-tab-content"
      ></div>
    </section>
  `;

  document
    .querySelectorAll(
      '[data-admin-tab]'
    )
    .forEach(
      (button) => {
        button.addEventListener(
          'click',
          function () {
            const previousTab = ADMIN_STATE.activeTab;
            ADMIN_STATE.activeTab =
              button.getAttribute(
                'data-admin-tab'
              ) || 'overview';

            renderAdminTab(previousTab);
          }
        );
      }
    );

  document
    .getElementById(
      'admin-logout'
    )
    ?.addEventListener(
      'click',
      () => logoutAdmin()
    );

  document.getElementById('admin-revoke-sessions')?.addEventListener('click', () => logoutAdmin(true));

  document
    .getElementById(
      'admin-export'
    )
    ?.addEventListener(
      'click',
      exportAdminInventory
    );

  renderAdminTab();
}


function adminTabButton(
  tab,
  label,
  count = null
) {
  return `
    <button
      type="button"
      data-admin-tab="${tab}"
      class="${
        ADMIN_STATE.activeTab === tab
          ? 'active'
          : ''
      }"
    >
      ${label}

      ${
        count === null
          ? ''
          : `<span>${count}</span>`
      }
    </button>
  `;
}


function renderAdminTab(previousTab) {
  document
    .querySelectorAll(
      '[data-admin-tab]'
    )
    .forEach(
      (button) => {
        button.classList.toggle(
          'active',
          button.getAttribute(
            'data-admin-tab'
          ) ===
            ADMIN_STATE.activeTab
        );
      }
    );

  if (ADMIN_STATE.activeTab === 'retiros') {
    renderRetirosTab();
    return;
  }

  if (
    ADMIN_STATE.activeTab ===
    'orders'
  ) {
    renderOrdersTab();
    refreshAdminOrders({ ifStale: previousTab !== 'buyer-sheets' });
    return;
  }

  if (
    ADMIN_STATE.activeTab ===
    'inventory'
  ) {
    renderInventoryTab();
    return;
  }

  if (
    ADMIN_STATE.activeTab ===
    'pricing'
  ) {
    renderPricingTab();
    return;
  }

  if (
    ADMIN_STATE.activeTab ===
    'review'
  ) {
    renderReviewTab();
    return;
  }

  if (
    ADMIN_STATE.activeTab ===
    'batches'
  ) {
    renderBatchesTab();
    return;
  }

  if (
    ADMIN_STATE.activeTab ===
    'buyer-sheets'
  ) {
    renderBuyerSheetsTab();
    if (previousTab) refreshFulfillmentBatches();
    return;
  }

  if (
    ADMIN_STATE.activeTab ===
    'marketing'
  ) {
    renderMarketingTab();
    return;
  }

  renderOverviewTab();
}


const MARKETING_SLOTS = [
  ['MONDAY_AM', 'Lunes · mañana'],
  ['MONDAY_PM', 'Lunes · tarde'],
  ['TUESDAY_AM', 'Martes · mañana'],
  ['TUESDAY_PM', 'Martes · tarde'],
  ['WEDNESDAY_AM', 'Miércoles · mañana'],
  ['WEDNESDAY_PM', 'Miércoles · tarde'],
  ['THURSDAY_AM', 'Jueves · mañana'],
  ['THURSDAY_PM', 'Jueves · tarde'],
  ['FRIDAY_AM', 'Viernes · mañana'],
  ['FRIDAY_PM', 'Viernes · tarde'],
];

const MARKETING_DAY_KEYS = [
  '',
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  '',
];


function marketingDefaults() {
  const parts = new Intl.DateTimeFormat(
    'en-CA',
    {
      timeZone: 'America/Asuncion',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'long',
      hour: '2-digit',
      hourCycle: 'h23',
    }
  ).formatToParts(new Date());
  const value = (type) =>
    parts.find((part) => part.type === type)?.value || '';
  let date = `${value('year')}-${value('month')}-${value('day')}`;
  let weekday = value('weekday').toUpperCase();
  const cursor = new Date(`${date}T12:00:00Z`);
  while (!MARKETING_DAY_KEYS[cursor.getUTCDay()]) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  if (cursor.toISOString().slice(0, 10) !== date) {
    date = cursor.toISOString().slice(0, 10);
    weekday = MARKETING_DAY_KEYS[cursor.getUTCDay()];
  }
  const period = Number(value('hour')) < 13 ? 'AM' : 'PM';
  const slotKey = `${weekday}_${period}`;
  return {
    date,
    slotKey: MARKETING_SLOTS.some(([key]) => key === slotKey)
      ? slotKey
      : 'MONDAY_AM',
  };
}


function marketingProductUrl(product) {
  return `/producto/${encodeURIComponent(product.slug)}`;
}


function marketingSelectionKey(date, slotKey) {
  return `${date}:${slotKey}`;
}


function renderMarketingPacket(packet) {
  if (!packet) {
    return `
      <div class="marketing-empty">
        <h3>Prepará una vista previa</h3>
        <p>La selección usa el estado público actual y no envía ningún correo.</p>
      </div>`;
  }

  const sent = packet.status === 'SENT';
  const sending = packet.status === 'SENDING';
  const failed = packet.status === 'FAILED';
  const statusLabel = sent ? 'Enviado' : sending ? 'Enviando' : failed ? 'Falló el envío' : 'Borrador';
  return `
    <section class="marketing-preview" aria-live="polite">
      <div class="marketing-preview-heading">
        <div>
          <span class="section-kicker">VISTA PREVIA</span>
          <h3>${adminEscape(packet.subject)}</h3>
          <p>${adminEscape(packet.slotDate)} · ${adminEscape(MARKETING_SLOTS.find(([key]) => key === packet.slotKey)?.[1] || 'Franja seleccionada')}</p>
        </div>
        <span class="admin-pill ${sent ? 'is-published' : ''}">
          ${statusLabel}
        </span>
      </div>

      <section class="marketing-copy-card">
        <div class="marketing-section-title">
          <h4>1. LISTO PARA COPIAR Y PEGAR</h4>
          <button class="secondary-action" type="button" data-copy-marketing>Copiar texto</button>
        </div>
        <pre>${adminEscape(packet.socialCopy)}</pre>
      </section>

      <section>
        <h4>2. FOTOS PARA PUBLICAR</h4>
        <div class="marketing-photo-grid">
          ${packet.products.map((product) => `
            <article>
              <img src="${adminEscape(product.images[0])}" alt="${adminEscape(`Item ${String(product.itemNumber).padStart(3, '0')} — ${product.title}`)}">
              <strong>Item ${String(product.itemNumber).padStart(3, '0')}</strong>
              <span>${adminEscape(product.title)}</span>
            </article>`).join('')}
        </div>
      </section>

      <section class="marketing-links">
        <h4>3. ENLACES DIRECTOS</h4>
        <ul>
          ${packet.products.map((product) => `
            <li><a href="${marketingProductUrl(product)}" target="_blank" rel="noreferrer">Item ${String(product.itemNumber).padStart(3, '0')} — ${adminEscape(product.title)} ↗</a></li>`).join('')}
        </ul>
      </section>

      <div class="marketing-actions">
        <button class="secondary-action" type="button" data-regenerate-marketing ${!['DRAFT', 'FAILED'].includes(packet.status) ? 'disabled' : ''}>
          Regenerar selección
        </button>
        <button class="primary-action" type="button" data-send-marketing ${sent || sending ? 'disabled' : ''}>
          ${sent ? 'Enviado a Maria' : sending ? 'Enviando…' : 'Enviar a Maria'}
        </button>
      </div>
      <p class="form-error" data-marketing-action-error hidden></p>
    </section>`;
}


function renderMarketingTab() {
  const target = document.getElementById('admin-tab-content');
  const defaults = marketingDefaults();
  if (!ADMIN_STATE.marketingDate) ADMIN_STATE.marketingDate = defaults.date;
  if (!ADMIN_STATE.marketingSlotKey) ADMIN_STATE.marketingSlotKey = defaults.slotKey;
  const selectionKey = marketingSelectionKey(
    ADMIN_STATE.marketingDate,
    ADMIN_STATE.marketingSlotKey
  );
  const shouldLoad = ADMIN_STATE.marketingLoadedKey !== selectionKey &&
    ADMIN_STATE.marketingLoadingKey !== selectionKey;
  if (shouldLoad) ADMIN_STATE.marketingLoadingKey = selectionKey;
  const loading = ADMIN_STATE.marketingLoadingKey === selectionKey;
  const packet = ADMIN_STATE.marketingLoadedKey === selectionKey
    ? ADMIN_STATE.marketingPacket
    : null;
  target.innerHTML = `
    <section class="admin-content-v2 marketing-admin">
      <header class="admin-section-heading">
        <div>
          <span class="section-kicker">CORREO DE MARKETING</span>
          <h2>Publicación lista para Maria</h2>
          <p>Generá, revisá y enviá un solo correo con productos disponibles en este momento.</p>
        </div>
      </header>

      <form class="admin-panel-card marketing-generator" data-marketing-form>
        <label>
          <span>Fecha</span>
          <input type="date" name="slotDate" value="${adminEscape(ADMIN_STATE.marketingDate)}" required>
        </label>
        <label>
          <span>Franja</span>
          <select name="slotKey" required>
            ${MARKETING_SLOTS.map(([key, label]) => `
              <option value="${key}" ${ADMIN_STATE.marketingSlotKey === key ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
        </label>
        <button class="primary-action" type="submit" ${loading || packet ? 'disabled' : ''}>
          ${loading ? 'Buscando…' : packet ? 'Vista previa guardada' : 'Generar vista previa'}
        </button>
        <p class="form-error" data-marketing-error ${ADMIN_STATE.marketingError ? '' : 'hidden'}>${adminEscape(ADMIN_STATE.marketingError)}</p>
      </form>

      <div data-marketing-preview>
        ${loading ? `
          <div class="marketing-empty">
            <h3>Buscando vista previa guardada…</h3>
            <p>La fecha y la franja conservan su propio borrador.</p>
          </div>` : renderMarketingPacket(packet)}
      </div>
    </section>`;

  bindMarketingActions();
  if (shouldLoad) void loadMarketingDraft(ADMIN_STATE.marketingDate, ADMIN_STATE.marketingSlotKey);
}


async function loadMarketingDraft(slotDate, slotKey) {
  const selectionKey = marketingSelectionKey(slotDate, slotKey);
  try {
    const query = new URLSearchParams({ slotDate, slotKey });
    const result = await adminFetch(`/api/admin/marketing-preview?${query}`);
    if (marketingSelectionKey(ADMIN_STATE.marketingDate, ADMIN_STATE.marketingSlotKey) !== selectionKey) return;
    ADMIN_STATE.marketingPacket = result.packet;
    ADMIN_STATE.marketingLoadedKey = selectionKey;
    ADMIN_STATE.marketingError = '';
  } catch (error) {
    if (marketingSelectionKey(ADMIN_STATE.marketingDate, ADMIN_STATE.marketingSlotKey) !== selectionKey) return;
    ADMIN_STATE.marketingPacket = null;
    ADMIN_STATE.marketingLoadedKey = selectionKey;
    ADMIN_STATE.marketingError = error instanceof Error
      ? error.message
      : 'No se pudo buscar la vista previa guardada.';
  } finally {
    if (ADMIN_STATE.marketingLoadingKey === selectionKey) ADMIN_STATE.marketingLoadingKey = '';
    if (marketingSelectionKey(ADMIN_STATE.marketingDate, ADMIN_STATE.marketingSlotKey) === selectionKey) {
      renderMarketingTab();
    }
  }
}


function bindMarketingActions() {
  const form = document.querySelector('[data-marketing-form]');
  const selectSlot = (date, slotKey) => {
    ADMIN_STATE.marketingDate = date;
    ADMIN_STATE.marketingSlotKey = slotKey;
    ADMIN_STATE.marketingPacket = null;
    ADMIN_STATE.marketingLoadedKey = '';
    ADMIN_STATE.marketingError = '';
    renderMarketingTab();
  };
  const generate = async (regenerate = false) => {
    const errorBox = document.querySelector('[data-marketing-error]');
    const submit = form?.querySelector('button[type="submit"]');
    if (errorBox) errorBox.hidden = true;
    if (submit) {
      submit.disabled = true;
      submit.textContent = 'Generando…';
    }
    try {
      const data = new FormData(form);
      const result = await adminFetch('/api/admin/marketing-preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          slotDate: String(data.get('slotDate') || ''),
          slotKey: String(data.get('slotKey') || ''),
          regenerate,
        }),
      });
      ADMIN_STATE.marketingPacket = result.packet;
      ADMIN_STATE.marketingDate = result.packet.slotDate;
      ADMIN_STATE.marketingSlotKey = result.packet.slotKey;
      ADMIN_STATE.marketingLoadedKey = marketingSelectionKey(
        result.packet.slotDate,
        result.packet.slotKey
      );
      ADMIN_STATE.marketingError = '';
      renderMarketingTab();
    } catch (error) {
      if (errorBox) {
        errorBox.textContent = error instanceof Error ? error.message : 'No se pudo generar la vista previa.';
        errorBox.hidden = false;
      }
      if (submit) {
        submit.disabled = false;
        submit.textContent = 'Generar vista previa';
      }
    }
  };

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    void generate(false);
  });
  form?.querySelector('input[name="slotDate"]')?.addEventListener('change', (event) => {
    const date = String(event.currentTarget.value || '');
    const day = MARKETING_DAY_KEYS[new Date(`${date}T12:00:00Z`).getUTCDay()];
    const select = form.querySelector('select[name="slotKey"]');
    if (!day || !select) return;
    const period = String(select.value).endsWith('_PM') ? 'PM' : 'AM';
    selectSlot(date, `${day}_${period}`);
  });
  form?.querySelector('select[name="slotKey"]')?.addEventListener('change', (event) => {
    const date = String(form.querySelector('input[name="slotDate"]')?.value || '');
    selectSlot(date, String(event.currentTarget.value || ''));
  });
  document.querySelector('[data-regenerate-marketing]')?.addEventListener('click', () => {
    void generate(true);
  });
  document.querySelector('[data-copy-marketing]')?.addEventListener('click', async (event) => {
    await navigator.clipboard.writeText(ADMIN_STATE.marketingPacket?.socialCopy || '');
    event.currentTarget.textContent = 'Copiado';
  });
  document.querySelector('[data-send-marketing]')?.addEventListener('click', async (event) => {
    const packet = ADMIN_STATE.marketingPacket;
    if (!packet || !window.confirm('¿Enviar este correo una sola vez a Maria?')) return;
    const button = event.currentTarget;
    const errorBox = document.querySelector('[data-marketing-action-error]');
    button.disabled = true;
    button.textContent = 'Enviando…';
    if (errorBox) errorBox.hidden = true;
    try {
      const result = await adminFetch('/api/admin/marketing-send', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ packetId: packet.id }),
      });
      ADMIN_STATE.marketingPacket = result.packet;
      ADMIN_STATE.marketingLoadedKey = marketingSelectionKey(
        result.packet.slotDate,
        result.packet.slotKey
      );
      renderMarketingTab();
    } catch (error) {
      if (errorBox) {
        errorBox.textContent = error instanceof Error ? error.message : 'No se pudo enviar el correo.';
        errorBox.hidden = false;
      }
      button.disabled = false;
      button.textContent = 'Enviar a Maria';
    }
  });
}


function renderOverviewTab() {
  const target =
    document.getElementById(
      'admin-tab-content'
    );

  target.innerHTML = `
    <section class="admin-content-v2">
      ${renderSalePulsePanel()}
      ${renderOverviewActions()}
      ${renderOverviewTechnicalInfo()}
    </section>
  `;

  target
    .querySelector('[data-refresh-sale-pulse]')
    ?.addEventListener('click', refreshSalePulse);

  target
    .querySelector('[data-copy-sale-pulse]')
    ?.addEventListener('click', async (event) => {
      const brief = ADMIN_STATE.salePulse?.marketingBrief || '';
      if (!brief) return;
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await navigator.clipboard.writeText(brief);
        button.textContent = 'INFORME COPIADO';
      } catch {
        button.textContent = 'NO SE PUDO COPIAR';
        button.disabled = false;
      }
    });

  target
    .querySelector('[data-copy-sale-pulse-packet]')
    ?.addEventListener('click', async (event) => {
      const packet = ADMIN_STATE.salePulse?.marketingPacket;
      if (!packet) return;
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await navigator.clipboard.writeText(JSON.stringify(packet, null, 2));
        button.textContent = 'PAQUETE COPIADO';
      } catch {
        button.textContent = 'NO SE PUDO COPIAR';
      } finally {
        button.disabled = false;
      }
    });

  target
    .querySelector('[data-copy-sale-pulse-chatgpt]')
    ?.addEventListener('click', copySalePulseForChatgpt);

  target.querySelectorAll('[data-confirm-regular-campaign]').forEach(button => {
    button.addEventListener('click', () => confirmRegularCampaign(button));
  });

  target
    .querySelectorAll('[data-go-tab]')
    .forEach((button) => {
      button.addEventListener('click', () => {
        ADMIN_STATE.activeTab = button.getAttribute('data-go-tab') || 'overview';
        renderAdminTab();
      });
    });

  target
    .querySelectorAll(
      '[data-priority-order]'
    )
    .forEach(
      (button) => {
        button.addEventListener(
          'click',
          () => {
            ADMIN_STATE.activeTab =
              'orders';

            renderAdminTab();

            setTimeout(
              () => {
                openAdminOrder(
                  button.getAttribute(
                    'data-priority-order'
                  )
                );
              },
              20
            );
          }
        );
      }
    );
}


const CHATGPT_MARKETING_DRIVE_URL = 'https://drive.google.com/drive/folders/13qE2dHUjJBr1TOBUX7omaWr7r1k2nfct';
const CHATGPT_MARKETING_SITE_URL = 'https://thelabossieres.com';
const CHATGPT_MOBILE_LIMIT = 18000;
const CHATGPT_MOBILE_END = 'FIN DEL PAQUETE MOVIL';
const CHATGPT_WEBSITE_MESSAGES = [
  'Estamos de mudanza. Te compartimos la web de nuestra venta.',
  '¿Buscás algo para tu casa? Mirá nuestra venta de mudanza.',
  'Podés recorrer los artículos de la venta en nuestra web.',
  'Tal vez encuentres algo que te sirva. Te dejamos la web.',
  'Mirá las fotos y los detalles de cada artículo en la web.',
  'Si conocés a alguien a quien le sirva, compartile nuestra web.',
  'Te invitamos a conocer nuestra venta de mudanza.',
  'Para consultar los artículos disponibles, entrá a nuestra web.',
];

function mobileMarketingCandidates(packet) {
  const campaign = packet.regularCampaign;
  if (campaign?.status !== 'READY' || campaign.campaignId !== 'regular-chatgpt-daily-v1' ||
      campaign.assignmentPolicy !== 'david-delayed-maria-immediate-v1' ||
      !campaign.cycleId || !campaign.batchId || !Number.isSafeInteger(campaign.revision) ||
      !['FIRST_PASS', 'PHASE_2'].includes(campaign.phase) ||
      !Array.isArray(campaign.selectedProductIds) || campaign.selectedProductIds.length > 10 ||
      !campaign.selectedProductIds.length ||
      new Set(campaign.selectedProductIds).size !== campaign.selectedProductIds.length ||
      !Array.isArray(campaign.assignments?.David) || !Array.isArray(campaign.assignments?.Maria) ||
      campaign.assignments.David.length > 5 || campaign.assignments.Maria.length > 5 ||
      [...campaign.assignments.David, ...campaign.assignments.Maria].join('\0') !== campaign.selectedProductIds.join('\0')) {
    throw new Error('Historial del ciclo activo no disponible o no fiable.');
  }
  const seen = new Set();
  const seenItems = new Set();
  const products = packet.marketableProducts.filter((product) => {
    if (!product || (product.marketabilityStatus && product.marketabilityStatus !== 'MARKETABLE') ||
      !product.productId || !Number.isInteger(Number(product.itemNumber)) || Number(product.itemNumber) <= 0 ||
      !product.title || !Number.isFinite(Number(product.askingPricePYG)) || Number(product.askingPricePYG) <= 50000 ||
      !product.category || !['IMMEDIATE', 'DELAYED'].includes(product.saleMode) || Number(product.purchasableQuantity) <= 0 ||
      !product.productUrl || !product.mainImage || seen.has(product.productId) ||
      seenItems.has(Number(product.itemNumber))) return false;
    try {
      if (new URL(product.productUrl, CHATGPT_MARKETING_SITE_URL).protocol !== 'https:' ||
        new URL(product.mainImage, CHATGPT_MARKETING_SITE_URL).protocol !== 'https:') return false;
    } catch { return false; }
    seen.add(product.productId);
    seenItems.add(Number(product.itemNumber));
    return true;
  });
  const byId = new Map(products.map(product => [product.productId, product]));
  const selected = campaign.selectedProductIds.map(id => byId.get(id));
  if (selected.some(product => !product)) throw new Error('Faltan datos completos para la selección confirmada.');
  if (campaign.assignments.Maria.some(id => byId.get(id).saleMode !== 'IMMEDIATE')) {
    throw new Error('Asignación anterior incompatible: copiá una selección nueva; no reasignes Items manualmente.');
  }
  return selected.map((product) => ({
    itemNumber: product.itemNumber,
    productId: product.productId,
    title: product.title,
    askingPricePYG: product.askingPricePYG,
    category: product.category,
    saleMode: product.saleMode,
    purchasableQuantity: product.purchasableQuantity,
    productUrl: new URL(product.productUrl, CHATGPT_MARKETING_SITE_URL).href,
    mainImageUrl: new URL(product.mainImage, CHATGPT_MARKETING_SITE_URL).href,
    marketplace: Object.fromEntries([
      'description', 'condition', 'conditionNotes', 'knownDefects', 'includedAccessories', 'logisticsNotes',
      'functionality', 'measurements', 'saleStructure', 'notIncludedVisible',
      'requiresVehicle', 'requiresLoadingHelp', 'depositPercent', 'pickupAvailableDate', 'pickupWindowStart',
      'pickupWindowEnd', 'finalPaymentWindowStart', 'finalPaymentWindowEnd',
    ].filter(key => product[key] != null && product[key] !== '' && product[key] !== false &&
      !(Array.isArray(product[key]) && !product[key].length)).map(key => [key, product[key]]).concat([
      ['additionalImages', (product.images || []).filter(image => image !== product.mainImage).map(image => {
        const url = new URL(image, CHATGPT_MARKETING_SITE_URL);
        if (url.protocol !== 'https:') throw new Error('Faltan datos completos para las fotos originales.');
        return image;
      })],
    ])),
    views7d: product.views || 0,
    cartAdds7d: product.cartAdds || 0,
    signals: ['hotUnsold', 'lowNoInterest', 'attention', 'viewedButNotAdded', 'cartInterestWithoutSale']
      .filter((signal) => product.signals?.[signal] === true),
  }));
}

function buildChatgptMarketingHandoff(packet) {
  const candidates = mobileMarketingCandidates(packet);
  const minimum = packet.regularCampaign.selectedProductIds.length;
  if (candidates.length < minimum || !packet.generatedAt) {
    throw new Error('Faltan datos completos para preparar el paquete móvil.');
  }
  const totalMarketable = packet.marketableProducts.length;
  const limitation = candidates.length < 10
    ? `LIMITACIÓN ACTUAL: solo hay ${candidates.length} Items en esta selección del ciclo; usa únicamente estos, sin rellenar con repetidos para llegar a 5+5.\n`
    : '';
  const instructions = `Venta de mudanza David/María. Instrucciones en inglés sencillo; anuncios en español natural; David aprueba.
Comprueba ${CHATGPT_MOBILE_END}. Si falta, pide copiar otra vez; no recomiendes productos.
Solo selección actual: productos omitidos no se consideran vendidos ni no disponibles.
`;
  const detail = `
FUENTES Y COBERTURA
- Sale Pulse: autoridad FINAL. Solo selectedProductIds/assignments; no crear carritos.
- Drive: ${CHATGPT_MARKETING_DRIVE_URL}.
- PREPARED no es POSTED; UNCONFIRMED no prueba NEVER POSTED histórico. Anuncios independientes no cuentan ni requieren informe.
- FIRST_PASS: MARKETABLE, comprable, > ₲50.000; precio descendente, desempate Item. Conserva pendientes, no repitas POSTED ni reinicies pasada. Reutiliza materiales.

ENTREGABLES — David.txt Y Maria.txt
- Hasta 5 David y 5 María: Items únicos según assignments, sin rellenar ni repetir.
- David: DELAYED primero + IMMEDIATE libres. María: solo IMMEDIATE. Nunca reasignes; lotes anteriores solo para confirmar publicaciones reales.
- Un .txt por persona: 5 Stories, 5 Status/Updates, 4 JW y 5 entradas Marketplace de sus mismos cinco Items. No catálogos completos.
- Gráficos: plantilla fija Item 274 aprobada, vertical 9:16. SOLO VENTA POR MUDANZA, Item, foto original auténtica, nombre y precio actual. Mismo archivo para Stories/Status. Sin collages, capturas web, fichas ni IA. Si falta la plantilla aprobada, pídela, no la reinventes.
- Sin condición, defectos, medidas, disponibilidad, retiro ni auxiliares en sociales; sin descripciones en gráficos. URLs solo en texto/stickers.
- Instagram/Facebook Stories: archivo numerado por Item, Link directo src=story, sticker VER ARTÍCULO; Facebook automático, sin campaña separada.
- WhatsApp Status/Updates: mismo gráfico, texto breve listo para copiar y URL src=story; el sticker de Instagram no conserva su enlace.
- JW WhatsApp Group: cuatro Items de sus cinco por persona (cuatro David, cuatro María, ocho total), escalonados; si hay menos, solo esos. Nunca una quinta entrada/foto por persona. Español natural breve, nombre, precio y URL src=jw-group; vista previa correcta o foto original.
- Vista previa obsoleta: cb=fecha-hora conservando src y demás parámetros; nunca src en mainImageUrl.

FACEBOOK MARKETPLACE — BORRADORES POR CADA ITEM ASIGNADO
- TXT: fotos originales (mainImageUrl + additionalImages; rutas al sitio, URLs completas), título, precio actual, categoría, condición/medidas/disponibilidad verificadas, San Lorenzo, descripción española lista para copiar y productUrl de referencia.
- SOLO fotos originales, sin gráficos, banners, texto superpuesto, capturas web ni IA.
- DELAYED: RETIRO POSTERIOR, retiro 9–12 diciembre 2026; respeta restricciones del Item, nunca adelantes automáticamente. "Seña: 10% obligatoria para confirmar la reserva". Saldo del 90% al retirar. Consultas/visitas sin adelanto; cita no reserva, sin seña confirmada sigue a la venta.
- IMMEDIATE: DISPONIBLE AHORA; pago completo al retirar, consultas/revisión con cita sin adelanto.
- Ambos: comprador organiza transporte/retiro en San Lorenzo. "No hacemos entregas ni envíos". Messenger; enlace solo referencia, no checkout. No inventes no reembolso/cancelación. Web conserva seña 25%, saldo 1–8 de diciembre y checkout; NO copies esos pagos en anuncios Marketplace ni cambies datos fuente.
- Ausentes: no verificados. Conserva fuente íntegra. Defectos/restricciones materiales: SOLO PARA EL VENDEDOR, fuera del TXT; no marques listo hasta resolver divulgación necesaria con el dueño.
- Config/marketplace-overrides.json: revisar existentes/nuevos; nunca dupliques un anuncio activo. Renew solo si Facebook lo ofrece. Precios históricos no son actuales. Sin datos: Marketplace NO VERIFICADO. María retira vendidos; David maneja inventario web.
- David aprueba. No publiques automáticamente ni cambies precios ni reserves.

MENSAJES GENERALES — REUTILIZAR TEXTUALMENTE
Todo el sitio, incluidos Items económicos. No regenerar ni duplicar por enlace.
${CHATGPT_WEBSITE_MESSAGES.map((message, index) => `${index + 1}. ${message}`).join('\n')}
Stories/Status: https://www.thelabossieres.com/?src=story
JW Group: https://www.thelabossieres.com/?src=jw-group`;
  const data = { generatedAt: packet.generatedAt, snapshotTotalMarketable: totalMarketable,
    regularCampaign: packet.regularCampaign, includedCandidates: candidates.length, candidates };
  const text = `${instructions}${limitation}\nCANDIDATOS_JSON\n${JSON.stringify(data)}\nFIN_CANDIDATOS_JSON\n${detail}\n\n${CHATGPT_MOBILE_END}`;
  if (text.length > CHATGPT_MOBILE_LIMIT) {
    throw Object.assign(new Error('El paquete móvil supera el límite seguro; no se copió ningún dato incompleto.'),
      { requiredCharacters: text.length, characterLimit: CHATGPT_MOBILE_LIMIT });
  }
  return text;
}

async function copySalePulseForChatgpt(event) {
  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = 'ACTUALIZANDO Y COPIANDO…';

  // Start the write in the tap/click gesture; mobile Safari loses that gesture after fetch.
  const prompt = fetchSalePulse({ prepareCampaign: true }).then((pulse) => {
    if (!pulse?.marketingPacket || !Array.isArray(pulse.marketingPacket.marketableProducts)) {
      throw new Error('No hay un paquete Sale Pulse actual.');
    }
    ADMIN_STATE.salePulse = pulse;
    renderRegularCampaignStatus();
    return buildChatgptMarketingHandoff(pulse.marketingPacket);
  });

  try {
    if (typeof ClipboardItem === 'function' && typeof navigator.clipboard?.write === 'function') {
      await navigator.clipboard.write([
        new ClipboardItem({ 'text/plain': prompt.then((text) => new Blob([text], { type: 'text/plain' })) }),
      ]);
      await prompt;
    } else {
      await navigator.clipboard.writeText(await prompt);
    }
    button.textContent = 'PROMPT COPIADO PARA CHATGPT';
  } catch {
    try {
      await prompt;
      button.textContent = 'NO SE PUDO COPIAR · REINTENTAR';
    } catch (error) {
      button.textContent = error?.message?.startsWith('No quedan Items elegibles')
        ? 'POR AHORA NO HAY OTRO LOTE PRIORITARIO · REUTILIZÁ LAS FOTOS Y MENSAJES EXISTENTES'
        : error?.message?.startsWith('El paquete móvil')
          ? 'PAQUETE MÓVIL MUY GRANDE · NO COPIADO'
          : error?.message?.startsWith('Faltan datos completos')
            ? 'DATOS INCOMPLETOS · NO COPIADO'
            : error?.message?.startsWith('Asignación anterior') ? 'ASIGNACIÓN INCOMPATIBLE · NO COPIADO'
              : error?.message?.startsWith('Historial') ? 'HISTORIAL NO FIABLE · NO COPIADO' : 'NO SE PUDO ACTUALIZAR · REINTENTAR';
    }
  } finally {
    button.disabled = false;
  }
}

function regularCampaignControls() {
  const campaign = ADMIN_STATE.salePulse?.regularCampaign;
  if (!campaign || campaign.status === 'UNINITIALIZED') return '<p>La primera copia inicia un ciclo de cobertura fechado; el historial anterior queda sin conciliar.</p>';
  if (campaign.status !== 'READY') return '<p>Historial del ciclo no disponible. No se preparará una selección hasta recuperarlo.</p>';
  return `<p>Ciclo desde ${adminEscape(salePulseDate(campaign.startedAt))}. Confirmá solo publicaciones reales de esta campaña regular; preparar, aprobar o descargar no cuenta. No informes anuncios independientes.</p>
    ${(campaign.pendingBatches || []).map(batch => `<details><summary>Lote ${adminEscape(batch.date)}</summary>
      ${batch.requiresAssignmentReview ? '<p>Lote anterior conservado solo para confirmar publicaciones reales. Para nuevas publicaciones usá COPIAR PARA CHATGPT: David recibe retiro posterior y María solo retiro inmediato. No reutilices las asignaciones anteriores.</p>' : ''}
      ${['David', 'Maria'].filter(person => batch.assignments[person]?.length).map(person => `
        <div data-regular-assignment>
          <p>${person}: dejá marcados únicamente los Items realmente publicados. Para un lote completo basta confirmar una vez.</p>
          ${batch.assignments[person].map(item => `<label><input type="checkbox" data-regular-product value="${adminEscape(item.productId)}" checked> Item ${String(item.itemNumber).padStart(3, '0')}</label>`).join(' ')}
          <button type="button" class="secondary-action" data-confirm-regular-campaign data-batch="${adminEscape(batch.id)}" data-cycle="${adminEscape(campaign.cycleId)}" data-person="${person}">CONFIRMO PUBLICADOS — ${person}</button>
        </div>`).join('')}
      </details>`).join('') || '<p>No hay lotes pendientes de confirmación.</p>'}
    ${(campaign.supersessions || []).map(event => `<details><summary>Asignaciones sustituidas — ${adminEscape(event.date)}</summary>
      <p>${adminEscape(event.person)}: Items ${event.itemNumbers.map(n => String(n).padStart(3, '0')).join(', ')}.
      Sustituidas, sin confirmar como publicadas. ${adminEscape(event.reason)}</p>
      <p>Registrado: ${adminEscape(salePulseDate(event.recordedAt))}. Referencia: ${adminEscape(event.approvalReference)}.</p>
    </details>`).join('')}`;
}

function renderRegularCampaignStatus() {
  const target = document.getElementById('regular-campaign-status');
  if (!target) return;
  target.innerHTML = '<h3>Publicación de la campaña regular</h3>' + regularCampaignControls();
  target.querySelectorAll('[data-confirm-regular-campaign]').forEach(button => {
    button.addEventListener('click', () => confirmRegularCampaign(button));
  });
}

async function confirmRegularCampaign(button) {
  const productIds = [...button.closest('[data-regular-assignment]')
    .querySelectorAll('input[data-regular-product]:checked')].map(input => input.value);
  if (!productIds.length) { button.textContent = 'SELECCIONÁ LOS ITEMS PUBLICADOS'; return; }
  button.disabled = true;
  try {
    const data = await adminFetch('/api/admin/sale-pulse', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'confirm', campaignId: 'regular-chatgpt-daily-v1',
        cycleId: button.getAttribute('data-cycle'), batchId: button.getAttribute('data-batch'),
        person: button.getAttribute('data-person'), productIds, confirmation: 'PUBLISHED_REGULAR_CAMPAIGN' }),
    });
    ADMIN_STATE.salePulse.regularCampaign = data.campaign;
    renderRegularCampaignStatus();
  } catch {
    button.textContent = 'NO SE PUDO CONFIRMAR · REINTENTAR';
    button.disabled = false;
  }
}


function overviewActionCard({ label, value, detail, tab, body = '' }) {
  return `
    <article class="admin-action-card">
      <div class="admin-action-card-heading">
        <div>
          <span>${adminEscape(label)}</span>
          <strong>${Number(value || 0)}</strong>
        </div>
        <button class="secondary-action" type="button" data-go-tab="${adminEscapeAttribute(tab)}">
          Abrir ${adminEscape(tab === 'review' ? 'Revisión' : tab === 'inventory' ? 'Inventario' : 'Pedidos')}
        </button>
      </div>
      <p>${adminEscape(detail)}</p>
      ${body}
    </article>`;
}


function renderOverviewActions() {
  const stats = ADMIN_STATE.stats;
  const operations = ADMIN_STATE.salePulse?.operations || {};
  const cards = [];

  if (stats.awaitingPayment > 0) {
    cards.push(overviewActionCard({
      label: 'Pagos por confirmar',
      value: stats.awaitingPayment,
      detail: 'Pedidos que todavía requieren revisión o confirmación del pago.',
      tab: 'orders',
      body: renderPriorityOrders(),
    }));
  }

  if (Number(operations.eligiblePickupsUnscheduled || 0) > 0) {
    cards.push(overviewActionCard({
      label: 'Retiros sin horario',
      value: operations.eligiblePickupsUnscheduled,
      detail: 'Retiros habilitados que todavía necesitan una fecha y un horario.',
      tab: 'orders',
    }));
  }

  if (Number(operations.scheduledPickupsPending || 0) > 0) {
    cards.push(overviewActionCard({
      label: 'Retiros programados pendientes',
      value: operations.scheduledPickupsPending,
      detail: 'Retiros ya agendados que aún no fueron completados.',
      tab: 'orders',
    }));
  }

  if (stats.review > 0) {
    cards.push(overviewActionCard({
      label: 'Pendientes de revisión',
      value: stats.review,
      detail: 'Registros recuperados que todavía requieren atención en Revisión.',
      tab: 'review',
    }));
  }

  if (stats.sourceDrift > 0) {
    cards.push(overviewActionCard({
      label: 'Fuente ≠ producción',
      value: stats.sourceDrift,
      detail: 'Artículos 001–057 respaldados por la fuente cuyos datos activos no coinciden. Revisá cada caso; no se sincroniza automáticamente.',
      tab: 'inventory',
    }));
  }

  if (!cards.length) return '';

  return `
    <section class="admin-overview-actions" aria-labelledby="admin-overview-actions-title">
      <div class="admin-section-heading-v2">
        <div>
          <span class="section-kicker">ATENCIÓN OPERATIVA</span>
          <h2 id="admin-overview-actions-title">Acciones pendientes</h2>
        </div>
      </div>
      <div class="admin-action-grid">${cards.join('')}</div>
    </section>`;
}


function renderOverviewTechnicalInfo() {
  const stats = ADMIN_STATE.stats;
  return `
    <details class="admin-technical-details">
      <summary>
        <span>
          <strong>Información técnica</strong>
          <small>Inventario, pedidos acumulados y recuperación</small>
        </span>
      </summary>
      <div class="admin-technical-content">
        <div class="stats-grid-v2">
          ${statCard('Inventario recuperado', stats.totalProducts, 'Registros reconstruidos desde el sistema anterior.')}
          ${statCard('Publicados', stats.published, 'Artículos encontrados en el catálogo público actual.')}
          ${statCard('Volumen 2', stats.volume2, 'El lote 058–158 del sistema anterior.')}
          ${statCard('Pedidos acumulados', stats.orderCount, 'Total histórico de pedidos en el backend actual.')}
        </div>
        <dl class="admin-summary-list">
          <div><dt>Inventario inicial / histórico</dt><dd>${stats.initial}</dd></div>
          <div><dt>Volumen 2</dt><dd>${stats.volume2}</dd></div>
          <div><dt>Publicados actualmente</dt><dd>${stats.published}</dd></div>
          <div><dt>No publicados / por revisar</dt><dd>${stats.review}</dd></div>
        </dl>
        <button type="button" class="secondary-action" data-go-tab="inventory">Abrir Inventario</button>
      </div>
    </details>`;
}


async function refreshSalePulse() {
  if (ADMIN_STATE.salePulseLoading) return;
  ADMIN_STATE.salePulseLoading = true;
  ADMIN_STATE.salePulseError = '';
  renderOverviewTab();
  try {
    ADMIN_STATE.salePulse = await fetchSalePulse();
  } catch (error) {
    ADMIN_STATE.salePulseError = error instanceof Error ? error.message : 'No se pudo actualizar Sale Pulse.';
  } finally {
    ADMIN_STATE.salePulseLoading = false;
    renderOverviewTab();
  }
}


function salePulseDate(value) {
  if (!value) return 'Aún sin eventos';
  return new Intl.DateTimeFormat('es-PY', {
    timeZone: 'America/Asuncion',
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(value));
}


function salePulseSignalList(items, emptyText) {
  if (!Array.isArray(items) || !items.length) {
    return `<p class="sale-pulse-empty">${adminEscape(emptyText)}</p>`;
  }
  return `<ol class="sale-pulse-list">${items.map((item) => `
    <li>
      <span>Item ${adminEscape(String(item.itemNumber || '').padStart(3, '0'))}</span>
      <strong>${adminEscape(item.title)}</strong>
      <small>${Number(item.views || 0)} vistas · ${Number(item.cartAdds || 0)} agregados</small>
    </li>`).join('')}</ol>`;
}


function salePulseMetric(label, value) {
  return `<div><dt>${adminEscape(label)}</dt><dd>${Number(value || 0)}</dd></div>`;
}


function renderSalePulsePanel() {
  const pulse = ADMIN_STATE.salePulse;
  if (!pulse) {
    return `
      <section class="admin-panel-card sale-pulse-panel">
        <div class="sale-pulse-heading">
          <div><span class="section-kicker">PULSO DE VENTA</span><h2>Sale Pulse</h2></div>
          <button class="secondary-action" type="button" data-refresh-sale-pulse ${ADMIN_STATE.salePulseLoading ? 'disabled' : ''}>
            ${ADMIN_STATE.salePulseLoading ? 'Actualizando…' : 'Reintentar'}
          </button>
        </div>
        <p class="form-error">${adminEscape(ADMIN_STATE.salePulseError || 'Aún no hay datos disponibles.')}</p>
      </section>`;
  }

  const source = (key) => pulse.sources?.[key] || {};
  return `
    <section class="admin-panel-card sale-pulse-panel">
      <div class="sale-pulse-heading">
        <div>
          <span class="section-kicker">PULSO DE VENTA</span>
          <h2>¿Qué necesita la venta hoy?</h2>
          <p>Actualizado: <strong>${adminEscape(salePulseDate(pulse.tracking?.generatedAt))}</strong></p>
          <p>Datos de navegación disponibles desde ${adminEscape(salePulseDate(pulse.tracking?.startedAt))}.</p>
        </div>
        <button class="secondary-action" type="button" data-refresh-sale-pulse ${ADMIN_STATE.salePulseLoading ? 'disabled' : ''}>
          ${ADMIN_STATE.salePulseLoading ? 'Actualizando…' : 'Actualizar'}
        </button>
      </div>

      ${pulse.tracking?.lowInterestGuard ? `<p class="sale-pulse-guard">${adminEscape(pulse.tracking.lowInterestGuard)}</p>` : ''}
      ${ADMIN_STATE.salePulseError ? `<p class="form-error">${adminEscape(ADMIN_STATE.salePulseError)}</p>` : ''}

      <div class="sale-pulse-windows">
        <section>
          <h3>Últimas 24 horas</h3>
          <dl>
            ${salePulseMetric('Visitantes aproximados', pulse.last24Hours?.visitors)}
            ${salePulseMetric('Visitas al catálogo', pulse.last24Hours?.catalogVisits)}
            ${salePulseMetric('Vistas de productos', pulse.last24Hours?.productViews)}
            ${salePulseMetric('Productos distintos vistos', pulse.last24Hours?.distinctProductsViewed)}
            ${salePulseMetric('Agregados al carrito', pulse.last24Hours?.addToCart)}
            ${salePulseMetric('Pedidos confirmados', pulse.last24Hours?.confirmedOrders)}
            ${salePulseMetric('Artículos vendidos', pulse.last24Hours?.unitsSold)}
          </dl>
        </section>
        <section>
          <h3>Últimos 7 días</h3>
          <dl>
            ${salePulseMetric('Visitantes aproximados', pulse.last7Days?.visitors)}
            ${salePulseMetric('Visitas al catálogo', pulse.last7Days?.catalogVisits)}
            ${salePulseMetric('Vistas de productos', pulse.last7Days?.productViews)}
            ${salePulseMetric('Productos distintos vistos', pulse.last7Days?.distinctProductsViewed)}
            ${salePulseMetric('Agregados al carrito', pulse.last7Days?.addToCart)}
            ${salePulseMetric('Pedidos confirmados', pulse.last7Days?.confirmedOrders)}
            ${salePulseMetric('Artículos vendidos', pulse.last7Days?.unitsSold)}
          </dl>
        </section>
        <section>
          <h3>Operación</h3>
          <dl>
            ${salePulseMetric('Productos disponibles', pulse.inventory?.availableProducts)}
            ${salePulseMetric('Unidades disponibles', pulse.inventory?.availableUnits)}
            ${salePulseMetric('Pagos pendientes', pulse.operations?.paymentsRequiringAttention)}
            ${salePulseMetric('Retiros sin horario', pulse.operations?.eligiblePickupsUnscheduled)}
            ${salePulseMetric('Retiros programados', pulse.operations?.scheduledPickupsPending)}
          </dl>
        </section>
      </div>

      ${pulse.marketingPacket ? `
        <section class="sale-pulse-sources">
          <h3>Disponibilidad actual para marketing</h3>
          <div>
            <span>Comercializables <strong>${Number(pulse.marketingPacket.marketabilitySummary?.marketable || 0)}</strong></span>
            <span>Reserva temporal <strong>${Number(pulse.marketingPacket.marketabilitySummary?.temporarilyReserved || 0)}</strong></span>
            <span>Pago o confirmación pendiente <strong>${Number(pulse.marketingPacket.marketabilitySummary?.pendingPaymentOrConfirmation || 0)}</strong></span>
            <span>Vendidos / no comercializables <strong>${Number(pulse.marketingPacket.marketabilitySummary?.sold || 0) + Number(pulse.marketingPacket.marketabilitySummary?.notMarketable || 0)}</strong></span>
          </div>
          <p class="sale-pulse-empty">Consulta pasiva del inventario y reservas. Actualizar antes de preparar una campaña; la disponibilidad puede cambiar.</p>
        </section>` : ''}

      <section class="sale-pulse-sources">
        <h3>Origen de tráfico · 7 días</h3>
        <div>
          <span><strong>Story</strong>${Number(source('story').visitors || 0)} visitantes · ${Number(source('story').visits || 0)} visitas · ${Number(source('story').views || 0)} vistas</span>
          <span><strong>Grupo Compras/Ventas</strong>${Number(source('jw-group').visitors || 0)} visitantes · ${Number(source('jw-group').visits || 0)} visitas · ${Number(source('jw-group').views || 0)} vistas</span>
          <span><strong>Directo</strong>${Number(source('direct').visitors || 0)} visitantes · ${Number(source('direct').visits || 0)} visitas · ${Number(source('direct').views || 0)} vistas</span>
        </div>
      </section>

      <div class="sale-pulse-signals">
        <section><h3>Hot unsold</h3>${salePulseSignalList(pulse.productSignals?.hotUnSold, 'Sin señal suficiente todavía.')}</section>
        <section><h3>Poca o nula visibilidad</h3>${salePulseSignalList(
          pulse.productSignals?.lowNoInterest,
          pulse.tracking?.lowInterestGuard || 'Sin productos en esta clasificación.'
        )}</section>
        <section><h3>Items que requieren atención</h3>${salePulseSignalList(pulse.productSignals?.attention, 'Sin señales de atención todavía.')}</section>
      </div>

      <div class="sale-pulse-copy">
        <p>${adminEscape(pulse.tracking?.historyWarning || '')}</p>
        <button class="primary-action" type="button" data-copy-sale-pulse>COPIAR INFORME PARA MARKETING</button>
        <button class="secondary-action" type="button" data-copy-sale-pulse-packet ${pulse.marketingPacket ? '' : 'disabled'}>COPIAR PAQUETE PARA MARKETING</button>
        <button class="secondary-action" type="button" data-copy-sale-pulse-chatgpt>COPIAR PARA CHATGPT</button>
      </div>
      <section id="regular-campaign-status"><h3>Publicación de la campaña regular</h3>${regularCampaignControls()}</section>
    </section>`;
}


function statCard(
  label,
  value,
  detail
) {
  return `
    <article>
      <span>
        ${adminEscape(label)}
      </span>

      <strong>
        ${Number(value || 0)}
      </strong>

      <p>
        ${adminEscape(detail)}
      </p>
    </article>
  `;
}


function renderPriorityOrders() {
  const orders =
    ADMIN_STATE.orders
      .filter(
        (order) =>
          [
            'RECEIPT_RECEIVED',
            'VERIFYING_PAYMENT',
            'AWAITING_INITIAL_PAYMENT',
          ].includes(
            order.status
          )
      )
      .slice(0, 6);

  if (!orders.length) {
    return `
      <div class="admin-empty-v2">
        No hay pagos pendientes de revisión.
      </div>
    `;
  }

  return `
    <div class="priority-order-list">
      ${orders
        .map(
          (order) => `
            <button
              type="button"
              data-priority-order="${
                adminEscape(
                  order.id
                )
              }"
            >
              <span>
                <strong>
                  ${adminEscape(
                    order.id
                  )}
                </strong>

                <small>
                  ${adminEscape(
                    order.buyer?.name ||
                    ''
                  )}
                </small>
              </span>

              <span>
                ${adminMoney(
                  order.totals
                    ?.dueNowPYG
                )}

                <small>
                  ${adminStatus(
                    order.status
                  )}
                </small>
              </span>
            </button>
          `
        )
        .join('')}
    </div>
  `;
}


function renderReviewTab() {
  const target =
    document.getElementById(
      'admin-tab-content'
    );

  const query =
    ADMIN_STATE.reviewSearch
      .trim()
      .toLowerCase();

  const products =
    ADMIN_STATE.inventory
      .filter(
        (product) =>
          !product.published
      )
      .filter(
        (product) => {
          if (!query) {
            return true;
          }

          return adminProductHaystack(
            product
          ).includes(
            query
          );
        }
      )
      .sort(
        compareItemNumbers
      );

  target.innerHTML = `
    <section class="admin-content-v2">
      <div class="admin-section-heading-v2">
        <div>
          <span class="section-kicker">
            REVISIÓN PRIVADA
          </span>

          <h2>
            Artículos pendientes
          </h2>

          <p>
            Estos registros existen en los lotes recuperados pero no se encontraron publicados en el catálogo actual.
          </p>
        </div>

        <strong>
          ${products.length}
          pendientes
        </strong>
      </div>

      <label class="admin-search-v2">
        <span>
          Buscar Item, nombre o categoría
        </span>

        <input
          id="review-search"
          type="search"
          value="${
            adminEscapeAttribute(
              ADMIN_STATE
                .reviewSearch
            )
          }"
          placeholder="Ej. Item 058, freezer o herramientas"
        >
      </label>

      ${
        products.length
          ? `
            <div class="legacy-review-list">
              ${products
                .map(
                  renderLegacyProductRow
                )
                .join('')}
            </div>
          `
          : `
            <div class="admin-empty-v2">
              No encontramos artículos pendientes con esa búsqueda.
            </div>
          `
      }
    </section>
  `;

  target
    .querySelector(
      '#review-search'
    )
    ?.addEventListener(
      'input',
      (event) => {
        ADMIN_STATE.reviewSearch =
          event.target.value;

        renderReviewTab();
      }
    );

  wireLegacyAccordions(
    target
  );
}


function renderInventoryTab(resultsOnly = false) {
  const target =
    document.getElementById(
      'admin-tab-content'
    );

  const search =
    ADMIN_STATE.inventorySearch
      .trim()
      .toLowerCase();

  const products =
    ADMIN_STATE.inventory
      .filter(
        (product) => {
          if (
            ADMIN_STATE
              .inventoryBatch !==
              'ALL' &&
            product.batchId !==
              ADMIN_STATE
                .inventoryBatch
          ) {
            return false;
          }

          if (ADMIN_STATE.inventoryStatus === 'ACTIVE' &&
              (!product.published || product.live?.status !== 'AVAILABLE' ||
               !(Number(product.live?.quantityRemaining) > 0))) {
            return false;
          }

          if (
            ADMIN_STATE
              .inventoryStatus ===
              'PUBLISHED' &&
            !product.published
          ) {
            return false;
          }

          if (
            ADMIN_STATE
              .inventoryStatus ===
              'REVIEW' &&
            product.published
          ) {
            return false;
          }

          if (
            search &&
            !adminProductHaystack(
              product
            ).includes(
              search
            )
          ) {
            return false;
          }

          return true;
        }
      )
      .sort(
        compareItemNumbers
      );

  const resultsHTML = products.length
    ? `<div class="legacy-review-list">${products.map(renderLegacyProductRow).join('')}</div>`
    : `<div class="admin-empty-v2">No encontramos artículos con esos filtros.</div>`;

  if (resultsOnly) {
    // Keep the native input intact, including selection and active composition.
    target.querySelector('#inventory-count').textContent =
      `${products.length} de ${ADMIN_STATE.inventory.length}`;
    const results = target.querySelector('#inventory-results');
    results.innerHTML = resultsHTML;
    wireLegacyAccordions(results);
    return;
  }

  target.innerHTML = `
    <section class="admin-content-v2">
      <div class="admin-section-heading-v2">
        <div>
          <span class="section-kicker">
            CATÁLOGO COMPLETO
          </span>

          <h2>
            Inventario
          </h2>

          <p>
            Inventario reconstruido desde los lotes anteriores y comparado contra el catálogo público actual.
          </p>
        </div>

        <strong id="inventory-count">
          ${products.length}
          de
          ${ADMIN_STATE.inventory.length}
        </strong>
      </div>

      <div class="admin-filter-grid">
        <label>
          <span>
            Buscar
          </span>

          <input
            id="inventory-search"
            type="search"
            value="${
              adminEscapeAttribute(
                ADMIN_STATE
                  .inventorySearch
              )
            }"
            placeholder="Item, nombre o categoría"
          >
        </label>

        <label>
          <span>
            Lote
          </span>

          <select
            id="inventory-batch"
          >
            <option value="ALL">
              Todos los lotes
            </option>

            ${ADMIN_STATE.batches
              .map(
                (batch) => `
                  <option
                    value="${
                      adminEscapeAttribute(
                        batch.id
                      )
                    }"
                    ${
                      ADMIN_STATE
                        .inventoryBatch ===
                      batch.id
                        ? 'selected'
                        : ''
                    }
                  >
                    ${adminEscape(
                      batch.name
                    )}
                  </option>
                `
              )
              .join('')}
          </select>
        </label>

        <label>
          <span>
            Publicación
          </span>

          <select
            id="inventory-status"
          >
            <option value="ACTIVE" ${ADMIN_STATE.inventoryStatus === 'ACTIVE' ? 'selected' : ''}>
              Activos
            </option>

            <option
              value="ALL"
              ${
                ADMIN_STATE
                  .inventoryStatus ===
                'ALL'
                  ? 'selected'
                  : ''
              }
            >
              Todos
            </option>

            <option
              value="PUBLISHED"
              ${
                ADMIN_STATE
                  .inventoryStatus ===
                'PUBLISHED'
                  ? 'selected'
                  : ''
              }
            >
              Publicados
            </option>

            <option
              value="REVIEW"
              ${
                ADMIN_STATE
                  .inventoryStatus ===
                'REVIEW'
                  ? 'selected'
                  : ''
              }
            >
              Pendientes
            </option>
          </select>
        </label>
      </div>

      <div id="inventory-results">${resultsHTML}</div>
    </section>
  `;

  target
    .querySelector(
      '#inventory-search'
    )
    ?.addEventListener(
      'input',
      (event) => {
        ADMIN_STATE
          .inventorySearch =
          event.target.value;

        renderInventoryTab(true);
      }
    );

  target
    .querySelector(
      '#inventory-batch'
    )
    ?.addEventListener(
      'change',
      (event) => {
        ADMIN_STATE
          .inventoryBatch =
          event.target.value;

        renderInventoryTab();
      }
    );

  target
    .querySelector(
      '#inventory-status'
    )
    ?.addEventListener(
      'change',
      (event) => {
        ADMIN_STATE
          .inventoryStatus =
          event.target.value;

        renderInventoryTab();
      }
    );

  wireLegacyAccordions(
    target
  );
}


function renderLegacyProductRow(
  product
) {
  const publicState =
    product.quantityOwnerRetained
      ? `<span class="admin-pill">Retención personal: ${Number(product.quantityOwnerRetained)} · ${product.live?.status==='AVAILABLE'?'Otras unidades conservan su disponibilidad':'NO LONGER FOR SALE'}</span>`
      : product.ownerWithdrawal
      ? '<span class="admin-pill">Retirado de la venta · NO LONGER FOR SALE</span>'
      : product.published
      ? `
        <span class="admin-pill is-published">
          Publicado
        </span>
      `
      : `
        <span class="admin-pill is-review">
          Pendiente
        </span>
      `;

  const syncState =
    product.sourceSyncRequired
      ? `
        <span class="admin-pill is-review">
          Fuente ≠ producción
        </span>
      `
      : '';

  const livePrice =
    product.live
      ?.askingPricePYG != null
      ? adminMoney(
          product.live
            .askingPricePYG
        )
      : null;

  return `
    <article
      class="legacy-product-row"
      data-legacy-row="${
        adminEscapeAttribute(
          product.id
        )
      }"
    >
      <div class="legacy-product-summary">
        <span class="legacy-item-number">
          ${adminFormatItem(
            product.itemNumber
          )}
        </span>

        <div>
          ${publicState}
          ${syncState}

          <h3>
            ${adminEscape(
              product.title
            )}
          </h3>

          <p>
            ${adminEscape(
              product.category
            )}
            ·
            ${adminEscape(
              product.batchName ||
              'Registro recuperado'
            )}
          </p>
        </div>

        <div class="legacy-price-summary">
          <strong>
            ${adminMoney(
              livePrice
                ? product.live
                    .askingPricePYG
                : product
                    .askingPricePYG
            )}
          </strong>

          ${
            livePrice &&
            Number(
              product.live
                .askingPricePYG
            ) !==
              Number(
                product
                  .askingPricePYG
              )
              ? `
                <small>
                  Legacy:
                  ${adminMoney(
                    product
                      .askingPricePYG
                  )}
                </small>
              `
              : ''
          }
        </div>

        <button
          class="secondary-action"
          type="button"
          data-legacy-open="${
            adminEscapeAttribute(
              product.id
            )
          }"
          aria-expanded="false"
        >
          Ver ficha
        </button>
      </div>

      <div
        class="legacy-product-detail"
        data-legacy-detail="${
          adminEscapeAttribute(
            product.id
          )
        }"
        hidden
      ></div>
    </article>
  `;
}


function wireLegacyAccordions(
  root
) {
  root
    .querySelectorAll(
      '[data-legacy-open]'
    )
    .forEach(
      (button) => {
        button.addEventListener(
          'click',
          () => {
            const id =
              button.getAttribute(
                'data-legacy-open'
              );

            toggleLegacyProduct(
              id,
              root
            );
          }
        );
      }
    );
}


function toggleLegacyProduct(
  id,
  root
) {
  const target =
    root.querySelector(
      `[data-legacy-detail="${CSS.escape(
        id
      )}"]`
    );

  const button =
    root.querySelector(
      `[data-legacy-open="${CSS.escape(
        id
      )}"]`
    );

  if (
    !target ||
    !button
  ) {
    return;
  }

  const wasOpen =
    !target.hidden;

  root
    .querySelectorAll(
      '.legacy-product-detail'
    )
    .forEach(
      (detail) => {
        detail.hidden = true;
        detail.innerHTML = '';
      }
    );

  root
    .querySelectorAll(
      '[data-legacy-open]'
    )
    .forEach(
      (otherButton) => {
        otherButton.textContent =
          'Ver ficha';

        otherButton.setAttribute(
          'aria-expanded',
          'false'
        );
      }
    );

  if (wasOpen) {
    return;
  }

  const product =
    ADMIN_STATE.inventory.find(
      (candidate) =>
        candidate.id === id
    );

  if (!product) {
    return;
  }

  target.hidden = false;

  button.textContent =
    'Cerrar ficha';

  button.setAttribute(
    'aria-expanded',
    'true'
  );

  target.innerHTML =
    renderLegacyProductDetail(
      product
    );

  bindAdminProductEditor(
    product,
    target
  );
}


function renderLegacyProductDetail(
  product
) {
  const images =
    currentAdminImages(
      product
    );

  return `
    <section
      class="admin-product-editor"
      data-product-editor="${
        adminEscapeAttribute(
          product.id
        )
      }"
    >
      ${
        product.sourceSyncRequired
          ? `
            <div class="admin-error-card">
              <strong>
                Fuente y producción no coinciden
              </strong>

              <p>
                Campos distintos:
                ${adminEscape(
                  (product.sourceMismatchFields || [])
                    .join(', ')
                )}
              </p>

              <p>
                Este artículo debe reconciliarse antes de cerrar este trabajo o pasar a otro workstream.
              </p>

              ${
                (product.sourceMismatchFields || [])
                  .some((field) => field !== 'images')
                  ? `
                    <button
                      type="button"
                      class="primary-action"
                      data-sync-source
                    >
                      Sincronizar producción con fuente
                    </button>
                  `
                  : ''
              }
            </div>
          `
          : ''
      }

      <section class="admin-withdrawal" aria-label="Retirar de la venta">
        ${product.quantityOwnerRetained ? `<p role="status">Unidades retenidas por David y María: ${Number(product.quantityOwnerRetained)}. No son ventas ni entregas. Las demás unidades conservan sus compromisos y disponibilidad.</p>` : ''}
        ${product.ownerWithdrawal
          ? `<p role="status"><strong>Retirado de la venta · NO LONGER FOR SALE.</strong> Acción del propietario registrada el ${adminEscape(new Date(product.ownerWithdrawal.recordedAt).toLocaleString('es-PY', { timeZone: 'America/Asuncion' }))}. Sin venta ni entrega.</p>`
          : product.live?.status === 'AVAILABLE' ? `<button type="button" class="secondary-action" data-withdraw-product>Retirar de la venta</button>
            <p>Para conservar el artículo. Se verifican pedidos y reservas antes de retirarlo.</p>` : ''}
        <p data-withdraw-result role="status"></p>
      </section>

      <section class="admin-photo-editor">
        <header class="admin-editor-heading">
          <div>
            <span>FOTOS</span>
            <strong>
              Administrar fotografías
            </strong>
          </div>

          <label class="secondary-action admin-upload-label">
            Agregar foto
            <input
              type="file"
              accept="image/*"
              multiple
              data-photo-add
              class="sr-only"
              aria-label="Agregar fotos"
            >
          </label>
        </header>

        ${
          images.length
            ? `
              <div class="admin-photo-grid-v2">
                ${images
                  .map(
                    (image, index) => `
                      <article>
                        <img
                          src="${
                            adminEscapeAttribute(
                              image
                            )
                          }"
                          alt=""
                        >

                        ${
                          index === 0
                            ? `
                              <b>
                                FOTO PRINCIPAL
                              </b>
                            `
                            : ''
                        }

                        <div>
                          ${
                            index === 0
                              ? ''
                              : `
                                <button
                                  type="button"
                                  data-photo-primary="${
                                    adminEscapeAttribute(
                                      image
                                    )
                                  }"
                                >
                                  Hacer principal
                                </button>
                              `
                          }

                          <button
                            type="button"
                            data-photo-replace="${
                              adminEscapeAttribute(
                                image
                              )
                            }"
                          >
                            Reemplazar
                          </button>

                          <button
                            type="button"
                            data-photo-delete="${
                              adminEscapeAttribute(
                                image
                              )
                            }"
                          >
                            Eliminar
                          </button>
                        </div>
                      </article>
                    `
                  )
                  .join('')}
              </div>
            `
            : `
              <div class="admin-no-photo-v2">
                <strong>
                  Todavía no hay una imagen web disponible.
                </strong>

                ${
                  product.photoFiles?.length
                    ? `
                      <p>
                        Archivos del sistema anterior:
                      </p>

                      <small>
                        ${product.photoFiles
                          .map(adminEscape)
                          .join(' · ')}
                      </small>
                    `
                    : ''
                }
              </div>
            `
        }
      </section>

      <div class="admin-product-editor-columns">
        <section class="admin-data-editor public-data-editor">
          <header class="admin-editor-heading">
            <div>
              <span>
                INFORMACIÓN PÚBLICA
              </span>

              <strong>
                Lo que ve el comprador
              </strong>
            </div>

            <button
              type="button"
              class="secondary-action"
              data-edit-public
            >
              Editar pública
            </button>
          </header>

          <div data-public-view>
            ${renderPublicAdminView(
              product
            )}
          </div>

          <form
            data-public-form
            hidden
          >
            ${renderPublicAdminForm(
              product
            )}

            <div class="admin-form-actions">
              <button
                class="primary-action"
                type="submit"
              >
                Guardar pública
              </button>

              <button
                class="secondary-action"
                type="button"
                data-cancel-public
              >
                Cancelar
              </button>
            </div>
          </form>
        </section>

        <section class="admin-data-editor internal-data-editor">
          <header class="admin-editor-heading">
            <div>
              <span>
                SOLO INTERNO
              </span>

              <strong>
                Datos privados del vendedor
              </strong>
            </div>

            <button
              type="button"
              class="secondary-action"
              data-edit-internal
            >
              Editar interno
            </button>
          </header>

          <div data-internal-view>
            ${renderInternalAdminView(
              product
            )}
          </div>

          <form
            data-internal-form
            hidden
          >
            ${renderInternalAdminForm(
              product
            )}

            <div class="admin-form-actions">
              <button
                class="primary-action"
                type="submit"
              >
                Guardar interno
              </button>

              <button
                class="secondary-action"
                type="button"
                data-cancel-internal
              >
                Cancelar
              </button>
            </div>
          </form>
        </section>
      </div>

      <p
        class="form-error"
        data-product-editor-error
        hidden
      ></p>
    </section>
  `;
}


function renderPublicAdminView(
  product
) {
  return `
    <dl class="legacy-field-list">
      ${legacyField(
        'Nombre',
        product.title
      )}

      ${legacyField(
        'Categoría',
        product.category
      )}

      ${legacyField(
        'Precio',
        adminMoney(
          product.askingPricePYG
        )
      )}

      ${legacyField(
        'Descripción',
        product.description
      )}

      ${legacyField(
        'Condición',
        product.condition
      )}

      ${legacyField(
        'Observaciones',
        product.conditionNotes
      )}

      ${legacyField(
        'Defectos conocidos',
        product.knownDefects
      )}

      ${legacyField(
        'Incluye',
        product.includedAccessories?.length
          ? product.includedAccessories.join(' · ')
          : 'Sin accesorios indicados'
      )}

      ${legacyField(
        'Modalidad',
        product.saleMode === 'DELAYED'
          ? 'Retiro posterior'
          : 'Disponible ahora'
      )}

      ${legacyField(
        'Cantidad',
        String(
          product.quantityTotal || 1
        )
      )}
    </dl>
  `;
}


function renderInternalAdminView(
  product
) {
  const range =
    product.marketLowPYG != null &&
    product.marketHighPYG != null
      ? `${adminMoney(
          product.marketLowPYG
        )}–${adminMoney(
          product.marketHighPYG
        )}`
      : 'Sin rango';

  return `
    <dl class="legacy-field-list">
      ${legacyField(
        'Rango de mercado',
        range
      )}

      ${legacyField(
        'Estimación central',
        product.marketEstimatePYG != null
          ? adminMoney(
              product.marketEstimatePYG
            )
          : 'Sin estimación'
      )}

      ${legacyField(
        'Venta rápida',
        product.recommendedFastSalePricePYG != null
          ? adminMoney(
              product.recommendedFastSalePricePYG
            )
          : 'Sin recomendación'
      )}

      ${legacyField(
        'Piso privado',
        product.adminPriceFloorPYG != null
          ? adminMoney(
              product.adminPriceFloorPYG
            )
          : 'Sin mínimo'
      )}

      ${legacyField(
        'Confianza',
        product.pricingConfidence ||
        'Sin asignar'
      )}

      ${legacyField(
        'Pregunta / revisión',
        product.reviewFlag ||
        'Ninguna'
      )}

      ${legacyField(
        'Investigación',
        product.pricingResearch ||
        'Sin investigación'
      )}

      ${legacyField(
        'Notas internas',
        product.internalNotes ||
        'Sin notas internas'
      )}
    </dl>
  `;
}


function renderPublicAdminForm(
  product
) {
  return `
    ${adminEditorInput(
      'Nombre',
      'title',
      product.title
    )}

    ${adminEditorInput(
      'Categoría',
      'category',
      product.category
    )}

    ${adminEditorInput(
      'Precio pedido (Gs.)',
      'askingPricePYG',
      product.askingPricePYG,
      'number'
    )}

    ${adminEditorTextarea(
      'Descripción pública',
      'description',
      product.description
    )}

    ${adminEditorInput(
      'Condición',
      'condition',
      product.condition
    )}

    ${adminEditorTextarea(
      'Observaciones',
      'conditionNotes',
      product.conditionNotes
    )}

    ${adminEditorTextarea(
      'Defectos conocidos',
      'knownDefects',
      product.knownDefects
    )}

    <p class="admin-editor-guidance">
      Indicá en la descripción pública los defectos importantes conocidos, por ejemplo: grietas, astillas, rayones, manchas, piezas faltantes, daños visibles o desgaste significativo, aunque también se vean en las fotos.
    </p>

    ${adminEditorTextarea(
      'Incluye — una línea por elemento',
      'includedAccessories',
      (product.includedAccessories || []).join('\n')
    )}

    <label>
      <span>
        Modalidad
      </span>

      <select name="saleMode">
        <option
          value="IMMEDIATE"
          ${
            product.saleMode === 'IMMEDIATE'
              ? 'selected'
              : ''
          }
        >
          Disponible ahora
        </option>

        <option
          value="DELAYED"
          ${
            product.saleMode === 'DELAYED'
              ? 'selected'
              : ''
          }
        >
          Retiro posterior
        </option>
      </select>
    </label>

    ${adminEditorInput(
      'Seña (%)',
      'depositPercent',
      product.depositPercent ??
      (
        product.saleMode === 'DELAYED'
          ? 25
          : 100
      ),
      'number'
    )}

    ${adminEditorInput(
      'Fecha mínima de retiro',
      'pickupAvailableDate',
      product.pickupAvailableDate || '',
      'date'
    )}

    ${adminEditorInput(
      'Inicio de ventana',
      'pickupWindowStart',
      product.pickupWindowStart || '',
      'date'
    )}

    ${adminEditorInput(
      'Fin de ventana',
      'pickupWindowEnd',
      product.pickupWindowEnd || '',
      'date'
    )}

    ${adminEditorInput(
      'Cantidad total',
      'quantityTotal',
      product.quantityTotal || 1,
      'number'
    )}

    <label class="admin-editor-checkbox">
      <input
        type="checkbox"
        name="requiresVehicle"
        ${
          product.requiresVehicle
            ? 'checked'
            : ''
        }
      >
      <span>Requiere vehículo</span>
    </label>

    <label class="admin-editor-checkbox">
      <input
        type="checkbox"
        name="requiresLoadingHelp"
        ${
          product.requiresLoadingHelp
            ? 'checked'
            : ''
        }
      >
      <span>
        Requiere ayuda para cargar
      </span>
    </label>
  `;
}


function renderInternalAdminForm(
  product
) {
  return `
    ${adminEditorInput(
      'Mercado bajo (Gs.)',
      'marketLowPYG',
      product.marketLowPYG ?? '',
      'number'
    )}

    ${adminEditorInput(
      'Mercado alto (Gs.)',
      'marketHighPYG',
      product.marketHighPYG ?? '',
      'number'
    )}

    ${adminEditorInput(
      'Estimación central (Gs.)',
      'marketEstimatePYG',
      product.marketEstimatePYG ?? '',
      'number'
    )}

    ${adminEditorInput(
      'Venta rápida (Gs.)',
      'recommendedFastSalePricePYG',
      product.recommendedFastSalePricePYG ?? '',
      'number'
    )}

    ${adminEditorInput(
      'Piso privado (Gs.)',
      'adminPriceFloorPYG',
      product.adminPriceFloorPYG ?? '',
      'number'
    )}

    ${adminEditorInput(
      'Confianza',
      'pricingConfidence',
      product.pricingConfidence || ''
    )}

    ${adminEditorTextarea(
      'Pregunta / revisión pendiente',
      'reviewFlag',
      product.reviewFlag || ''
    )}

    ${adminEditorTextarea(
      'Investigación y fuentes',
      'pricingResearch',
      product.pricingResearch || ''
    )}

    ${adminEditorTextarea(
      'Notas internas',
      'internalNotes',
      product.internalNotes || ''
    )}
  `;
}


function adminEditorInput(
  label,
  name,
  value,
  type = 'text'
) {
  return `
    <label>
      <span>
        ${adminEscape(label)}
      </span>

      <input
        type="${type}"
        name="${name}"
        value="${
          adminEscapeAttribute(
            value ?? ''
          )
        }"
      >
    </label>
  `;
}


function adminEditorTextarea(
  label,
  name,
  value
) {
  return `
    <label>
      <span>
        ${adminEscape(label)}
      </span>

      <textarea
        name="${name}"
        rows="4"
      >${adminEscape(
        value ?? ''
      )}</textarea>
    </label>
  `;
}


function bindAdminProductEditor(
  product,
  root
) {
  const editor =
    root.querySelector(
      '[data-product-editor]'
    );

  if (!editor) {
    return;
  }

  editor.querySelector('[data-withdraw-product]')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    const result = editor.querySelector('[data-withdraw-result]');
    if (!window.confirm(`¿Retirar ${adminFormatItem(product.itemNumber)} — ${product.title} de la venta? Se conservarán su ficha, fotos e historial. No se registrará una venta ni una entrega. Si tiene compromisos, la acción se bloqueará.`)) return;
    button.disabled = true;
    result.textContent = 'Verificando pedidos y reservas…';
    try {
      const data = await adminFetch('/api/admin/withdraw-product', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ productId: product.live?.id || product.id, confirmed: true }) });
      product.status = 'UNLISTED';
      product.published = false;
      product.ownerWithdrawal = data.withdrawal;
      if (product.live) product.live.status = 'UNLISTED';
      result.textContent = data.message;
      button.textContent = 'Retirado de la venta · NO LONGER FOR SALE';
    } catch (error) {
      result.textContent = error.message;
      button.disabled = false;
    }
  });

  const publicView =
    editor.querySelector(
      '[data-public-view]'
    );

  const publicForm =
    editor.querySelector(
      '[data-public-form]'
    );

  const internalView =
    editor.querySelector(
      '[data-internal-view]'
    );

  const internalForm =
    editor.querySelector(
      '[data-internal-form]'
    );

  editor
    .querySelector(
      '[data-edit-public]'
    )
    ?.addEventListener(
      'click',
      () => {
        publicView.hidden = true;
        publicForm.hidden = false;
      }
    );
  editor
    .querySelector(
      '[data-sync-source]'
    )
    ?.addEventListener(
      'click',
      async () => {
        if (
          !window.confirm(
            '¿Sincronizar los campos públicos distintos con la fuente confirmada del sitio?'
          )
        ) {
          return;
        }

        try {
          await syncAdminProductSource(
            product.id
          );

          await refreshAdminProduct(
            product.id
          );
        } catch (error) {
          showProductEditorError(
            editor,
            error
          );
        }
      }
    );

  editor
    .querySelector(
      '[data-cancel-public]'
    )
    ?.addEventListener(
      'click',
      () => {
        publicForm.hidden = true;
        publicView.hidden = false;
      }
    );

  editor
    .querySelector(
      '[data-edit-internal]'
    )
    ?.addEventListener(
      'click',
      () => {
        internalView.hidden = true;
        internalForm.hidden = false;
      }
    );

  editor
    .querySelector(
      '[data-cancel-internal]'
    )
    ?.addEventListener(
      'click',
      () => {
        internalForm.hidden = true;
        internalView.hidden = false;
      }
    );

  publicForm
    ?.addEventListener(
      'submit',
      async (event) => {
        event.preventDefault();

        const data =
          new FormData(publicForm);

        try {
          await saveAdminProduct(
            product.id,
            {
              publicFields: {
                title:
                  adminFormText(
                    data,
                    'title'
                  ),

                category:
                  adminFormText(
                    data,
                    'category'
                  ),

                description:
                  adminFormText(
                    data,
                    'description'
                  ),

                condition:
                  adminFormText(
                    data,
                    'condition'
                  ),

                conditionNotes:
                  adminFormText(
                    data,
                    'conditionNotes'
                  ),

                knownDefects:
                  adminFormText(
                    data,
                    'knownDefects'
                  ),

                includedAccessories:
                  adminFormLines(
                    data,
                    'includedAccessories'
                  ),

                askingPricePYG:
                  adminFormNumber(
                    data,
                    'askingPricePYG'
                  ),

                saleMode:
                  adminFormText(
                    data,
                    'saleMode'
                  ),

                depositPercent:
                  adminFormNumber(
                    data,
                    'depositPercent'
                  ),

                pickupAvailableDate:
                  adminFormNullableText(
                    data,
                    'pickupAvailableDate'
                  ),

                pickupWindowStart:
                  adminFormNullableText(
                    data,
                    'pickupWindowStart'
                  ),

                pickupWindowEnd:
                  adminFormNullableText(
                    data,
                    'pickupWindowEnd'
                  ),

                quantityTotal:
                  Math.max(
                    1,
                    adminFormNumber(
                      data,
                      'quantityTotal'
                    )
                  ),

                requiresVehicle:
                  data.has(
                    'requiresVehicle'
                  ),

                requiresLoadingHelp:
                  data.has(
                    'requiresLoadingHelp'
                  ),
              },
            }
          );

          await refreshAdminProduct(
            product.id
          );
        } catch (error) {
          showProductEditorError(
            editor,
            error
          );
        }
      }
    );

  internalForm
    ?.addEventListener(
      'submit',
      async (event) => {
        event.preventDefault();

        const data =
          new FormData(
            internalForm
          );

        try {
          await saveAdminProduct(
            product.id,
            {
              internalFields: {
                marketLowPYG:
                  adminFormNullableNumber(
                    data,
                    'marketLowPYG'
                  ),

                marketHighPYG:
                  adminFormNullableNumber(
                    data,
                    'marketHighPYG'
                  ),

                marketEstimatePYG:
                  adminFormNullableNumber(
                    data,
                    'marketEstimatePYG'
                  ),

                recommendedFastSalePricePYG:
                  adminFormNullableNumber(
                    data,
                    'recommendedFastSalePricePYG'
                  ),

                adminPriceFloorPYG:
                  adminFormNullableNumber(
                    data,
                    'adminPriceFloorPYG'
                  ),

                pricingConfidence:
                  adminFormNullableText(
                    data,
                    'pricingConfidence'
                  ),

                reviewFlag:
                  adminFormNullableText(
                    data,
                    'reviewFlag'
                  ),

                pricingResearch:
                  adminFormNullableText(
                    data,
                    'pricingResearch'
                  ),

                internalNotes:
                  adminFormNullableText(
                    data,
                    'internalNotes'
                  ),
              },
            }
          );

          await refreshAdminProduct(
            product.id
          );
        } catch (error) {
          showProductEditorError(
            editor,
            error
          );
        }
      }
    );

  editor
    .querySelector(
      '[data-photo-add]'
    )
    ?.addEventListener(
      'change',
      async (event) => {
        try {
          const files =
            Array.from(
              event.target.files || []
            );

          for (const file of files) {
            await uploadAdminProductPhoto(
              product,
              file,
              'add'
            );
          }

          await refreshAdminProduct(
            product.id
          );
        } catch (error) {
          showProductEditorError(
            editor,
            error
          );
        }
      }
    );

  editor
    .querySelectorAll(
      '[data-photo-primary]'
    )
    .forEach(
      (button) => {
        button.addEventListener(
          'click',
          async () => {
            try {
              await adminPhotoAction(
                product,
                {
                  action: 'primary',
                  target:
                    button.getAttribute(
                      'data-photo-primary'
                    ),
                }
              );

              await refreshAdminProduct(
                product.id
              );
            } catch (error) {
              showProductEditorError(
                editor,
                error
              );
            }
          }
        );
      }
    );

  editor
    .querySelectorAll(
      '[data-photo-delete]'
    )
    .forEach(
      (button) => {
        button.addEventListener(
          'click',
          async () => {
            const target =
              button.getAttribute(
                'data-photo-delete'
              );

            if (
              !window.confirm(
                '¿Eliminar esta foto del artículo?'
              )
            ) {
              return;
            }

            try {
              await adminPhotoAction(
                product,
                {
                  action: 'delete',
                  target,
                }
              );

              await refreshAdminProduct(
                product.id
              );
            } catch (error) {
              showProductEditorError(
                editor,
                error
              );
            }
          }
        );
      }
    );

  editor
    .querySelectorAll(
      '[data-photo-replace]'
    )
    .forEach(
      (button) => {
        button.addEventListener(
          'click',
          () => {
            const input =
              document.createElement(
                'input'
              );

            input.type = 'file';
            input.accept = 'image/*';

            input.addEventListener(
              'change',
              async () => {
                const file =
                  input.files?.[0];

                if (!file) {
                  return;
                }

                try {
                  await uploadAdminProductPhoto(
                    product,
                    file,
                    'replace',
                    button.getAttribute(
                      'data-photo-replace'
                    )
                  );

                  await refreshAdminProduct(
                    product.id
                  );
                } catch (error) {
                  showProductEditorError(
                    editor,
                    error
                  );
                }
              }
            );

            input.click();
          }
        );
      }
    );
}


function currentAdminImages(
  product
) {
  if (
    Array.isArray(product.images)
  ) {
    return product.images;
  }

  if (
    Array.isArray(
      product.live?.images
    )
  ) {
    return product.live.images;
  }

  return [];
}


async function saveAdminProduct(
  productId,
  fields
) {
  return adminFetch(
    '/.netlify/functions/admin-product',
    {
      method: 'POST',

      headers: {
        'content-type':
          'application/json',
      },

      body:
        JSON.stringify({
          productId,
          ...fields,
        }),
    }
  );
}

async function syncAdminProductSource(
  productId
) {
  return adminFetch(
    '/.netlify/functions/admin-sync-product-source',
    {
      method: 'POST',

      headers: {
        'content-type':
          'application/json',
      },

      body:
        JSON.stringify({
          productId,
        }),
    }
  );
}


async function adminPhotoAction(
  product,
  payload
) {
  return adminFetch(
    '/.netlify/functions/admin-product-photo',
    {
      method: 'POST',

      headers: {
        'content-type':
          'application/json',
      },

      body:
        JSON.stringify({
          productId:
            product.id,

          currentImages:
            currentAdminImages(
              product
            ),

          ...payload,
        }),
    }
  );
}


async function uploadAdminProductPhoto(
  product,
  file,
  action,
  target = null
) {
  const prepared =
    await prepareAdminImage(
      file
    );

  return adminPhotoAction(
    product,
    {
      action,
      target,

      fileName:
        file.name,

      contentType:
        prepared.contentType,

      base64:
        prepared.base64,
    }
  );
}


async function prepareAdminImage(
  file
) {
  const image =
    await adminLoadImage(
      file
    );

  const maxSide = 1800;

  const scale =
    Math.min(
      1,
      maxSide /
      Math.max(
        image.naturalWidth,
        image.naturalHeight
      )
    );

  const width =
    Math.max(
      1,
      Math.round(
        image.naturalWidth *
        scale
      )
    );

  const height =
    Math.max(
      1,
      Math.round(
        image.naturalHeight *
        scale
      )
    );

  const canvas =
    document.createElement(
      'canvas'
    );

  canvas.width = width;
  canvas.height = height;

  const context =
    canvas.getContext('2d');

  context.drawImage(
    image,
    0,
    0,
    width,
    height
  );

  const blob =
    await new Promise(
      (resolve, reject) => {
        canvas.toBlob(
          (result) => {
            if (result) {
              resolve(result);
            } else {
              reject(
                new Error(
                  'No se pudo preparar la foto.'
                )
              );
            }
          },
          'image/jpeg',
          0.84
        );
      }
    );

  const dataUrl =
    await adminBlobToDataUrl(
      blob
    );

  return {
    contentType:
      'image/jpeg',

    base64:
      dataUrl.split(',')[1],
  };
}


function adminLoadImage(
  file
) {
  return new Promise(
    (resolve, reject) => {
      const url =
        URL.createObjectURL(
          file
        );

      const image =
        new Image();

      image.onload =
        () => {
          URL.revokeObjectURL(
            url
          );

          resolve(image);
        };

      image.onerror =
        () => {
          URL.revokeObjectURL(
            url
          );

          reject(
            new Error(
              'No se pudo leer la foto.'
            )
          );
        };

      image.src = url;
    }
  );
}


function adminBlobToDataUrl(
  blob
) {
  return new Promise(
    (resolve, reject) => {
      const reader =
        new FileReader();

      reader.onload =
        () =>
          resolve(
            String(
              reader.result || ''
            )
          );

      reader.onerror =
        () =>
          reject(
            new Error(
              'No se pudo procesar la foto.'
            )
          );

      reader.readAsDataURL(
        blob
      );
    }
  );
}


async function refreshAdminProduct(
  productId
) {
  const activeTab =
    ADMIN_STATE.activeTab;

  await loadAdminDashboard();

  ADMIN_STATE.activeTab =
    activeTab;

  renderAdminTab();

  window.setTimeout(
    () => {
      document
        .querySelector(
          `[data-legacy-open="${CSS.escape(
            productId
          )}"]`
        )
        ?.click();
    },
    30
  );
}


function showProductEditorError(
  editor,
  error
) {
  const box =
    editor.querySelector(
      '[data-product-editor-error]'
    );

  if (!box) {
    return;
  }

  box.textContent =
    error instanceof Error
      ? error.message
      : 'No se pudo guardar.';

  box.hidden = false;
}


function adminFormText(
  data,
  key
) {
  return String(
    data.get(key) || ''
  ).trim();
}


function adminFormNullableText(
  data,
  key
) {
  const value =
    adminFormText(
      data,
      key
    );

  return value || null;
}


function adminFormNumber(
  data,
  key
) {
  const value =
    Number(
      data.get(key) || 0
    );

  return Number.isFinite(value)
    ? Math.max(
        0,
        Math.round(value)
      )
    : 0;
}


function adminFormNullableNumber(
  data,
  key
) {
  const raw =
    String(
      data.get(key) || ''
    ).trim();

  if (!raw) {
    return null;
  }

  const value =
    Number(raw);

  return Number.isFinite(value)
    ? Math.max(
        0,
        Math.round(value)
      )
    : null;
}


function adminFormLines(
  data,
  key
) {
  return String(
    data.get(key) || ''
  )
    .split(/\r?\n/)
    .map(
      (line) =>
        line.trim()
    )
    .filter(Boolean);
}




function legacyField(
  label,
  value
) {
  return `
    <div>
      <dt>
        ${adminEscape(
          label
        )}
      </dt>

      <dd>
        ${adminEscape(
          value ?? ''
        )}
      </dd>
    </div>
  `;
}


function renderPricingTab() {
  const target =
    document.getElementById(
      'admin-tab-content'
    );

  const query =
    ADMIN_STATE.pricingSearch
      .trim()
      .toLowerCase();

  const products =
    ADMIN_STATE.inventory
      .filter(
        (product) => {
          if (!query) {
            return true;
          }

          return adminProductHaystack(
            product
          ).includes(
            query
          );
        }
      )
      .sort(
        compareItemNumbers
      );

  target.innerHTML = `
    <section class="admin-content-v2">
      <div class="admin-section-heading-v2">
        <div>
          <span class="section-kicker">
            PRECIOS
          </span>

          <h2>
            Investigación y referencias
          </h2>

          <p>
            Conserva los precios y notas de investigación que estaban en el sistema anterior.
          </p>
        </div>

        <strong>
          ${products.length}
          artículos
        </strong>
      </div>

      <label class="admin-search-v2">
        <span>
          Buscar Item, nombre o categoría
        </span>

        <input
          id="pricing-search"
          type="search"
          value="${
            adminEscapeAttribute(
              ADMIN_STATE
                .pricingSearch
            )
          }"
          placeholder="Ej. Item 101, Samsung o cocina"
        >
      </label>

      <div class="pricing-table-wrap">
        <table class="pricing-table-v2">
          <thead>
            <tr>
              <th>
                Item
              </th>

              <th>
                Artículo
              </th>

              <th>
                Pedido
              </th>

              <th>
                Mercado
              </th>

              <th>
                Venta rápida
              </th>

              <th>
                Piso
              </th>

              <th>
                Confianza
              </th>
            </tr>
          </thead>

          <tbody>
            ${products
              .map(
                (product) => `
                  <tr>
                    <td>
                      ${adminFormatItem(
                        product.itemNumber
                      )}
                    </td>

                    <td>
                      <strong>
                        ${adminEscape(
                          product.title
                        )}
                      </strong>

                      <small>
                        ${adminEscape(
                          product.category
                        )}
                      </small>
                    </td>

                    <td>
                      ${adminMoney(
                        product
                          .askingPricePYG
                      )}
                    </td>

                    <td>
                      ${
                        product
                          .marketLowPYG !=
                          null &&
                        product
                          .marketHighPYG !=
                          null
                          ? `${adminMoney(
                              product
                                .marketLowPYG
                            )}–${adminMoney(
                              product
                                .marketHighPYG
                            )}`
                          : '—'
                      }
                    </td>

                    <td>
                      ${
                        product
                          .recommendedFastSalePricePYG !=
                        null
                          ? adminMoney(
                              product
                                .recommendedFastSalePricePYG
                            )
                          : '—'
                      }
                    </td>

                    <td>
                      ${
                        product
                          .adminPriceFloorPYG !=
                        null
                          ? adminMoney(
                              product
                                .adminPriceFloorPYG
                            )
                          : '—'
                      }
                    </td>

                    <td>
                      ${adminEscape(
                        product
                          .pricingConfidence ||
                        '—'
                      )}
                    </td>
                  </tr>
                `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </section>
  `;

  target
    .querySelector(
      '#pricing-search'
    )
    ?.addEventListener(
      'input',
      (event) => {
        ADMIN_STATE.pricingSearch =
          event.target.value;

        renderPricingTab();
      }
    );
}


function renderBatchesTab() {
  const target =
    document.getElementById(
      'admin-tab-content'
    );

  target.innerHTML = `
    <section class="admin-content-v2">
      <div class="admin-section-heading-v2">
        <div>
          <span class="section-kicker">
            LOTES
          </span>

          <h2>
            Historial de carga
          </h2>

          <p>
            Los registros originales se conservan separados por lote para que Volumen 3 pueda continuar sin renumerar.
          </p>
        </div>
      </div>

      <div class="batch-grid-v2">
        ${ADMIN_STATE.batches
          .map(
            (batch) => {
              const products =
                ADMIN_STATE.inventory.filter(
                  (product) =>
                    product.batchId ===
                    batch.id
                );

              const published =
                products.filter(
                  (product) =>
                    product.published
                ).length;

              return `
                <article>
                  <span class="section-kicker">
                    LOTE RECUPERADO
                  </span>

                  <h3>
                    ${adminEscape(
                      batch.name
                    )}
                  </h3>

                  <strong>
                    ${products.length}
                    artículos
                  </strong>

                  <p>
                    ${published}
                    publicados ·
                    ${
                      products.length -
                      published
                    }
                    pendientes
                  </p>

                  ${
                    batch.id ===
                    'volume2-2026-09'
                      ? `
                        <small>
                          Item 058–158 · 101 registros protegidos por la numeración original.
                        </small>
                      `
                      : ''
                  }
                </article>
              `;
            }
          )
          .join('')}

        <article class="future-batch-card">
          <span class="section-kicker">
            PRÓXIMO LOTE
          </span>

          <h3>
            Volumen 3
          </h3>

          <strong>
            Comienza después del último Item recuperado
          </strong>

          <p>
            Este será el lote para la próxima carga masiva de fotos y borradores asistidos por IA.
          </p>
        </article>
      </div>
    </section>
  `;
}


function printableFulfillmentBatches() {
  return ADMIN_STATE.fulfillmentBatches.filter(
    (batch) => !batch.mergedIntoBatchId && batch.items.length > 0
  );
}


function fulfillmentBatchesForFilter(filter = ADMIN_STATE.fulfillmentFilter) {
  return printableFulfillmentBatches().filter((batch) => filter === 'ALL' || (
    filter === 'UNDELIVERED'
      ? ['OPEN', 'PREPARED', 'LEGACY_FROZEN'].includes(batch.status)
      : batch.status === filter
  ));
}


function renderFulfillmentBatchSheet(batch, printable = printableFulfillmentBatches()) {
  if(batch.status==='CLOSED_OWNER_WITHDRAWAL')return `<article class="buyer-sheet"><h2>Retención personal — cerrada sin entrega</h2>
    <p>Los artículos fueron retenidos por David y María. No hubo intercambio real de dinero, venta a cliente ni entrega.</p>
    <p>Lote ${adminEscape(batch.fulfillmentBatchId)} · revisión ${Number(batch.revision)}</p>
    <ul>${batch.items.map(i=>`<li>${adminEscape(adminFormatItem(i.itemNumber))} · ${adminEscape(i.title)} · Cantidad ${Number(i.quantity)}</li>`).join('')}</ul>
    <p>El historial original se conserva. Esta planilla no admite acciones de entrega ni cambios.</p></article>`;
  const combineTargets = printable.filter((candidate) =>
    candidate.fulfillmentBatchId !== batch.fulfillmentBatchId &&
    candidate.buyerGroupId === batch.buyerGroupId &&
    candidate.timingKey === batch.timingKey &&
    candidate.status !== 'DELIVERED' && candidate.status !== 'CLOSED_OWNER_WITHDRAWAL'
  );
  const hasDifferentTimingForBuyer = printable.some(candidate =>
    candidate.fulfillmentBatchId !== batch.fulfillmentBatchId &&
    candidate.buyerGroupId === batch.buyerGroupId &&
    candidate.timingKey !== batch.timingKey &&
    candidate.status !== 'DELIVERED' && candidate.status !== 'CLOSED_OWNER_WITHDRAWAL');
  return `
  <article class="buyer-sheet" data-fulfillment-batch="${adminEscapeAttribute(batch.fulfillmentBatchId)}">
    <header>
      <span>COMPRADOR</span>
      <h2>${adminEscape(batch.displayName)}</h2>
      <strong>${adminEscape(batch.displayPhone || 'Sin teléfono')}</strong>
      <small>Identidad ${adminEscape(batch.buyerGroupId)}</small>
      <small>Lote ${adminEscape(batch.fulfillmentBatchId)} · revisión ${Number(batch.revision)}</small>
    </header>

    <div class="fulfillment-batch-meta">
      <strong>${adminEscape(batch.timingLabel)}</strong>
      <span class="fulfillment-status is-${adminEscapeAttribute(batch.status.toLowerCase())}">${adminEscape(fulfillmentStatusLabel(batch.status))}</span>
    </div>

    <table>
      <thead><tr><th>Artículo</th><th>Descripción</th><th>Cantidad</th><th>Pedido</th><th>Control</th></tr></thead>
      <tbody>
        ${batch.items.map((item) => `
          <tr>
            <td>${adminEscape(adminFormatItem(item.itemNumber))}</td>
            <td>${adminEscape(item.title)}</td>
            <td>${item.quantity == null ? 'Sin dato' : Number(item.quantity)}</td>
            <td>${adminEscape(item.orderId)}</td>
            <td class="buyer-sheet-checks">
              <span>☐ Preparado</span>
              <span>☐ Entregado</span>
              <button class="text-action fulfillment-item-action" type="button"
                data-separate-batch="${adminEscapeAttribute(batch.fulfillmentBatchId)}"
                data-separate-order="${adminEscapeAttribute(item.orderId)}"
                data-separate-product="${adminEscapeAttribute(item.productId)}">
                Separar artículo
              </button>
            </td>
          </tr>
        `).join('')}
      </tbody>
    </table>

    <div class="fulfillment-batch-actions">
      ${batch.status === 'OPEN' ? `
        <button class="primary-action" type="button" data-prepare-batch="${adminEscapeAttribute(batch.fulfillmentBatchId)}">
          Preparar e imprimir
        </button>
      ` : `
        <button class="primary-action" type="button" data-reprint-batch="${adminEscapeAttribute(batch.fulfillmentBatchId)}">
          Imprimir nuevamente
        </button>
      `}
      ${['PREPARED', 'LEGACY_FROZEN'].includes(batch.status) ? `
        <button class="secondary-action" type="button" data-deliver-batch="${adminEscapeAttribute(batch.fulfillmentBatchId)}">
          Marcar entregado
        </button>
      ` : ''}
      ${['PREPARED', 'LEGACY_FROZEN'].includes(batch.status) ? `
        <button class="secondary-action" type="button" data-reopen-batch="${adminEscapeAttribute(batch.fulfillmentBatchId)}">
          Reabrir lote
        </button>
      ` : ''}
      ${batch.status !== 'DELIVERED' && combineTargets.length ? `
        <label class="fulfillment-combine-control">
          <span>Combinar con</span>
          <select data-combine-target="${adminEscapeAttribute(batch.fulfillmentBatchId)}">
            <option value="">Seleccionar lote…</option>
            ${combineTargets.map((candidate) => `
              <option value="${adminEscapeAttribute(candidate.fulfillmentBatchId)}">
                ${adminEscape(candidate.fulfillmentBatchId)} · ${adminEscape(fulfillmentStatusLabel(candidate.status))}
              </option>
            `).join('')}
          </select>
        </label>
        <button class="secondary-action" type="button" data-combine-batch="${adminEscapeAttribute(batch.fulfillmentBatchId)}">
          Combinar lotes
        </button>
      ` : batch.status !== 'DELIVERED' ? `<p class="fulfillment-combine-explanation">${hasDifferentTimingForBuyer
        ? 'Los otros artículos de este comprador tienen un tipo de retiro diferente.'
        : 'No hay otra planilla compatible para este comprador y tipo de retiro.'}</p>` : ''}
    </div>
  </article>
  `;
}


function renderBuyerSheetsTab() {
  if (ADMIN_STATE.activeTab !== 'buyer-sheets') return;
  const target = document.getElementById('admin-tab-content');
  const printable = printableFulfillmentBatches();
  const matching = fulfillmentBatchesForFilter();

  target.innerHTML = `
    <section class="admin-content-v2 buyer-sheets-view">
      <div class="admin-section-heading-v2">
        <div>
          <span class="section-kicker">PLANILLAS DE INVENTARIO</span>
          <h2>Lotes de preparación por comprador</h2>
          <p>Cada planilla representa un lote persistido. Preparar congela sus artículos antes de imprimir.</p>
        </div>
        <strong aria-live="polite">${matching.length} planilla${matching.length === 1 ? '' : 's'}</strong>
      </div>

      ${ADMIN_STATE.fulfillmentError ? '<p class="form-error" role="alert">No se pudieron actualizar las planillas. Volvé a abrir Planillas para reintentar.</p>' : ''}
      <div class="fulfillment-batch-actions">
        <label class="fulfillment-combine-control">
          <span>Estado de las planillas</span>
          <select data-fulfillment-filter>
            ${[
              ['OPEN', 'Abiertos'], ['UNDELIVERED', 'Sin entregar'],
              ['PREPARED', 'Preparados'], ['DELIVERED', 'Entregados'], ['ALL', 'Todos'],
            ].map(([value, label]) => `<option value="${value}" ${ADMIN_STATE.fulfillmentFilter === value ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
        </label>
        ${ADMIN_STATE.fulfillmentFilter === 'OPEN' ? `
          <button class="primary-action" type="button" data-print-all-batches ${matching.length ? '' : 'disabled'}>
            ${ADMIN_STATE.fulfillmentPreparing ? 'Preparando…' : 'Imprimir todos'}
          </button>
        ` : ''}
      </div>

      <div class="buyer-sheet-list">
        ${matching.length ? matching.map((batch) => renderFulfillmentBatchSheet(batch, printable)).join('') : '<div class="admin-empty-v2">No hay planillas para este filtro.</div>'}
      </div>
    </section>
  `;

  target.querySelector('[data-fulfillment-filter]').addEventListener('change', (event) => {
    ADMIN_STATE.fulfillmentFilter = event.target.value;
    renderBuyerSheetsTab();
  });
  target.querySelector('[data-print-all-batches]')?.addEventListener('click', prepareAndPrintAllFulfillmentBatches);
  if (ADMIN_STATE.fulfillmentPreparing) {
    target.querySelectorAll('button, select').forEach((control) => { control.disabled = true; });
  }
  target.querySelectorAll('[data-prepare-batch]').forEach((button) => {
    button.addEventListener('click', () => prepareAndPrintFulfillmentBatch(
      button.getAttribute('data-prepare-batch')
    ));
  });
  target.querySelectorAll('[data-reprint-batch]').forEach((button) => {
    button.addEventListener('click', () => printFulfillmentBatch(
      button.getAttribute('data-reprint-batch')
    ));
  });
  target.querySelectorAll('[data-deliver-batch]').forEach((button) => {
    button.addEventListener('click', () => deliverFulfillmentBatch(
      button.getAttribute('data-deliver-batch')
    ));
  });
  target.querySelectorAll('[data-reopen-batch]').forEach((button) => {
    button.addEventListener('click', () => reopenFulfillmentBatch(
      button.getAttribute('data-reopen-batch')
    ));
  });
  target.querySelectorAll('[data-combine-batch]').forEach((button) => {
    button.addEventListener('click', () => combineFulfillmentBatch(
      button.getAttribute('data-combine-batch')
    ));
  });
  target.querySelectorAll('[data-separate-batch]').forEach((button) => {
    button.addEventListener('click', () => separateFulfillmentItem({
      batchId: button.getAttribute('data-separate-batch'),
      orderId: button.getAttribute('data-separate-order'),
      productId: button.getAttribute('data-separate-product'),
    }));
  });
}


function fulfillmentStatusLabel(status) {
  return ({
    OPEN: 'Abierto',
    PREPARED: 'Preparado',
    DELIVERED: 'Entregado',
    LEGACY_FROZEN: 'Histórico congelado',
    CLOSED_OWNER_WITHDRAWAL: 'Retención personal — cerrada sin entrega',
  })[status] || status;
}


function fulfillmentBatchById(batchId) {
  return ADMIN_STATE.fulfillmentBatches.find(
    (batch) => batch.fulfillmentBatchId === batchId
  );
}


function setAdminFulfillmentBatches(batches) {
  ADMIN_STATE.fulfillmentBatches = batches;
  const printableCount = batches.filter(batch => !batch.mergedIntoBatchId && batch.items.length > 0).length;
  const badge = document.querySelector('[data-admin-tab="buyer-sheets"] span');
  if (badge) badge.textContent = String(printableCount);
}


async function refreshFulfillmentBatches() {
  if (ADMIN_STATE.fulfillmentRequest) return;
  const request = { token: ADMIN_STATE.token };
  ADMIN_STATE.fulfillmentRequest = request;
  try {
    const batches = await fetchFulfillmentBatches();
    if (ADMIN_STATE.fulfillmentRequest === request && ADMIN_STATE.token === request.token) {
      ADMIN_STATE.fulfillmentError = false;
      setAdminFulfillmentBatches(batches);
    }
  } catch {
    if (ADMIN_STATE.fulfillmentRequest === request && ADMIN_STATE.token === request.token) {
      ADMIN_STATE.fulfillmentError = true;
    }
  } finally {
    if (ADMIN_STATE.fulfillmentRequest === request) {
      ADMIN_STATE.fulfillmentRequest = null;
      if (ADMIN_STATE.token === request.token) renderBuyerSheetsTab();
    }
  }
}


async function updateFulfillmentBatch(payload) {
  const result = await adminFetch('/api/admin/fulfillment-batches', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const byId = new Map(ADMIN_STATE.fulfillmentBatches.map(
    (batch) => [batch.fulfillmentBatchId, batch]
  ));
  for (const batch of result.changedBatches || []) {
    byId.set(batch.fulfillmentBatchId, batch);
  }
  ADMIN_STATE.fulfillmentRequest = null;
  ADMIN_STATE.fulfillmentError = false;
  setAdminFulfillmentBatches([...byId.values()]);
  renderBuyerSheetsTab();
  if (result.committed && payload.action === 'DELIVER') {
    // Fetch after the commit, even if an older order read is still in flight.
    await refreshAdminOrders({ afterDelivery: true });
  }
  return result;
}


async function prepareAndPrintFulfillmentBatch(batchId) {
  const batch = fulfillmentBatchById(batchId);
  if (ADMIN_STATE.fulfillmentPreparing || !batch || !window.confirm('Preparar congela esta planilla antes de imprimir. ¿Continuar?')) return;
  ADMIN_STATE.fulfillmentPreparing = true;
  renderBuyerSheetsTab();
  try {
    await updateFulfillmentBatch({
      action: 'PREPARE',
      batchId,
      expectedRevision: batch.revision,
    });
    printFulfillmentBatch(batchId);
  } catch (error) {
    alert(error instanceof Error ? error.message : 'No se pudo preparar el lote.');
  } finally {
    ADMIN_STATE.fulfillmentPreparing = false;
    renderBuyerSheetsTab();
  }
}


async function prepareAndPrintAllFulfillmentBatches() {
  if (ADMIN_STATE.fulfillmentPreparing || ADMIN_STATE.fulfillmentFilter !== 'OPEN') return;
  // Keep the selected revisions fixed throughout this job, even as PREPARE rerenders the list.
  const selected = fulfillmentBatchesForFilter('OPEN').map(({ fulfillmentBatchId, revision }) => ({
    fulfillmentBatchId, revision,
  }));
  if (!selected.length || !window.confirm(
    `Preparar e imprimir ${selected.length} planillas abiertas. Se congelarán sus artículos. ¿Continuar?`
  )) return;
  const prepared = [];
  ADMIN_STATE.fulfillmentPreparing = true;
  renderBuyerSheetsTab();
  try {
    for (const batch of selected) {
      const result = await updateFulfillmentBatch({
        action: 'PREPARE',
        batchId: batch.fulfillmentBatchId,
        expectedRevision: batch.revision,
      });
      const snapshot = result.changedBatches?.find((changed) =>
        changed.fulfillmentBatchId === batch.fulfillmentBatchId && changed.status === 'PREPARED'
      );
      if (!snapshot) throw new Error('La respuesta no confirmó la preparación. Actualizá para verificar el lote.');
      prepared.push(snapshot);
    }
  } catch (error) {
    const failed = selected[prepared.length];
    alert([
      'Se detuvo la preparación.',
      `Preparados (${prepared.length}): ${prepared.map((batch) => batch.fulfillmentBatchId).join(', ') || 'ninguno'}.`,
      `Sin preparación confirmada: ${failed.fulfillmentBatchId}. Verificá su estado antes de reintentar.`,
      `No intentados: ${selected.slice(prepared.length + 1).map((batch) => batch.fulfillmentBatchId).join(', ') || 'ninguno'}.`,
      error instanceof Error ? error.message : 'No se pudo preparar el lote.',
      prepared.length ? 'Los lotes preparados se conservan y se imprimirán juntos.' : 'No hay lotes preparados confirmados para imprimir.',
      'No se revirtió ninguna preparación.',
    ].join('\n'));
  } finally {
    ADMIN_STATE.fulfillmentPreparing = false;
    renderBuyerSheetsTab();
  }
  if (prepared.length) {
    try {
      printFulfillmentBatches(prepared);
    } catch (error) {
      alert('Los lotes siguen preparados. Usá el filtro Preparados para volver a imprimir. ' +
        (error instanceof Error ? error.message : 'No se pudo abrir la impresión.'));
    }
  }
}


async function deliverFulfillmentBatch(batchId) {
  const batch = fulfillmentBatchById(batchId);
  if (!batch) return;
  const isHistorical = batch.status === 'LEGACY_FROZEN';
  const confirmation = isHistorical
    ? '¿Confirmar que este lote histórico ya fue entregado? Esta acción registra la entrega sin reabrir ni volver a preparar el lote.'
    : '¿Confirmar que este lote fue entregado?';
  if (!window.confirm(confirmation)) return;
  const payload = { action: 'DELIVER', batchId, expectedRevision: batch.revision };
  if (isHistorical) payload.confirmFrozen = true;
  try {
    await updateFulfillmentBatch(payload);
  } catch (error) {
    if (!isHistorical && error.code === 'DELIVERY_PAYMENT_EVIDENCE_REQUIRED') {
      if (!window.confirm('Autorizar entrega como propietario\n\nEl registro de pago no permite confirmar la cobertura de todos los artículos. ¿Confirmás que autorizás la entrega física? Esta autorización queda en el historial y no registra pagos ni cambia saldos.')) return;
      const reason = window.prompt('Motivo breve de la autorización (obligatorio, hasta 500 caracteres):');
      if (reason === null) return;
      if (!reason.trim() || reason.trim().length > 500) {
        alert('Ingresá un motivo de entre 1 y 500 caracteres. No se registró la entrega.');
        return;
      }
      try {
        await updateFulfillmentBatch({ ...payload, ownerDeliveryAuthorization: { confirmed: true, reason: reason.trim() } });
      } catch (authorizationError) {
        alert(authorizationError instanceof Error ? authorizationError.message : 'No se pudo autorizar la entrega.');
      }
      return;
    }
    alert(error instanceof Error ? error.message : 'No se pudo marcar el lote como entregado.');
  }
}


async function reopenFulfillmentBatch(batchId) {
  const batch = fulfillmentBatchById(batchId);
  if (!batch || !window.confirm('Reabrir permite que nuevas compras compatibles entren en este lote. ¿Continuar?')) return;
  try {
    await updateFulfillmentBatch({ action: 'REOPEN', batchId, expectedRevision: batch.revision });
  } catch (error) {
    alert(error instanceof Error ? error.message : 'No se pudo reabrir el lote.');
  }
}


async function combineFulfillmentBatch(batchId) {
  const source = fulfillmentBatchById(batchId);
  const targetId = document.querySelector(
    `[data-combine-target="${CSS.escape(batchId)}"]`
  )?.value;
  const target = fulfillmentBatchById(targetId);
  if (!source || !target) {
    alert('Seleccioná el lote de destino.');
    return;
  }
  if (!window.confirm('Combinar moverá todos los artículos al lote seleccionado. ¿Continuar?')) return;
  try {
    await updateFulfillmentBatch({
      action: 'COMBINE',
      batchId,
      targetBatchId: targetId,
      expectedRevision: source.revision,
      expectedTargetRevision: target.revision,
      confirmFrozen: source.status !== 'OPEN' || target.status !== 'OPEN',
    });
  } catch (error) {
    alert(error instanceof Error ? error.message : 'No se pudieron combinar los lotes.');
  }
}


async function separateFulfillmentItem({ batchId, orderId, productId }) {
  const batch = fulfillmentBatchById(batchId);
  if (!batch || !window.confirm('¿Separar este artículo en otro lote del mismo comprador?')) return;
  try {
    await updateFulfillmentBatch({
      action: 'SEPARATE',
      batchId,
      orderId,
      productIds: [productId],
      expectedRevision: batch.revision,
      confirmFrozen: batch.status !== 'OPEN',
    });
  } catch (error) {
    alert(error instanceof Error ? error.message : 'No se pudo separar el artículo.');
  }
}


function printFulfillmentBatch(batchId) {
  const batch = fulfillmentBatchById(batchId);
  if (batch) printFulfillmentBatches([batch]);
}


function printFulfillmentBatches(batches) {
  if (!batches.length) return;
  document.getElementById('buyer-sheet-print-root')?.remove();
  const printRoot = document.createElement('div');
  printRoot.id = 'buyer-sheet-print-root';
  // Render persisted snapshots independently of the selected filter and live Admin DOM.
  printRoot.innerHTML = batches.map((batch) => renderFulfillmentBatchSheet(batch, [])).join('');
  printRoot.querySelectorAll('.fulfillment-batch-actions, .fulfillment-item-action').forEach(
    (element) => element.remove()
  );
  document.body.append(printRoot);
  document.body.classList.add('printing-buyer-sheet');
  const cleanup = () => {
    document.body.classList.remove('printing-buyer-sheet');
    printRoot.remove();
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup, { once: true });
  try {
    window.print();
  } catch (error) {
    cleanup();
    throw error;
  }
}


let ADMIN_LEGACY_REVIEW_SUCCESS = '';


function renderOrdersTab({ preserveDetails = false } = {}) {
  const target =
    document.getElementById(
      'admin-tab-content'
    );

  const openDetail = preserveDetails
    ? target.querySelector('[data-admin-detail]:not([hidden])') : null;
  const reconciliation = preserveDetails
    ? document.getElementById('admin-legacy-reconciliation-review') : null;

  const normalizedSearch = adminNormalizeSearch(
    ADMIN_STATE.orderSearch
  );

  const cancelledCount = ADMIN_STATE.orders.filter(
    (order) => order.status === 'CANCELLED'
  ).length;

  const visibleOrders = ADMIN_STATE.orders.filter(
    (order) => {
      if (normalizedSearch) {
        return adminOrderSearchText(order).includes(
          normalizedSearch
        );
      }

      return adminOrderMatchesFilter(
        order,
        ADMIN_STATE.orderFilter
      );
    }
  );

  const rows =
    visibleOrders.length
      ? visibleOrders
          .map(
            (order) => `
              <article
                class="admin-order-row-v2"
                data-order-row="${
                  adminEscapeAttribute(
                    order.id
                  )
                }"
              >
                <div>
                  <strong>
                    ${adminEscape(
                      order.id
                    )}
                  </strong>

                  <span>
                    ${adminEscape(
                      order.buyer
                        ?.name ||
                      ''
                    )}
                  </span>

                  <small>
                    ${new Date(
                      order.createdAt
                    ).toLocaleString(
                      'es-PY'
                    )}
                  </small>
                </div>

                <div>
                  ${adminIsOwnerRetention(order) ? '<strong>Retención personal — sin dinero ni entrega</strong>' : `
                  <span>
                    Total del pedido:
                    <strong>${adminMoney(order.totals?.totalPYG)}</strong>
                  </span>

                  <span>
                    Pagado:
                    <strong>${adminMoney(order.paidAmountPYG || 0)}</strong>
                  </span>

                  <span>
                    Saldo:
                    <strong>${adminMoney(order.remainingBalancePYG ?? order.totals?.totalPYG ?? 0)}</strong>
                  </span>

                  <span>
                    ${order.status === 'AWAITING_INITIAL_PAYMENT' && order.holdExpiresAt
                      ? `Esperando transferencia - reservado hasta ${adminEscape(adminOrderDeadline(order.holdExpiresAt))}`
                      : adminStatus(order.status)}
                  </span>
                  ${order.fullyDelivered === true ? '<strong>Entrega completa</strong>'
                    : order.deliveredProductIds?.length ? '<strong>Entrega parcial</strong>' : ''}
                  `}
                </div>

                <button
                  class="secondary-action"
                  type="button"
                  data-admin-open="${
                    adminEscapeAttribute(
                      order.id
                    )
                  }"
                  aria-expanded="false"
                >
                  Abrir pedido
                </button>

                <div
                  class="admin-inline-detail"
                  data-admin-detail="${
                    adminEscapeAttribute(
                      order.id
                    )
                  }"
                  hidden
                ></div>
              </article>
            `
          )
          .join('')
      : `
        <div class="admin-empty-v2">
          ${ADMIN_STATE.orders.length
            ? 'No hay pedidos que coincidan con esta búsqueda o filtro.'
            : 'Todavía no hay pedidos en este entorno.'}
        </div>
      `;

  target.innerHTML = `
    <section class="admin-content-v2">
      <div class="admin-section-heading-v2">
        <div>
          <span class="section-kicker">
            BANDEJA DE PEDIDOS
          </span>

          <h2>
            Reservas y ventas
          </h2>

          <p>
            Comprobantes, pagos confirmados y seguimiento del comprador.
          </p>
        </div>

        <strong>
          ${ADMIN_STATE.orders.length}
          pedido${
            ADMIN_STATE.orders.length ===
            1
              ? ''
              : 's'
          }
        </strong>
      </div>

      <div class="admin-order-tools-v2">
        <button id="admin-refresh-orders" class="secondary-action" type="button">Actualizar pedidos</button>
        <p id="admin-orders-updated" role="status"></p>
        <p id="admin-orders-refresh-error" class="form-error" role="alert" hidden></p>
      </div>

      <section class="admin-content-v2" id="admin-legacy-reconciliation-review">
        <h3>Reconciliación histórica revisada</h3>
        <p>Cargando pagos aprobados…</p>
      </section>

      <div class="admin-order-tools-v2">
        <label class="admin-search-v2">
          <span>Buscar en todos los pedidos</span>
          <input
            type="search"
            value="${adminEscapeAttribute(ADMIN_STATE.orderSearch)}"
            placeholder="N.º de pedido, nombre, teléfono o correo electrónico"
            data-admin-order-search
          >
        </label>

        <div class="admin-order-filters-v2" aria-label="Filtrar pedidos por estado">
          ${[
            ['ACTIVE', 'Activos (retiro pendiente)'],
            ['WAITING', 'Esperando pago'],
            ['RECEIPT', 'Comprobante recibido'],
            ['PAID', 'Pagados'],
            ['CANCELLED', 'Cancelados'],
            ['ALL', 'Todos'],
          ].map(([value, label]) => `
            <button
              class="${ADMIN_STATE.orderFilter === value ? 'primary-action' : 'secondary-action'}"
              type="button"
              data-admin-order-filter="${value}"
              aria-pressed="${ADMIN_STATE.orderFilter === value}"
            >
              ${label}
            </button>
          `).join('')}
        </div>

        ${ADMIN_STATE.orderFilter === 'CANCELLED'
          ? `<button class="secondary-action" type="button" data-admin-cancelled-toggle="ACTIVE">Ocultar pedidos cancelados</button>`
          : ADMIN_STATE.orderFilter === 'ALL'
            ? ''
            : `<button class="secondary-action" type="button" data-admin-cancelled-toggle="CANCELLED">Mostrar pedidos cancelados (${cancelledCount})</button>`}
      </div>

      <div class="admin-order-list-v2">
        ${rows}
      </div>
    </section>
  `;

  if (reconciliation) {
    document.getElementById('admin-legacy-reconciliation-review').replaceWith(reconciliation);
  } else {
    loadLegacyReconciliationReviewQueue();
  }
  if (openDetail) {
    const orderId = CSS.escape(openDetail.getAttribute('data-admin-detail'));
    target.querySelector(`[data-admin-detail="${orderId}"]`)?.replaceWith(openDetail);
    renderAdminItemDelivery(openDetail, openDetail.getAttribute('data-admin-detail'));
    const button = target.querySelector(`[data-admin-open="${orderId}"]`);
    if (button) {
      button.setAttribute('aria-expanded', 'true');
      button.textContent = 'Cerrar pedido';
    }
  }
  updateOrdersRefreshStatus();
  target.querySelector('#admin-refresh-orders')?.addEventListener('click', () => refreshAdminOrders());

  target
    .querySelectorAll(
      '[data-admin-open]'
    )
    .forEach(
      (button) => {
        button.addEventListener(
          'click',
          function () {
            openAdminOrder(
              button.getAttribute(
                'data-admin-open'
              )
            );
          }
        );
      }
    );

  target
    .querySelector('[data-admin-order-search]')
    ?.addEventListener('input', function (event) {
      ADMIN_STATE.orderSearch = event.target.value;
      renderOrdersTab();
      const input = document.querySelector('[data-admin-order-search]');
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    });

  target
    .querySelectorAll('[data-admin-order-filter]')
    .forEach((button) => {
      button.addEventListener('click', function () {
        ADMIN_STATE.orderFilter = button.getAttribute('data-admin-order-filter');
        renderOrdersTab();
      });
    });

  target
    .querySelector('[data-admin-cancelled-toggle]')
    ?.addEventListener('click', function (event) {
      ADMIN_STATE.orderFilter = event.currentTarget.getAttribute('data-admin-cancelled-toggle');
      ADMIN_STATE.orderSearch = '';
      renderOrdersTab();
    });
}


function renderLegacyReviewGroup(title, entries) {
  if (!entries.length) return '';
  return `
    <section class="admin-order-list-v2">
      <h4>${adminEscape(title)}</h4>
      ${entries.map(entry => `
        <article class="legacy-review-card" data-legacy-review-card>
          <div class="legacy-review-identity">
            <span><strong>Pedido:</strong> <span class="legacy-review-order-id">${adminEscape(entry.orderId)}</span></span>
            <span><strong>Cliente:</strong> ${adminEscape(entry.customer)}</span>
          </div>
          <div class="legacy-review-details">
            <span>Importe: <strong>${adminMoney(entry.amountPYG)}</strong></span>
            <span>Origen actual: <strong>${adminEscape(entry.currentSource)}</strong></span>
            <span>Base propuesta: <strong>${adminEscape(entry.basis)}</strong></span>
            <span>Pago: <strong class="legacy-review-payment-id">${adminEscape(entry.paymentId)}</strong></span>
            <span>Evidencia: ${adminEscape(entry.evidenceLabel)}</span>
          </div>
          <div class="legacy-review-note">
            <strong>Nota interna propuesta:</strong>
            <p>${adminEscape(entry.proposedNote)}</p>
          </div>
          <div class="legacy-review-actions">
            ${entry.receiptAvailable ? `
              <button class="secondary-action" type="button"
                data-legacy-review-receipt
                data-order-id="${adminEscapeAttribute(entry.orderId)}"
                data-payment-id="${adminEscapeAttribute(entry.paymentId)}">
                Ver comprobante / evidencia
              </button>
            ` : ''}
            ${entry.state === 'READY' ? `
              <button class="primary-action" type="button"
                data-confirm-legacy-review
                data-order-id="${adminEscapeAttribute(entry.orderId)}"
                data-payment-id="${adminEscapeAttribute(entry.paymentId)}"
                data-customer="${adminEscapeAttribute(entry.customer)}"
                data-amount="${adminEscapeAttribute(entry.amountPYG)}">
                Confirmar reconciliación
              </button>
            ` : `<strong role="alert">${adminEscape(entry.stateMessage)}</strong>`}
          </div>
          <p class="form-error legacy-review-error" data-legacy-review-error role="alert" hidden></p>
        </article>
      `).join('')}
    </section>
  `;
}


async function loadLegacyReconciliationReviewQueue() {
  const target = document.getElementById('admin-legacy-reconciliation-review');
  if (!target) return;
  try {
    const data = await adminFetch('/api/admin/legacy-reconciliation-review');
    const priority = data.queue.filter(entry => entry.section === 'PRIORITY');
    const ordinary = data.queue.filter(entry => entry.section === 'ORDINARY');
    const special = data.queue.filter(entry => entry.section === 'SPECIAL');
    const remaining = Number(data.remaining || 0);
    const approvedCount = Number(data.approvedCount || 0);
    const reconciledCount = Math.max(approvedCount - remaining, 0);
    const queueStatus =
      `${remaining} pendiente${remaining === 1 ? '' : 's'} de ` +
      `${approvedCount} aprobado${approvedCount === 1 ? '' : 's'} · ` +
      `${reconciledCount} ya reconciliado${reconciledCount === 1 ? '' : 's'}`;
    target.innerHTML = `
      <div class="admin-section-heading-v2">
        <div>
          <span class="section-kicker">LIMPIEZA TEMPORAL</span>
          <h3>Reconciliación histórica revisada</h3>
          <p>Cada pago requiere confirmación individual. No se infieren importes.</p>
        </div>
        <strong class="legacy-review-count">${adminEscape(queueStatus)}</strong>
      </div>
      ${ADMIN_LEGACY_REVIEW_SUCCESS
        ? `<p role="status"><strong>${adminEscape(ADMIN_LEGACY_REVIEW_SUCCESS)}</strong></p>`
        : ''}
      ${data.queue.length
        ? `${renderLegacyReviewGroup('Prioridad: señas con saldo pendiente', priority)}
           ${renderLegacyReviewGroup('Pagos ordinarios con comprobante revisado', ordinary)}
           ${renderLegacyReviewGroup('Casos especiales confirmados', special)}`
        : '<p><strong>Todos los pagos aprobados fueron reconciliados.</strong></p>'}
    `;

    target.querySelectorAll('[data-legacy-review-receipt]').forEach(button => {
      button.addEventListener('click', () => viewAdminReceipt(
        button.dataset.orderId,
        button.dataset.paymentId
      ));
    });

    target.querySelectorAll('[data-confirm-legacy-review]').forEach(button => {
      button.addEventListener('click', async () => {
        const orderId = button.dataset.orderId;
        const paymentId = button.dataset.paymentId;
        const customer = button.dataset.customer;
        const amountPYG = Number(button.dataset.amount);
        const confirmed = window.confirm(
          `¿Confirmar la reconciliación de ${customer}, pedido ${orderId}, por ${adminMoney(amountPYG)}?`
        );
        if (!confirmed) return;
        const card = button.closest('[data-legacy-review-card]');
        const errorBox = card?.querySelector('[data-legacy-review-error]');
        if (errorBox) errorBox.hidden = true;
        button.disabled = true;
        try {
          await adminFetch('/api/admin/legacy-reconciliation-review', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ orderId, paymentId, ownerConfirmed: true }),
          });
          ADMIN_LEGACY_REVIEW_SUCCESS =
            `${customer} · ${orderId} · ${adminMoney(amountPYG)} reconciliado correctamente.`;
          ADMIN_STATE.orders = await fetchAdminOrders();
          ADMIN_STATE.stats = buildAdminStats(ADMIN_STATE.orders, ADMIN_STATE.inventory);
          renderOrdersTab();
        } catch (error) {
          button.disabled = false;
          if (errorBox) {
            errorBox.textContent = error instanceof Error
              ? error.message
              : 'No se pudo reconciliar este pago.';
            errorBox.hidden = false;
          }
        }
      });
    });
  } catch (error) {
    target.innerHTML = `
      <h3>Reconciliación histórica revisada</h3>
      <p class="form-error" role="alert">${adminEscape(
        error instanceof Error ? error.message : 'No se pudo cargar la revisión.'
      )}</p>
    `;
  }
}


function adminNormalizeSearch(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}


function adminOrderSearchText(order) {
  return adminNormalizeSearch([
    order.id,
    order.buyer?.name,
    order.buyer?.phone,
    order.buyer?.email,
  ].join(' '));
}


function adminOrderMatchesFilter(order, filter) {
  if(adminIsOwnerRetention(order))return filter==='ALL';
  const status = order.status;
  const cancelled = status === 'CANCELLED';
  const awaitingReceipt = !cancelled && (order.hasPendingPayment || [
    'RECEIPT_RECEIVED', 'FINAL_RECEIPT_RECEIVED', 'VERIFYING_PAYMENT',
  ].includes(status));
  const awaitingPayment = !cancelled && !awaitingReceipt && (order.remainingBalancePYG == null
    ? ['AWAITING_INITIAL_PAYMENT', 'DEPOSIT_CONFIRMED', 'BALANCE_DUE'].includes(status)
    : order.remainingBalancePYG > 0);

  const groups = {
    ACTIVE: !cancelled && order.fullyDelivered !== true,
    WAITING: awaitingPayment,
    RECEIPT: awaitingReceipt,
    PAID: !awaitingPayment && !awaitingReceipt && [
      'PAYMENT_CONFIRMED', 'PAID_IN_FULL', 'READY_TO_SCHEDULE', 'PICKUP_SCHEDULED', 'PICKED_UP',
    ].includes(status),
    CANCELLED: cancelled,
    ALL: true,
  };

  return groups[filter] ?? groups.ACTIVE;
}


async function openAdminOrder(
  orderId
) {
  const root =
    document.getElementById(
      'admin-tab-content'
    );

  const target =
    root?.querySelector(
      `[data-admin-detail="${CSS.escape(
        orderId
      )}"]`
    );

  const button =
    root?.querySelector(
      `[data-admin-open="${CSS.escape(
        orderId
      )}"]`
    );

  if (
    !target ||
    !button
  ) {
    return;
  }

  const alreadyOpen =
    !target.hidden;

  root
    .querySelectorAll(
      '.admin-inline-detail'
    )
    .forEach(
      (detail) => {
        detail.hidden = true;
        detail.innerHTML = '';
      }
    );

  root
    .querySelectorAll(
      '[data-admin-open]'
    )
    .forEach(
      (openButton) => {
        openButton.setAttribute(
          'aria-expanded',
          'false'
        );

        openButton.textContent =
          'Abrir pedido';
      }
    );

  if (alreadyOpen) {
    return;
  }

  target.hidden = false;

  target.innerHTML = `
    <p>
      Cargando pedido…
    </p>
  `;

  button.setAttribute(
    'aria-expanded',
    'true'
  );

  button.textContent =
    'Cerrar pedido';

  try {
    const data =
      await adminFetch(
        `/api/admin/order?id=${encodeURIComponent(
          orderId
        )}`
      );

    renderAdminOrderDetail(
      data.order,
      target
    );
  } catch (error) {
    target.innerHTML = `
      <p class="form-error">
        ${adminEscape(
          error instanceof Error
            ? error.message
            : 'No se pudo abrir el pedido.'
        )}
      </p>
    `;
  }
}


function renderAdminItemDelivery(target, orderId) {
  const order = ADMIN_STATE.orders.find(candidate => candidate.id === orderId);
  if (!Array.isArray(order?.deliveredProductIds)) return;
  const delivered = new Set(order.deliveredProductIds);
  target.querySelectorAll('[data-admin-item-delivery]').forEach(label => {
    const productId = label.getAttribute('data-admin-item-delivery');
    label.textContent = delivered.has(productId) ? 'Entregado en Planillas' : 'Sin entrega confirmada';
    label.hidden = false;
  });
}


function renderAdminOrderDetail(
  order,
  target
) {
  if(adminIsOwnerRetention(order)){
    target.innerHTML=`<section class="admin-detail-card" role="status"><h2>Retención personal — sin dinero ni entrega</h2>
      <p>${adminEscape(order.id)} · Los cuatro artículos fueron retenidos por David y María. No hubo intercambio real de dinero.</p>
      <ul>${(order.items||[]).map(i=>`<li>${adminEscape(adminFormatItem(i.itemNumber))} · ${adminEscape(i.title)} · Cantidad ${Number(i.quantity)}</li>`).join('')}</ul>
      <h3>Evidencia histórica conservada</h3>
      <p>Los siguientes importes son registros originales; no representan dinero realmente recibido o devuelto.</p>
      <ul>${(order.payments||[]).map(p=>`<li>Pago registrado originalmente: ${adminMoney(p.amountPYG)} · ${adminEscape(p.id)}</li>`).join('')}
      ${(order.paymentAdjustments||[]).map(a=>`<li>Ajuste registrado originalmente: ${adminMoney(a.amountPYG)} · ${adminEscape(a.id)} · ${adminEscape(a.internalNote||'')}</li>`).join('')}</ul>
      <p>Corrección: ${adminEscape(order.ownerRetention.correctionId)} · Aprobación: ${adminEscape(order.ownerRetention.approvalReference||'')}.</p>
      <p>Fotos, comprobantes y auditoría original se conservan. El lote está cerrado sin entrega.</p></section>`;
    return;
  }
  const fulfillmentParts = Array.isArray(order.fulfillments) && order.fulfillments.length
    ? order.fulfillments
    : [{ timingKey: 'IMMEDIATE', timingLabel: 'Retiro', items: order.items || [],
        dueNowPYG: order.totals?.dueNowPYG || 0, futureBalancePYG: order.totals?.futureBalancePYG || 0,
        eligible: false, status: 'WAITING_FOR_CURRENT_PAYMENT' }];
  const items = fulfillmentParts.map(part => `
    <article class="admin-fulfillment-part ${part.timingKey === 'IMMEDIATE' ? 'is-immediate' : 'is-delayed'}">
      <header>
        <div><span class="section-kicker">${adminEscape(part.timingLabel).toUpperCase()}</span>
          <strong>Consultá la habilitación de cada artículo en la sección Retiros.</strong></div>
        <div><span>A pagar ahora: ${adminMoney(part.dueNowPYG)}</span>
          ${Number(part.futureBalancePYG || 0) > 0 ? `<span>Saldo futuro de estos artículos: ${adminMoney(part.futureBalancePYG)}</span>` : ''}</div>
      </header>
      <ul>${(part.items || []).map(item => {
        const delayed = item.saleMode === 'DELAYED';
        const pickupWindow = adminPickupWindow(item);
        return `<li class="admin-order-item ${delayed ? 'is-delayed' : 'is-immediate'}">
          <strong>${adminEscape(adminFormatItem(item.itemNumber))} · ${adminEscape(item.title)}</strong><br>
          <span>Cantidad: ${item.quantity}</span>
          <strong data-admin-item-delivery="${adminEscapeAttribute(typeof item.productId === 'string' ? item.productId.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '') : '')}" hidden></strong>
          ${delayed ? `<span> · Seña ${Number(item.depositPercent || 0)}%</span>` : ''}
          ${delayed && pickupWindow ? `<span> · Retiro: ${adminEscape(pickupWindow)}</span>` : ''}
        </li>`;
      }).join('')}</ul>
    </article>
  `).join('');

  const payments = order.payments || [];
  const paymentNotes = order.paymentNotes || [];
  const paymentAdjustments = order.paymentAdjustments || [];
  const nonVoidedConfirmedPayments = payments.filter(payment =>
    payment.verificationStatus === 'CONFIRMED' && payment.voidedAt == null);
  const pendingPayment = payments.find(payment => payment.verificationStatus === 'PENDING');
  const grossOrderTotal = Number(order.grossOrderTotalPYG ?? order.totals?.totalPYG ?? 0);
  const paidAmount = Number(order.paidAmountPYG || 0);
  const refundedAmount = Number(order.refundedAmountPYG || 0);
  const adjustedOrderTotal = Number(order.adjustedOrderTotalPYG ?? grossOrderTotal);
  const netReceived = Number(order.netReceivedPYG ?? paidAmount);
  const remainingBalance = Number(order.remainingBalancePYG ?? order.totals?.totalPYG ?? 0);
  const dueNow = Number(order.totals?.dueNowPYG ?? order.totals?.totalPYG ?? 0);
  const depositShortfall = Number(order.depositShortfallPYG ??
    Math.max(0, Math.min(adjustedOrderTotal, dueNow) - Math.max(0, netReceived)));
  const expectedNow = Number(order.expectedNowPYG ?? remainingBalance);
  const overpayment = Number(order.overpaymentPYG ?? Math.max(0, netReceived - adjustedOrderTotal));
  const paymentState = String(order.paymentState || 'UNPAID');
  const hasLegacyAssumedPayments = Boolean(order.hasLegacyAssumedPayments ?? payments.some(payment =>
    payment.verificationStatus === 'CONFIRMED' && payment.voidedAt == null &&
    (!payment.amountSource || payment.amountSource === 'LEGACY_ASSUMED')));
  const safeRefundableAmount = Math.max(0, Math.min(adjustedOrderTotal, netReceived));
  const canRecordAdjustment = order.status !== 'CANCELLED' && safeRefundableAmount > 0;
  const buyerGroup = ADMIN_STATE.buyerGroups.find(
    (group) => group.orders.some((candidate) => candidate.id === order.id)
  );
  const buyerGroupOrder = buyerGroup?.orders.find(
    (candidate) => candidate.id === order.id
  );
  const buyerGroupOtherOrders = (buyerGroup?.orders || []).filter(candidate => candidate.id !== order.id);
  const buyerGroupTargets = ADMIN_STATE.buyerGroups.filter(group => group.buyerGroupId !== buyerGroup?.buyerGroupId);

  const canCancel = !order.initialPaymentConfirmedAt &&
    ['AWAITING_INITIAL_PAYMENT', 'RESERVATION_EXPIRED', 'RECEIPT_RECEIVED', 'VERIFYING_PAYMENT'].includes(order.status);

  const canUploadReceipt = !pendingPayment && remainingBalance > 0 &&
    ['AWAITING_INITIAL_PAYMENT', 'RESERVATION_EXPIRED', 'DEPOSIT_CONFIRMED'].includes(order.status);

  const paymentHistory = payments.map((payment, index) => {
    const expectedAmount = adminExpectedPaymentAmount(
      order,
      payment,
      paidAmount,
      remainingBalance,
      dueNow
    );

    const confirmedAmount = payment.verificationStatus === 'CONFIRMED'
      ? Number(payment.amountPYG ?? expectedAmount)
      : 0;
    const voided = payment.voidedAt != null;
    const amountSource = payment.amountSource || 'LEGACY_ASSUMED';
    const historicalPayment = payment.verificationStatus === 'CONFIRMED' &&
      ['LEGACY_ASSUMED', 'LEGACY_RECONCILED', 'LEGACY_OPENING_CREDIT'].includes(amountSource);
    const legacyAssumed = historicalPayment && !voided && amountSource === 'LEGACY_ASSUMED';
    const voidEligible = historicalPayment && !voided && nonVoidedConfirmedPayments.length > 1;
    const voidNote = paymentNotes.find(note =>
      note.id === payment.voidNoteId &&
      note.kind === 'LEGACY_PAYMENT_VOID' &&
      note.relatedPaymentId === payment.id);
    const relatedPrivateNotes = paymentNotes.filter(note =>
      note.relatedPaymentId === payment.id && note.kind !== 'LEGACY_PAYMENT_VOID');

    return `
      <article class="admin-payment-entry">
        <strong>Comprobante ${index + 1}</strong>
        <span>Tipo: <strong>${adminPaymentType(payment.type)}</strong></span>
        <span>A pagar con este comprobante: <strong>${adminMoney(expectedAmount)}</strong></span>
        <span>${voided ? 'Importe original conservado' : 'Confirmado con este comprobante'}: <strong>${adminMoney(confirmedAmount)}</strong></span>
        <span>Pagado confirmado del pedido: <strong>${adminMoney(paidAmount)}</strong></span>
        <span>Saldo pendiente del pedido: <strong>${adminMoney(remainingBalance)}</strong></span>
        ${voided
          ? `<strong role="status">ANULADO — pago histórico duplicado</strong>
             <span>Anulado el ${adminEscape(adminOrderDeadline(payment.voidedAt))}</span>`
          : `<span>${payment.verificationStatus === 'CONFIRMED' ? 'Pago verificado' : 'Pendiente de verificación'}</span>`}
        ${payment.confirmedAt ? `<span>Confirmado: ${adminEscape(new Date(Number(payment.confirmedAt)).toLocaleString('es-PY'))}</span>` : ''}
        ${voidNote ? `<p><strong>Nota interna de auditoría:</strong> ${adminEscape(voidNote.text)}</p>` : ''}
        ${relatedPrivateNotes.map(note =>
          `<p><strong>Nota interna (${adminEscape(note.kind)}):</strong> ${adminEscape(note.text)}</p>`).join('')}
        ${legacyAssumed ? '<strong role="alert">Importe histórico asumido: requiere reconciliación antes de otro pago.</strong>' : ''}
        ${payment.receipt?.uploadedBy === 'ADMIN' ? '<span>Comprobante cargado por el vendedor</span>' : ''}
        ${payment.receipt ? `<button class="secondary-action" type="button" data-view-receipt="${adminEscape(payment.id)}">Ver comprobante</button>` : ''}
        ${legacyAssumed ? `
          <form data-reconcile-payment data-payment-id="${adminEscapeAttribute(payment.id)}">
            <label><span>Importe histórico establecido (PYG)</span>
              <input name="reconciledAmountPYG" type="number" min="1" step="1" inputmode="numeric" value="${confirmedAmount}" required>
            </label>
            <label><span>Base de la reconciliación</span>
              <select name="basis" required>
                <option value="ACTUAL_VERIFIED">Monto comprobado en banco/comprobante</option>
                <option value="SELLER_APPROVED_CREDIT">Crédito histórico aprobado por el vendedor</option>
              </select>
            </label>
            <label><span>Nota interna obligatoria</span>
              <textarea name="internalNote" maxlength="2000" required></textarea>
            </label>
            <p class="form-error" data-payment-reconciliation-error hidden></p>
            <button class="secondary-action" type="submit">Reconciliar pago histórico</button>
          </form>
        ` : ''}
        ${voidEligible ? `
          <form data-void-legacy-payment
            data-payment-id="${adminEscapeAttribute(payment.id)}"
            data-payment-amount="${adminEscapeAttribute(confirmedAmount)}">
            <label><span>Nota interna obligatoria para la anulación</span>
              <textarea name="internalNote" maxlength="2000" required></textarea>
            </label>
            <p class="form-error" data-payment-void-error hidden></p>
            <button class="secondary-action" type="submit">Anular pago histórico duplicado</button>
          </form>
        ` : ''}
      </article>
    `;
  }).join('');

  const adjustmentHistory = paymentAdjustments.map(adjustment => `
    <article class="admin-payment-entry">
      <strong>Ajuste de precio posterior a la venta</strong>
      <span>Importe reembolsado: <strong>${adminMoney(adjustment.amountPYG)}</strong></span>
      <span>Registrado: ${adminEscape(adminOrderDeadline(adjustment.createdAt))}</span>
      <p><strong>Nota interna de auditoría:</strong> ${adminEscape(adjustment.internalNote)}</p>
    </article>
  `).join('');

  target.innerHTML = `
    <section class="admin-order-detail-v2">
      <span class="section-kicker">
        PEDIDO
      </span>

      <h2>
        ${adminEscape(
          order.id
        )}
      </h2>

      <div class="order-detail-columns">
        <div>
          <section class="admin-detail-card">
          <h3>1. Pedido y comprador</h3>
          <p>
            <strong>
              ${adminEscape(
                order.buyer
                  ?.name ||
                ''
              )}
            </strong>

            <br>

            WhatsApp:
            ${adminEscape(
              order.buyer
                ?.phone ||
              ''
            )}
          </p>

          ${
            order.buyer
              ?.email
              ? `
                <p>
                  Correo electrónico:
                  ${adminEscape(
                    order.buyer
                      .email
                  )}
                </p>
              `
              : ''
          }

          <p>
            Estado:
            <strong>
              ${order.status === 'AWAITING_INITIAL_PAYMENT' && order.holdExpiresAt
                ? `Esperando transferencia - reservado hasta ${adminEscape(adminOrderDeadline(order.holdExpiresAt))}`
                : adminStatus(order.status)}
            </strong>
          </p>

          ${order.status === 'RESERVATION_EXPIRED' ? `
            <div class="admin-expired-reservation" role="status">
              <strong>RESERVA VENCIDA</strong>
              <span>No indiques al cliente que transfiera hasta recuperar el inventario completo.</span>
            </div>
          ` : ''}
          </section>

          <section class="admin-detail-card">
            <h3>2. Artículos y retiro</h3>
            <div class="admin-fulfillment-parts">${items}</div>
          </section>
        </div>

        <section class="admin-detail-card">
          <h3>3. Estado financiero</h3>
          <dl class="admin-summary-list">
            <div>
              <dt>TOTAL ORIGINAL</dt>

              <dd>
                ${adminMoney(
                  grossOrderTotal
                )}
              </dd>
            </div>

            <div>
              <dt>SEÑA / A PAGAR AHORA</dt>

              <dd>
                ${adminMoney(
                  dueNow
                )}
              </dd>
            </div>

            <div>
              <dt>PAGADO CONFIRMADO</dt>

              <dd>
                ${adminMoney(
                  paidAmount
                )}
              </dd>
            </div>

            <div>
              <dt>REEMBOLSADO / AJUSTADO</dt>
              <dd>${adminMoney(refundedAmount)}</dd>
            </div>

            <div>
              <dt>TOTAL AJUSTADO</dt>
              <dd>${adminMoney(adjustedOrderTotal)}</dd>
            </div>

            <div>
              <dt>NETO RETENIDO</dt>
              <dd>${adminMoney(netReceived)}</dd>
            </div>

            <div><dt>ESPERADO AHORA</dt><dd>${adminMoney(expectedNow)}</dd></div>
            <div><dt>FALTANTE DE SEÑA</dt><dd>${adminMoney(depositShortfall)}</dd></div>
            <div><dt>ESTADO FINANCIERO</dt><dd>${adminPaymentState(paymentState)}</dd></div>

            <div>
              <dt>SALDO PENDIENTE</dt>

              <dd>
                ${adminMoney(
                  remainingBalance
                )}
              </dd>
            </div>
            ${overpayment > 0 ? `<div><dt>SOBREPAGO</dt><dd><strong>${adminMoney(overpayment)}</strong></dd></div>` : ''}
          </dl>
        </section>
      </div>

      <section class="admin-buyer-group-card">
        <h3>4. Comprador y agrupación</h3>
        <p>
          Comprador vinculado:
          <strong>${adminEscape(buyerGroup?.displayName || order.buyer?.name || '')}</strong>
          · ${adminEscape(buyerGroup?.displayPhone || order.buyer?.phone || '')}
        </p>
        <small>
          ${buyerGroupOrder?.assignmentMode === 'MANUAL_SEPARATE'
            ? 'Este pedido se mantiene separado por decisión manual.'
            : buyerGroupOrder?.assignmentMode === 'MANUAL_MERGE'
              ? 'Este pedido fue combinado manualmente.'
              : 'Asignación automática conservadora: nombre y teléfono deben coincidir.'}
        </small>
        <p>Otros pedidos vinculados: ${buyerGroupOtherOrders.length
          ? buyerGroupOtherOrders.map(candidate => `<strong>${adminEscape(candidate.id)}</strong>`).join(', ')
          : 'ninguno'}.</p>
        <div class="admin-buyer-group-actions">
          <label><span>Combinar este grupo con otro comprador</span>
            <select data-buyer-group-target>
              <option value="">Seleccioná un comprador y revisá sus pedidos…</option>
              ${buyerGroupTargets.map(group => `<option value="${adminEscapeAttribute(group.buyerGroupId)}">
                ${adminEscape(group.displayName)} · ${adminEscape(group.displayPhone || 'sin teléfono')} · pedidos ${group.orders.map(candidate => adminEscape(candidate.id)).join(', ')}
              </option>`).join('')}
            </select>
          </label>
          <button class="secondary-action" type="button" data-merge-buyer-group>Combinar los grupos seleccionados</button>
          <button class="secondary-action" type="button" data-separate-buyer-group>Mantener solo este pedido en un grupo separado</button>
        </div>
        <p class="form-error" data-buyer-group-error hidden></p>
      </section>

      ${order.status === 'CANCELLED' ? '<p role="status"><strong>Pedido cancelado</strong>. Los artículos fueron liberados y volvieron a estar disponibles. El pedido se conserva para consulta.</p>' : ''}

      <section class="admin-detail-card" id="admin-pickup-editor"><h3>5. Retiros</h3><p>Cargando horarios…</p></section>

      <div class="order-detail-actions">
        ${paymentHistory ? `<section class="admin-payment-history admin-detail-card"><h3>6. Historial de pagos</h3>${paymentHistory}</section>` : ''}
        ${
          canUploadReceipt
              ? `
                <form class="admin-detail-card" data-admin-receipt-upload>
                  <h3>7. Comprobantes / registrar pago</h3>
                  <label>
                    <span>${paidAmount > 0 ? 'Subir comprobante del saldo' : 'Subir comprobante recibido'}</span>
                    <input type="file" name="file" accept="image/jpeg,image/png,image/webp,application/pdf" required>
                  </label>
                  <small>JPEG, PNG, WebP o PDF. Máximo 3 MB.</small>
                  <p>La carga registra el comprobante, pero no confirma el pago.</p>
                  ${order.status === 'RESERVATION_EXPIRED' ? '<p>Antes de aceptar el archivo, el sistema intentará recuperar todos los artículos de forma atómica.</p>' : ''}
                  <p class="form-error" data-admin-receipt-error hidden></p>
                  <button class="primary-action" type="submit">Cargar comprobante por el cliente</button>
                </form>
              `
              : !paymentHistory ? `
              <span>
                Todavía no hay comprobante.
              </span>
            ` : ''
        }

        ${pendingPayment && hasLegacyAssumedPayments ? `
          <div class="admin-expired-reservation" role="alert">
            <strong>CONFIRMACIÓN BLOQUEADA</strong>
            <span>Reconciliá primero todos los pagos históricos asumidos.</span>
          </div>
        ` : ''}
        ${pendingPayment && !hasLegacyAssumedPayments ? `
          <form class="admin-detail-card" data-confirm-payment-form data-payment-id="${adminEscapeAttribute(pendingPayment.id)}">
            <h3>7. Comprobantes / registrar pago</h3>
            <h4>Confirmar importe realmente recibido</h4>
            <p>Total ajustado: <strong>${adminMoney(adjustedOrderTotal)}</strong> · Esperado ahora: <strong>${adminMoney(expectedNow)}</strong> · Pagado: <strong>${adminMoney(paidAmount)}</strong> · Saldo: <strong>${adminMoney(remainingBalance)}</strong></p>
            <label><span>Clasificación</span>
              <select name="paymentType" required>
                ${paidAmount > 0
                  ? '<option value="FINAL">Pago adicional / del saldo</option>'
                  : Number(order.totals?.futureBalancePYG || 0) > 0
                    ? '<option value="DEPOSIT">Seña</option><option value="FULL">Pago total</option>'
                    : '<option value="FULL">Pago total</option>'}
              </select>
            </label>
            <label><span>Importe real verificado en PYG</span>
              <input name="verifiedAmountPYG" type="number" min="1" step="1" inputmode="numeric" required>
            </label>
            <div class="admin-payment-entry" data-payment-preview>
              <strong>Ingresá el importe para ver el resultado.</strong>
            </div>
            <div data-partial-approval hidden>
              <label><input name="approvePartialPayment" type="checkbox"> Aprobar pago parcial</label>
              <label><span>Nota interna obligatoria de la excepción</span><textarea name="internalNote" maxlength="2000"></textarea></label>
            </div>
            <label data-overpayment-approval hidden><input name="acknowledgeOverpayment" type="checkbox"> Confirmo que verifiqué este sobrepago y deseo registrar el importe completo.</label>
            <p class="form-error" data-confirm-payment-error hidden></p>
            <button class="primary-action" type="submit">Confirmar pago verificado</button>
          </form>
        ` : ''}

        ${adjustmentHistory || canRecordAdjustment ? `
          <section class="admin-payment-history admin-detail-card">
            <h3>8. Ajustes y reembolsos</h3>
            ${adjustmentHistory || '<p>Todavía no hay ajustes registrados.</p>'}
            ${canRecordAdjustment ? `
              <form data-post-sale-adjustment>
                <label><span>Importe del reembolso / ajuste (PYG)</span>
                  <input name="amountPYG" type="number" min="1" max="${adminEscapeAttribute(safeRefundableAmount)}"
                    step="1" inputmode="numeric" required>
                </label>
                <label><span>Tipo</span>
                  <select name="kind" required>
                    <option value="POST_SALE_PRICE_ADJUSTMENT">Ajuste de precio posterior a la venta</option>
                  </select>
                </label>
                <label><span>Nota interna obligatoria</span>
                  <textarea name="internalNote" maxlength="2000" required></textarea>
                </label>
                <small>Máximo reembolsable actualmente: ${adminMoney(safeRefundableAmount)}</small>
                <p class="form-error" data-post-sale-adjustment-error hidden></p>
                <button class="secondary-action" type="submit">Registrar reembolso / ajuste posterior a la venta</button>
              </form>
            ` : ''}
          </section>
        ` : ''}

        <div class="admin-detail-card"><h3>9. Acciones / contacto</h3>
        <button class="secondary-action" type="button" data-copy-private-order-link>Copiar enlace privado del pedido</button>
        <p data-private-order-link-status role="status"></p>
        ${canCancel ? `
          <div>
            <button class="secondary-action" type="button" data-cancel-order>
              CANCELAR PEDIDO Y LIBERAR ARTÍCULOS
            </button>
            <p>No se puede usar después de confirmar el pago.</p>
          </div>
        ` : ''}
        <a
          class="secondary-action"
          target="_blank"
          rel="noreferrer"
          href="https://wa.me/${String(
            order.buyer
              ?.phone ||
            ''
          ).replace(/\D/g, '')}?text=${encodeURIComponent(
            `Hola ${order.buyer?.name || ''}, te escribo por tu pedido ${order.id}.`
          )}"
        >
          Escribir al comprador
        </a></div>
      </div>
    </section>
  `;

  renderAdminItemDelivery(target, order.id);
  setupAdminPickup(order);
  target.querySelector('[data-copy-private-order-link]')?.addEventListener('click', event =>
    copyAdminPrivateOrderLink(order.id, event.currentTarget, target.querySelector('[data-private-order-link-status]')));

  const updateBuyerGroup = async (action, targetBuyerGroupId = null) => {
    const errorBox = target.querySelector('[data-buyer-group-error]');
    errorBox.hidden = true;
    try {
      const result = await adminFetch('/api/admin/assign-buyer-group', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderId: order.id, action, targetBuyerGroupId }),
      });
      ADMIN_STATE.buyerGroups = result.buyerGroups || ADMIN_STATE.buyerGroups;
      const [refreshed, fulfillmentBatches] = await Promise.all([
        adminFetch(`/api/admin/order?id=${encodeURIComponent(order.id)}`),
        fetchFulfillmentBatches(),
      ]);
      ADMIN_STATE.fulfillmentRequest = null;
      ADMIN_STATE.fulfillmentError = false;
      ADMIN_STATE.fulfillmentBatches = fulfillmentBatches;
      const printableCount = fulfillmentBatches.filter(
        batch => !batch.mergedIntoBatchId && batch.items.length > 0
      ).length;
      const planillasBadge = document.querySelector('[data-admin-tab="buyer-sheets"] span');
      if (planillasBadge) planillasBadge.textContent = String(printableCount);
      renderAdminOrderDetail(refreshed.order, target);
    } catch (error) {
      errorBox.textContent = error instanceof Error ? error.message : 'No se pudo actualizar el comprador.';
      errorBox.hidden = false;
    }
  };
  target.querySelector('[data-merge-buyer-group]')?.addEventListener('click', () => {
    const targetId = target.querySelector('[data-buyer-group-target]')?.value || '';
    const destination = ADMIN_STATE.buyerGroups.find(group => group.buyerGroupId === targetId);
    if (!destination) {
      const errorBox = target.querySelector('[data-buyer-group-error]');
      errorBox.textContent = 'Seleccioná el comprador con el que querés combinar este grupo.';
      errorBox.hidden = false;
      return;
    }
    const sourceOrders = (buyerGroup?.orders || []).map(candidate => candidate.id).join(', ');
    const destinationOrders = destination.orders.map(candidate => candidate.id).join(', ');
    if (window.confirm(`Se combinarán los pedidos ${sourceOrders} con el comprador ${destination.displayName} (${destinationOrders}). ¿Continuar?`)) {
      updateBuyerGroup('MERGE', targetId);
    }
  });
  target.querySelector('[data-separate-buyer-group]')?.addEventListener('click', () => {
    if (window.confirm(`El pedido ${order.id} quedará deliberadamente separado de los demás pedidos de este comprador. ¿Continuar?`)) {
      updateBuyerGroup('SEPARATE');
    }
  });

  target.querySelectorAll('[data-view-receipt]').forEach(button => {
    button.addEventListener('click', () => viewAdminReceipt(order.id, button.dataset.viewReceipt));
  });

  target.querySelectorAll('[data-reconcile-payment]').forEach(form => {
    form.addEventListener('submit', event => reconcileAdminPayment(event, order.id, form.dataset.paymentId));
  });

  target.querySelectorAll('[data-void-legacy-payment]').forEach(form => {
    form.addEventListener('submit', event => voidAdminLegacyDuplicatePayment(
      event,
      order.id,
      form.dataset.paymentId,
      Number(form.dataset.paymentAmount)
    ));
  });

  target.querySelector('[data-post-sale-adjustment]')?.addEventListener('submit', event =>
    recordAdminPostSaleAdjustment(event, order.id));

  const confirmationForm = target.querySelector('[data-confirm-payment-form]');
  if (confirmationForm) {
    const amountInput = confirmationForm.elements.verifiedAmountPYG;
    const preview = confirmationForm.querySelector('[data-payment-preview]');
    const partialApproval = confirmationForm.querySelector('[data-partial-approval]');
    const overpaymentApproval = confirmationForm.querySelector('[data-overpayment-approval]');
    const updatePreview = () => {
      const amount = Number(amountInput.value);
      if (!Number.isSafeInteger(amount) || amount <= 0) {
        preview.innerHTML = '<strong>Ingresá un importe entero mayor que cero.</strong>';
        partialApproval.hidden = true;
        overpaymentApproval.hidden = true;
        return;
      }
      const resultingPaid = paidAmount + amount;
      const resultingNet = resultingPaid - refundedAmount;
      const requiredDeposit = Math.min(adjustedOrderTotal, dueNow);
      const resultingBalance = Math.max(0, adjustedOrderTotal - resultingNet);
      const resultingShortfall = Math.max(0, requiredDeposit - Math.max(0, resultingNet));
      const resultingOverpayment = Math.max(0, resultingNet - adjustedOrderTotal);
      const resultingState = resultingBalance === 0
        ? 'FULLY_PAID' : resultingShortfall > 0 ? 'PARTIALLY_PAID' : 'DEPOSIT_SATISFIED';
      preview.innerHTML = `<strong>Resultado</strong><span>Pagado: ${adminMoney(resultingPaid)}</span><span>Neto retenido: ${adminMoney(resultingNet)}</span><span>Saldo: ${adminMoney(resultingBalance)}</span><span>Faltante de seña: ${adminMoney(resultingShortfall)}</span><span>Estado: ${adminPaymentState(resultingState)}</span>`;
      partialApproval.hidden = resultingShortfall === 0;
      overpaymentApproval.hidden = resultingOverpayment === 0;
    };
    amountInput.addEventListener('input', updatePreview);
    confirmationForm.addEventListener('submit', async event => {
      event.preventDefault();
      const data = new FormData(confirmationForm);
      const errorBox = confirmationForm.querySelector('[data-confirm-payment-error]');
      errorBox.hidden = true;
      try {
        await confirmAdminPayment(order.id, confirmationForm.dataset.paymentId, {
          paymentType: data.get('paymentType'),
          verifiedAmountPYG: data.get('verifiedAmountPYG'),
          approvePartialPayment: data.get('approvePartialPayment') === 'on',
          acknowledgeOverpayment: data.get('acknowledgeOverpayment') === 'on',
          internalNote: data.get('internalNote'),
        });
      } catch (error) {
        errorBox.textContent = error instanceof Error ? error.message : 'No se pudo confirmar el pago.';
        errorBox.hidden = false;
      }
    });
  }

  target.querySelector('[data-admin-receipt-upload]')?.addEventListener('submit', async function (event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const errorBox = form.querySelector('[data-admin-receipt-error]');
    button.disabled = true;
    errorBox.hidden = true;
    try {
      const data = new FormData(form);
      data.set('orderId', order.id);
      const result = await adminFetch('/api/admin/upload-receipt', { method: 'POST', body: data });
      ADMIN_STATE.orders = ADMIN_STATE.orders.map(item => item.id === order.id ? result.order : item);
      ADMIN_STATE.stats = buildAdminStats(ADMIN_STATE.orders, ADMIN_STATE.inventory);
      renderOrdersTab();
      await openAdminOrder(order.id);
    } catch (error) {
      button.disabled = false;
      errorBox.textContent = error instanceof Error ? error.message : 'No se pudo cargar el comprobante.';
      errorBox.hidden = false;
    }
  });

  target.querySelector('[data-cancel-order]')?.addEventListener('click', async function (event) {
    if (!window.confirm('¿Cancelar este pedido y volver a poner los artículos disponibles? No se puede usar después de confirmar el pago.')) return;
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const result = await adminFetch('/api/admin/cancel-order', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orderId: order.id }),
      });
      ADMIN_STATE.orders = ADMIN_STATE.orders.map(item => item.id === order.id ? result.order : item);
      ADMIN_STATE.stats = buildAdminStats(ADMIN_STATE.orders, ADMIN_STATE.inventory);
      renderOrdersTab();
      await openAdminOrder(order.id);
    } catch (error) {
      button.disabled = false;
      alert(error instanceof Error ? error.message : 'No se pudo cancelar el pedido.');
    }
  });

}

async function copyAdminPrivateOrderLink(orderId, button, status) {
  button.disabled = true;
  status.textContent = '';
  try {
    const result = adminFetch(`/api/admin/order-link?id=${encodeURIComponent(orderId)}`);
    const link = result.then(data => data.privateOrderLink);
    // Clipboard permission may fail before its deferred data is consumed.
    link.catch(() => {});
    if (typeof ClipboardItem === 'function' && typeof navigator.clipboard?.write === 'function') {
      await navigator.clipboard.write([
        new ClipboardItem({ 'text/plain': link.then(text => new Blob([text], { type: 'text/plain' })) }),
      ]);
    } else {
      await navigator.clipboard.writeText(await link);
    }
    status.textContent = 'Enlace privado copiado. Podés pegarlo en WhatsApp.';
  } catch {
    status.textContent = 'No se pudo copiar el enlace privado. Intentá de nuevo.';
  } finally {
    button.disabled = false;
  }
}

async function loadUpcomingPickups() {
  const target = document.getElementById('admin-upcoming-pickups');
  if (!target) return;
  try {
    const data = await adminFetch('/api/admin/pickup');
    target.innerHTML = `<h2>Próximos retiros</h2>${data.upcoming.length ? groupRetiroAppointments(data.upcoming).map(retiroAppointmentCard).join('') : '<p>No hay retiros próximos.</p>'}`;
    bindRetirosOrders(target);
  } catch (error) { target.innerHTML = `<h2>Próximos retiros</h2><p>${adminEscape(error.message)}</p>`; }
}

async function setupAdminPickup(order, notice = '') {
  const target = document.getElementById('admin-pickup-editor');
  if (!target) return;
  try {
    const data = await adminFetch(`/api/admin/pickup?id=${encodeURIComponent(order.id)}`);
    target.innerHTML = `<h3>5. Retiros</h3><p>Hora de Paraguay. Nuevos turnos de una hora en el agendamiento habitual.</p>
      ${data.normalWindow ? `<p>Disponibilidad habitual de los artículos pendientes: ${adminEscape(data.normalWindow.startDate)} a ${adminEscape(data.normalWindow.endDate)}.</p>` : ''}
      ${notice ? `<p role="status">${adminEscape(notice)}</p>` : ''}
      ${data.editor ? ownerPickupEditorMarkup(data.editor) : ''}<div class="admin-pickup-parts">
      <p>Agendar no confirma pagos, modifica saldos ni autoriza una entrega anticipada. David y María deben verificar las obligaciones de pago antes de entregar los artículos.</p>
      ${(data.fulfillments || []).map(part => {
        const appointment = part.appointment?.status === 'SCHEDULED' ? part.appointment : null;
        return `<article class="admin-pickup-part" data-admin-pickup-part="${adminEscapeAttribute(part.timingKey)}">
          <h4>Disponibilidad original: ${adminEscape(part.timingLabel)}</h4>
          <p>Artículos: ${(part.items || []).map(item => adminEscape(adminFormatItem(item.itemNumber))).join(', ')}</p>
          ${appointment ? `<p><strong>Agendado:</strong> ${adminEscape(appointment.slotKey.replace('|', ' · '))}</p>` : '<p>Sin horario agendado.</p>'}
          ${appointment ? `<p>Items agendados: ${(part.items || []).filter(item => appointment.itemIds == null || appointment.itemIds.includes(item.productId)).map(item => adminEscape(adminFormatItem(item.itemNumber))).join(', ')}. El turno existente se conserva.</p>` : ''}
          ${part.writesPaused ? '<p role="status">Cambios de retiros y decisiones por artículo pausados. Los registros existentes se conservan.</p>' : ''}
          <p>Inmediatos: pago total confirmado. Posteriores: seña acordada confirmada y saldo antes del retiro. Si Admin confirma el total acordado del pedido sin ambigüedades, se cumple el requisito de pago para los artículos pendientes sin asignaciones separadas. Subir un comprobante no habilita el agendamiento.</p>
          <ul>${(part.itemEligibility || []).map(item => `<li>${adminEscape(adminFormatItem(part.items.find(i => i.productId === item.productId)?.itemNumber))}: ${item.delivered ? 'Ya entregado' : item.schedulingEligible ? 'Pago requerido confirmado' : 'Pendiente de pago, asignación o revisión'} · ${item.fundingSource === 'FULL_ORDER' ? 'Cubierto por pago total del pedido' : 'Asignado'} ${adminMoney(item.fundedPYG)} · Requerido ${item.requiredPYG == null ? 'Revisar acuerdo' : adminMoney(item.requiredPYG)}</li>`).join('')}</ul>
          ${part.schedulingEligible ? '<p><strong>Pago requerido confirmado para los artículos habilitados.</strong></p>' :
            part.itemEligibility?.length && part.itemEligibility.every(item => item.delivered) ? '<p>Todos los artículos de este grupo ya fueron entregados.</p>' :
              '<p>Sin agendamiento habitual para estos artículos. Revisá los pagos y la reserva.</p>'}
          ${!part.writesPaused && part.schedulingEligible && part.slots.length ? `<form data-admin-pickup-form>
            <fieldset><legend>Artículos para este retiro</legend>${(part.items || []).filter(item => (part.schedulableItemIds || []).includes(item.productId)).map(item => `<label><input type="checkbox" name="itemIds" value="${adminEscapeAttribute(item.productId)}"${!appointment || appointment.itemIds == null || appointment.itemIds.includes(item.productId) ? ' checked' : ''}> ${adminEscape(adminFormatItem(item.itemNumber))}</label>`).join('')}</fieldset>
            <label>Horario <select name="slotKey" required><option value="">Seleccioná fecha y horario</option>
              ${part.slots.map(slot =>
                `<option value="${adminEscapeAttribute(slot.key)}"${slot.selected ? ' selected' : ''}>${adminEscape(slot.key.replace('|', ' · '))}</option>`).join('')}</select></label>
            <button class="primary-action" type="submit">${appointment ? 'Cambiar este retiro' : 'Agendar este retiro'}</button>
          </form>` : ''}
          ${appointment && !part.writesPaused ? '<button class="secondary-action" type="button" data-admin-cancel-pickup>Cancelar este retiro</button>' : ''}
          <p class="form-error" data-admin-pickup-error role="alert" hidden></p>
        </article>`;
      }).join('')}</div>`;
    target.insertAdjacentHTML('beforeend', adminItemPaymentEditor(order, data.decisions || [], (data.fulfillments || []).some(part => part.writesPaused)));
    bindAdminItemPaymentEditor(target, order);
    if (data.editor) bindOwnerPickupEditor(target, order, data.editor);
    target.querySelectorAll('[data-admin-pickup-part]').forEach(partElement => {
      const timingKey = partElement.dataset.adminPickupPart;
      let saving = false;
      const save = async slotKey => {
        if (saving) return;
        const itemIds = slotKey ? new FormData(partElement.querySelector('form')).getAll('itemIds') : undefined;
        saving = true;
        const controls = partElement.querySelectorAll('button, select, input');
        controls.forEach(control => { control.disabled = true; });
        const error = partElement.querySelector('[data-admin-pickup-error]');
        error.hidden = true;
        try {
          await adminFetch('/api/admin/pickup', { method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ orderId: order.id, timingKey, slotKey,
              itemIds,
              expectedRevision: data.fulfillments.find(part => part.timingKey === timingKey)?.appointment?.revision ?? 0 }) });
          await setupAdminPickup(order);
          await loadUpcomingPickups();
        } catch (problem) { error.textContent = problem.message; error.hidden = false; }
        finally { saving = false; controls.forEach(control => { control.disabled = false; }); }
      };
      partElement.querySelector('form')?.addEventListener('submit', event => {
        event.preventDefault();
        save(new FormData(event.currentTarget).get('slotKey'));
      });
      partElement.querySelector('[data-admin-cancel-pickup]')?.addEventListener('click', () => save(null));
    });
  } catch (error) { target.innerHTML = `<h3>5. Retiros</h3><p>${adminEscape(error.message)}</p>`; }
}

function ownerPickupEditorMarkup(editor) {
  if (editor.writesPaused) return '<p role="status">Los cambios de retiros están pausados.</p>';
  const [current] = editor.orders;
  if (!current?.items.length) return '';
  const visits = current.appointments.filter(appointment => typeof appointment.ownerManaged === 'boolean');
  return `<section class="admin-pickup-part">
    <h4>Coordinar retiro como propietario</h4>
    <p>Elegí los artículos y el horario. Podés incluir otros pedidos del mismo comprador. Si un artículo ya tiene un turno, pasa al turno que guardes aquí.</p>
    <form data-owner-pickup-form>
      <label>Retiro <select name="visit"><option value="">Nuevo retiro coordinado</option>${visits.map(appointment => `<option value="${adminEscapeAttribute(appointment.timingKey)}">${adminEscape(appointment.slotKey.replace('|', ' · '))}${appointment.ownerException ? ' · Excepción autorizada por el propietario' : ''}</option>`).join('')}</select></label>
      ${editor.orders.map(candidate => `<fieldset data-owner-pickup-order="${adminEscapeAttribute(candidate.orderId)}">
        <legend>Pedido ${adminEscape(candidate.orderId)}</legend>
        ${candidate.items.map(item => `<label><input type="checkbox" name="itemIds" value="${adminEscapeAttribute(item.productId)}"${candidate === current && !item.delivered ? ' checked' : ''}>
          ${adminEscape(adminFormatItem(item.itemNumber))} · ${adminEscape(item.title || '')}${item.quantity > 1 ? ` × ${item.quantity}` : ''}
          · Disponibilidad original ${item.originalStart || item.originalEnd ? adminEscape([item.originalStart, item.originalEnd].filter(Boolean).join(' a ')) : item.saleMode === 'DELAYED' ? 'Retiro posterior' : 'Retiro inmediato'}
          · ${item.delivered ? 'Ya entregado · Solo para excepciones del propietario' : `Horario habitual ${adminEscape(item.window.startDate)} a ${adminEscape(item.window.endDate)}`}</label>`).join('')}
      </fieldset>`).join('')}
      <p data-owner-pickup-reference aria-live="polite"></p>
      <div class="retiro-time-fields"><label>Fecha<input type="date" name="date" required></label>
        <label>Inicio<input type="time" name="start" value="08:00" required></label>
        <label>Fin<input type="time" name="end" value="09:00" required></label></div>
      <p>Los horarios fuera de las reglas habituales se guardan como excepciones del propietario. Para finalizar a medianoche, elegí 00:00.</p>
      <button type="submit" class="primary-action">Guardar retiro</button>
      <button type="button" class="secondary-action" data-owner-pickup-cancel hidden>Cancelar retiro coordinado</button>
      <p class="form-error" data-owner-pickup-error role="alert" hidden></p>
    </form></section>`;
}

function bindOwnerPickupEditor(target, order, editor) {
  const form = target.querySelector('[data-owner-pickup-form]');
  if (!form) return;
  const visit = form.elements.namedItem('visit');
  const date = form.elements.namedItem('date');
  const start = form.elements.namedItem('start');
  const end = form.elements.namedItem('end');
  const cancel = form.querySelector('[data-owner-pickup-cancel]');
  const error = form.querySelector('[data-owner-pickup-error]');
  const reference = form.querySelector('[data-owner-pickup-reference]');
  const groups = [...form.querySelectorAll('[data-owner-pickup-order]')];
  const setItems = (group, candidate, appointment) => {
    for (const input of group.querySelectorAll('input')) {
      input.checked = visit.value ? Boolean(appointment?.itemIds.includes(input.value)) :
        candidate.orderId === order.id && !candidate.items.find(item => item.productId === input.value)?.delivered;
    }
  };
  const selections = () => groups.map(group => ({ orderId: group.dataset.ownerPickupOrder,
    itemIds: [...group.querySelectorAll('input:checked')].map(input => input.value) })).filter(selection => selection.itemIds.length);
  const showReference = (prefill = false) => {
    const items = selections().flatMap(selection => editor.orders.find(candidate => candidate.orderId === selection.orderId)
      .items.filter(item => selection.itemIds.includes(item.productId)));
    const { startDate: first, endDate: last } = items.find(item => !item.delivered)?.window || {};
    reference.textContent = first ? `Fecha habitual para los artículos pendientes seleccionados: ${first} a ${last}.` :
      items.length ? 'Los artículos entregados requieren una excepción del propietario.' : 'Seleccioná al menos un artículo.';
    if (first && prefill && !visit.value) {
      const today = retirosToday();
      date.value = first > today ? first : today <= last ? today : '';
    }
  };
  const initialize = () => {
    let slot = '';
    groups.forEach((group, index) => {
      const candidate = editor.orders[index];
      const appointment = candidate.appointments.find(item => item.timingKey === visit.value);
      if (appointment) slot = appointment.slotKey;
      setItems(group, candidate, appointment);
    });
    const [day, time] = slot.split('|');
    const [from, to] = time?.split('-') ?? [];
    date.value = day || '';
    start.value = from || '08:00';
    end.value = to === '24:00' ? '00:00' : to || '09:00';
    cancel.hidden = !visit.value;
    showReference(true);
  };
  let requestId;
  const save = async cancelling => {
    const controls = [...form.querySelectorAll('input, select, button')];
    if (controls[0].disabled) return;
    const body = { orderId: order.id, action: 'coordinate',
      id: visit.value ? visit.value.split(':')[1] : (requestId ??= crypto.randomUUID()),
      slotKey: cancelling ? null : `${date.value}|${start.value}-${end.value === '00:00' ? '24:00' : end.value}`,
      selections: selections(), revisions: Object.fromEntries(editor.orders.map(candidate => [candidate.orderId, candidate.revisions])) };
    controls.forEach(control => { control.disabled = true; });
    error.hidden = true;
    try {
      const result = await adminFetch('/api/admin/pickup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      await setupAdminPickup(order, cancelling ? 'Retiro cancelado.' : result.coordinated?.ownerException ?
        'Retiro guardado como excepción autorizada por el propietario.' : 'Retiro coordinado guardado.');
      await loadUpcomingPickups();
    } catch (problem) {
      error.textContent = problem.message;
      error.hidden = false;
    } finally { controls.forEach(control => { control.disabled = false; }); }
  };
  visit.addEventListener('change', initialize);
  groups.forEach(group => group.addEventListener('change', () => showReference(!date.value)));
  form.addEventListener('submit', event => { event.preventDefault(); void save(false); });
  cancel.addEventListener('click', () => { if (window.confirm('¿Cancelar este retiro para todos los pedidos incluidos?')) void save(true); });
  if (visit.options.length === 2) visit.selectedIndex = 1;
  initialize();
}


function adminItemPaymentEditor(order, decisions, writesPaused = false) {
  const undone = new Set(decisions.map(e => e.reverses_id).filter(Boolean));
  return `<details class="admin-detail-card"><summary>Asignaciones y excepciones de pago por artículo</summary>
    <p>Solo Admin. Asigná fondos ya confirmados a un artículo. No se cambian precios, pagos ni turnos existentes. Los pedidos con el total acordado confirmado y sin ambigüedades habilitan todos sus artículos sin asignaciones separadas. Los pedidos parcialmente pagados mantienen las reglas por artículo.</p>
    <p>Las notas históricas no cambian los requisitos automáticamente. Una excepción debe registrar expresamente el importe para agendar y el importe total para entregar.</p>
    <form data-item-payment-decision><fieldset${writesPaused ? ' disabled' : ''}><legend>Decisión de Admin${writesPaused ? ' · Pausado' : ''}</legend>
      <label>Decisión<select name="kind" required><option value="">Seleccioná una acción</option>
        <option value="ALLOCATE">Asignar pago confirmado</option><option value="REVERSE">Revertir asignación</option>
        <option value="REQUIREMENT">Aprobar excepción acordada por artículo</option><option value="REVOKE">Revocar excepción</option></select></label>
      <label>Artículo<select name="productId"><option value="">Seleccioná un artículo</option>${(order.items || []).map(item => `<option value="${adminEscapeAttribute(item.productId)}">${adminEscape(adminFormatItem(item.itemNumber))}</option>`).join('')}</select></label>
      <label>Pago confirmado<select name="paymentId"><option value="">Seleccioná un pago</option>${(order.payments || []).filter(p => p.verificationStatus === 'CONFIRMED' && p.voidedAt == null).map(p => `<option value="${adminEscapeAttribute(p.id)}">${adminEscape(p.id)} · ${adminMoney(p.amountPYG)} · ${adminEscape(p.amountSource || 'Histórico sin verificar')}</option>`).join('')}</select></label>
      <label>Importe a asignar (₲)<input name="amountPYG" type="number" min="1" step="1"></label>
      <label>Excepción: importe requerido para agendar (₲)<input name="schedulingRequiredPYG" type="number" min="0" step="1"></label>
      <label>Excepción: importe total requerido para entregar (₲)<input name="collectionRequiredPYG" type="number" min="0" step="1"></label>
      <label>Decisión a revertir / revocar<select name="reversesId"><option value="">Seleccioná una decisión</option>${decisions.filter(e => ['ALLOCATE', 'REQUIREMENT'].includes(e.kind) && !undone.has(e.id)).map(e => `<option value="${adminEscapeAttribute(e.id)}">${adminEscape(e.kind)} · ${adminEscape(e.product_id)} · ${adminEscape(e.id)}</option>`).join('')}</select></label>
      <label>Nota de auditoría y referencia al acuerdo<textarea name="note" maxlength="2000" required></textarea></label>
      <button type="submit" class="primary-action">Registrar decisión de Admin</button><p role="alert" data-item-payment-error></p>
    </fieldset></form><h4>Historial de decisiones</h4><ul>${decisions.map(e => `<li>${adminEscape(e.kind)} · ${adminEscape(e.product_id || e.reverses_id)} · ${adminEscape(e.amount_pyg ?? e.scheduling_required_pyg ?? '')} · ${adminEscape(e.note)}${undone.has(e.id) ? ' · Revertida / revocada' : ''}</li>`).join('') || '<li>Sin decisiones explícitas.</li>'}</ul></details>`;
}
function bindAdminItemPaymentEditor(target, order) {
  const form = target.querySelector('[data-item-payment-decision]');
  if (!form) return;
  let pendingId;
  form.addEventListener('input', () => { pendingId = undefined; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button'); if (button.disabled) return;
    const fields = new FormData(form), kind = fields.get('kind');
    const body = { id: pendingId ||= crypto.randomUUID(), orderId: order.id, kind, note: fields.get('note') };
    if (['ALLOCATE', 'REQUIREMENT'].includes(kind)) body.productId = fields.get('productId');
    if (kind === 'ALLOCATE') Object.assign(body, { paymentId: fields.get('paymentId'), amountPYG: fields.get('amountPYG') === '' ? null : Number(fields.get('amountPYG')) });
    if (kind === 'REQUIREMENT') for (const key of ['schedulingRequiredPYG', 'collectionRequiredPYG']) body[key] = fields.get(key) === '' ? null : Number(fields.get(key));
    if (['REVERSE', 'REVOKE'].includes(kind)) body.reversesId = fields.get('reversesId');
    button.disabled = true;
    const error = form.querySelector('[data-item-payment-error]'); error.textContent = '';
    try {
      await adminFetch('/api/admin/item-payment', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      await setupAdminPickup(order);
    } catch (problem) { error.textContent = problem.message; button.disabled = false; }
  });
}


async function viewAdminReceipt(
  orderId,
  paymentId
) {
  const response =
    await fetch(
      `/api/admin/receipt?id=${encodeURIComponent(
        orderId
      )}&paymentId=${encodeURIComponent(paymentId || '')}`,
      {
        credentials: 'same-origin',
        headers: ADMIN_STATE.token && ADMIN_STATE.token !== ADMIN_COOKIE_SESSION
          ? { 'x-admin-token': ADMIN_STATE.token }
          : {},
      }
    );

  if (!response.ok) {
    alert(
      'No se pudo abrir el comprobante.'
    );

    return;
  }

  const blob =
    await response.blob();

  const url =
    URL.createObjectURL(
      blob
    );

  window.open(
    url,
    '_blank',
    'noopener,noreferrer'
  );

  setTimeout(
    () =>
      URL.revokeObjectURL(
        url
      ),
    60000
  );
}


async function confirmAdminPayment(
  orderId,
  paymentId,
  confirmation
) {
  const confirmed =
    window.confirm(
      '¿Confirmás que verificaste personalmente que los fondos ingresaron a tu cuenta bancaria?'
    );

  if (!confirmed) {
    return false;
  }

  await adminFetch('/api/admin/confirm-payment', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orderId, paymentId, ...confirmation }),
  });
  await refreshAdminPaymentOrder(orderId);
  return true;
}


async function refreshAdminPaymentOrder(orderId) {
  ADMIN_STATE.orders = await fetchAdminOrders();
  ADMIN_STATE.stats = buildAdminStats(ADMIN_STATE.orders, ADMIN_STATE.inventory);
  renderOrdersTab();
  setTimeout(() => openAdminOrder(orderId), 30);
}


async function reconcileAdminPayment(event, orderId, paymentId) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const errorBox = form.querySelector('[data-payment-reconciliation-error]');
  const button = form.querySelector('button[type="submit"]');
  errorBox.hidden = true;
  button.disabled = true;
  try {
    await adminFetch('/api/admin/payment-note', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderId,
        action: 'RECONCILE_LEGACY_PAYMENT',
        paymentId,
        reconciledAmountPYG: data.get('reconciledAmountPYG'),
        basis: data.get('basis'),
        internalNote: data.get('internalNote'),
      }),
    });
    ADMIN_STATE.orders = await fetchAdminOrders();
    ADMIN_STATE.stats = buildAdminStats(ADMIN_STATE.orders, ADMIN_STATE.inventory);
    renderOrdersTab();
    setTimeout(() => openAdminOrder(orderId), 30);
  } catch (error) {
    button.disabled = false;
    errorBox.textContent = error instanceof Error ? error.message : 'No se pudo reconciliar el pago.';
    errorBox.hidden = false;
  }
}


async function voidAdminLegacyDuplicatePayment(event, orderId, paymentId, paymentAmountPYG) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const errorBox = form.querySelector('[data-payment-void-error]');
  const button = form.querySelector('button[type="submit"]');
  const confirmed = window.confirm(
    `¿Anular como duplicado el pago ${paymentId} por ${adminMoney(paymentAmountPYG)}? ` +
    'El registro y su comprobante se conservarán, pero dejará de contar como pagado.'
  );
  if (!confirmed) return;
  errorBox.hidden = true;
  button.disabled = true;
  try {
    await adminFetch('/api/admin/payment-note', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderId,
        action: 'VOID_LEGACY_DUPLICATE_PAYMENT',
        paymentId,
        internalNote: data.get('internalNote'),
      }),
    });
    ADMIN_STATE.orders = await fetchAdminOrders();
    ADMIN_STATE.stats = buildAdminStats(ADMIN_STATE.orders, ADMIN_STATE.inventory);
    renderOrdersTab();
    setTimeout(() => openAdminOrder(orderId), 30);
  } catch (error) {
    button.disabled = false;
    errorBox.textContent = error instanceof Error ? error.message : 'No se pudo anular el pago histórico.';
    errorBox.hidden = false;
  }
}


async function recordAdminPostSaleAdjustment(event, orderId) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const amountPYG = Number(data.get('amountPYG'));
  const errorBox = form.querySelector('[data-post-sale-adjustment-error]');
  const button = form.querySelector('button[type="submit"]');
  const confirmed = window.confirm(
    `¿Registrar un reembolso / ajuste de ${adminMoney(amountPYG)} para el pedido ${orderId}? ` +
    'El pago original permanecerá sin cambios.'
  );
  if (!confirmed) return;
  errorBox.hidden = true;
  button.disabled = true;
  try {
    await adminFetch('/api/admin/payment-note', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        orderId,
        action: 'RECORD_POST_SALE_PRICE_ADJUSTMENT',
        kind: data.get('kind'),
        amountPYG: data.get('amountPYG'),
        internalNote: data.get('internalNote'),
      }),
    });
    ADMIN_STATE.orders = await fetchAdminOrders();
    ADMIN_STATE.stats = buildAdminStats(ADMIN_STATE.orders, ADMIN_STATE.inventory);
    renderOrdersTab();
    setTimeout(() => openAdminOrder(orderId), 30);
  } catch (error) {
    button.disabled = false;
    errorBox.textContent = error instanceof Error
      ? error.message
      : 'No se pudo registrar el reembolso / ajuste.';
    errorBox.hidden = false;
  }
}


async function logoutAdmin(all = false) {
  if (all && !window.confirm('¿Cerrar todas las sesiones de Admin, incluida esta?')) return;
  try {
    await adminFetch('/api/admin/session', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: all ? 'revoke-all' : 'logout' }) });
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
    ADMIN_STATE.token = '';
    ADMIN_STATE.orders = [];
    ADMIN_STATE.inventory = [];
    renderAdminLogin();
  } catch (error) { window.alert(error.message || 'No se pudo cerrar la sesión. Intentá nuevamente.'); }
}

function exportAdminInventory() {
  const payload = {
    exportedAt:
      new Date()
        .toISOString(),

    batches:
      ADMIN_STATE.batches,

    products:
      ADMIN_STATE.inventory,
  };

  const blob =
    new Blob(
      [
        JSON.stringify(
          payload,
          null,
          2
        ),
      ],
      {
        type:
          'application/json',
      }
    );

  const url =
    URL.createObjectURL(
      blob
    );

  const anchor =
    document.createElement(
      'a'
    );

  anchor.href =
    url;

  anchor.download =
    `venta-mudanza-inventory-${new Date()
      .toISOString()
      .slice(0, 10)}.json`;

  document.body.appendChild(
    anchor
  );

  anchor.click();

  anchor.remove();

  setTimeout(
    () =>
      URL.revokeObjectURL(
        url
      ),
    30000
  );
}


function adminProductHaystack(
  product
) {
  return [
    adminFormatItem(
      product.itemNumber
    ),
    product.title,
    product.category,
    product.description,
    product.condition,
    product.reviewFlag,
    product.pricingResearch,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}


function compareItemNumbers(
  a,
  b
) {
  return (
    Number(
      a.itemNumber ||
      999999
    ) -
    Number(
      b.itemNumber ||
      999999
    )
  );
}


function adminStatus(
  status
) {
  const labels = {
    CANCELLED: 'Pedido cancelado',
    RESERVATION_EXPIRED: 'RESERVA VENCIDA',
    AWAITING_INITIAL_PAYMENT:
      'Esperando transferencia',

    RECEIPT_RECEIVED:
      'Comprobante recibido',

    FINAL_RECEIPT_RECEIVED:
      'Comprobante del saldo recibido',

    VERIFYING_PAYMENT:
      'Verificando pago',

    PAYMENT_CONFIRMED:
      'Pago confirmado',

    DEPOSIT_CONFIRMED:
      'Seña confirmada',

    RESERVED:
      'Reservado',

    BALANCE_DUE:
      'Saldo pendiente',

    PAID_IN_FULL:
      'Pago completo',

    READY_TO_SCHEDULE:
      'Listo para coordinar retiro',

    PICKUP_SCHEDULED:
      'Retiro programado',

    PICKED_UP:
      'Retirado',
  };

  return (
    labels[status] ||
    status ||
    ''
  );
}


function adminFormatItem(
  value
) {
  return value == null
    ? 'Sin Item'
    : `Item ${String(
        value
      ).padStart(
        3,
        '0'
      )}`;
}


function adminMoney(
  value
) {
  return (
    'Gs. ' +
    Number(
      value || 0
    ).toLocaleString(
      'es-PY'
    )
  );
}


function adminEscape(
  value
) {
  return String(
    value ?? ''
  )
    .replace(
      /&/g,
      '&amp;'
    )
    .replace(
      /</g,
      '&lt;'
    )
    .replace(
      />/g,
      '&gt;'
    )
    .replace(
      /"/g,
      '&quot;'
    )
    .replace(
      /'/g,
      '&#039;'
    );
}


function adminEscapeAttribute(
  value
) {
  return adminEscape(
    value
  );
}


function injectAdminStyles() {
  if (
    document.getElementById(
      'admin-dashboard-v2-styles'
    )
  ) {
    return;
  }

  const style =
    document.createElement(
      'style'
    );

  style.id =
    'admin-dashboard-v2-styles';

  style.textContent = `
    .admin-shell-v2 {
      max-width: 1240px;
      margin: 0 auto;
      padding: 34px 24px 80px;
    }

    .admin-topbar {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 28px;
      margin-bottom: 24px;
    }

    .admin-topbar h1 {
      margin: 5px 0 7px;
      font-family: Georgia, serif;
      font-size: clamp(32px, 5vw, 48px);
      font-weight: 500;
    }

    .admin-topbar p {
      color: var(--muted);
      margin: 0;
    }

    .admin-top-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      justify-content: flex-end;
      align-items: center;
    }

    .admin-tabs-v2 {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      border-bottom: 1px solid var(--line);
      padding-bottom: 12px;
    }

    .admin-tabs-v2 button {
      min-height: 40px;
      border: 1px solid var(--line);
      background: #fff;
      color: var(--ink);
      border-radius: 7px;
      padding: 0 14px;
      font-size: 11px;
      font-weight: 800;
    }

    .admin-tabs-v2 button.active {
      background: var(--forest);
      border-color: var(--forest);
      color: #fff;
    }

    .admin-tabs-v2 button span {
      min-width: 20px;
      height: 20px;
      display: inline-grid;
      place-items: center;
      margin-left: 6px;
      border-radius: 999px;
      background: rgba(0,0,0,.08);
      font-size: 9px;
    }

    .admin-tabs-v2 button.active span {
      background: rgba(255,255,255,.18);
    }

    .admin-content-v2 {
      padding-top: 28px;
    }

    .stats-grid-v2 {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 12px;
    }

    .stats-grid-v2 article,
    .admin-panel-card,
    .batch-grid-v2 article {
      background: #fffdfa;
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 20px;
    }

    .stats-grid-v2 article > span {
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: .06em;
      font-size: 9px;
      font-weight: 800;
    }

    .stats-grid-v2 article > strong {
      display: block;
      margin: 8px 0;
      font-family: Georgia, serif;
      font-size: 34px;
      font-weight: 500;
    }

    .stats-grid-v2 article p {
      color: var(--muted);
      margin: 0;
      font-size: 10px;
      line-height: 1.5;
    }

    .admin-columns-v2 {
      display: grid;
      grid-template-columns: 1.35fr .65fr;
      gap: 18px;
      margin-top: 18px;
    }

    .admin-panel-card h2,
    .admin-section-heading-v2 h2 {
      margin: 6px 0 10px;
      font-family: Georgia, serif;
      font-size: 28px;
      font-weight: 500;
    }

    .admin-section-heading-v2 {
      display: flex;
      justify-content: space-between;
      gap: 24px;
      align-items: flex-end;
      margin-bottom: 18px;
    }

    .admin-section-heading-v2 p {
      max-width: 760px;
      color: var(--muted);
      margin: 0;
      font-size: 11px;
      line-height: 1.5;
    }

    .priority-order-list {
      display: grid;
      gap: 8px;
    }

    .priority-order-list button {
      width: 100%;
      border: 1px solid var(--line);
      background: #fff;
      border-radius: 8px;
      display: flex;
      justify-content: space-between;
      gap: 18px;
      text-align: left;
      padding: 12px 14px;
    }

    .priority-order-list button span:last-child {
      text-align: right;
    }

    .priority-order-list strong,
    .priority-order-list small {
      display: block;
    }

    .priority-order-list small {
      color: var(--muted);
      margin-top: 3px;
      font-size: 9px;
    }

    .admin-summary-list {
      display: grid;
      gap: 0;
      margin: 0 0 18px;
    }

    .admin-summary-list div {
      display: flex;
      justify-content: space-between;
      gap: 18px;
      border-bottom: 1px solid var(--line);
      padding: 10px 0;
    }

    .admin-summary-list dt {
      color: var(--muted);
    }

    .admin-summary-list dd {
      margin: 0;
      font-weight: 800;
    }

    .admin-search-v2 {
      display: grid;
      gap: 6px;
      margin-bottom: 16px;
      font-size: 10px;
      font-weight: 800;
    }

    .admin-search-v2 input,
    .admin-filter-grid input,
    .admin-filter-grid select {
      width: 100%;
      min-height: 44px;
      border: 1px solid var(--line);
      background: #fff;
      color: inherit;
      border-radius: 7px;
      padding: 9px 11px;
    }

    .admin-filter-grid {
      display: grid;
      grid-template-columns: 1fr 260px 220px;
      gap: 12px;
      margin-bottom: 18px;
    }

    .admin-filter-grid label {
      display: grid;
      gap: 6px;
      font-size: 10px;
      font-weight: 800;
    }

    .legacy-review-list,
    .admin-order-list-v2 {
      display: grid;
      gap: 10px;
    }

    .legacy-product-row,
    .admin-order-row-v2 {
      border: 1px solid var(--line);
      background: #fffdfa;
      border-radius: 10px;
      overflow: hidden;
    }

    .legacy-product-summary {
      display: grid;
      grid-template-columns: 92px minmax(0,1fr) auto auto;
      gap: 18px;
      align-items: center;
      padding: 16px;
    }

    .legacy-item-number {
      color: var(--forest);
      font-weight: 850;
    }

    .legacy-product-summary h3 {
      margin: 4px 0;
      font-size: 15px;
    }

    .legacy-product-summary p,
    .legacy-price-summary small {
      color: var(--muted);
      margin: 0;
      font-size: 9px;
    }

    .legacy-price-summary {
      text-align: right;
    }

    .legacy-price-summary strong,
    .legacy-price-summary small {
      display: block;
    }

    .admin-pill {
      display: inline-block;
      border-radius: 999px;
      padding: 4px 7px;
      font-size: 8px;
      font-weight: 850;
      letter-spacing: .05em;
      text-transform: uppercase;
    }

    .admin-pill.is-published {
      background: #d8eadf;
      color: #286448;
    }

    .admin-pill.is-review {
      background: #f4dfbd;
      color: #875d20;
    }

    .legacy-product-detail[hidden],
    .admin-inline-detail[hidden] {
      display: none;
    }

    .legacy-product-detail,
    .admin-inline-detail {
      border-top: 1px solid var(--line);
      padding: 16px;
    }

    .legacy-detail-card {
      background: var(--cream);
      border-radius: 9px;
      padding: 20px;
    }

    .legacy-detail-grid {
      display: grid;
      grid-template-columns: 1.25fr .75fr;
      gap: 26px;
    }

    .legacy-detail-card h3 {
      margin: 6px 0 16px;
      font-family: Georgia, serif;
      font-size: 24px;
      font-weight: 500;
    }

    .legacy-image-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
      margin-bottom: 16px;
    }

    .legacy-image-grid img {
      width: 100%;
      aspect-ratio: 1;
      object-fit: contain;
      background: #eeeae2;
      border-radius: 7px;
    }

    .legacy-photo-files {
      display: grid;
      gap: 6px;
      background: #fff;
      border: 1px dashed var(--line);
      border-radius: 7px;
      padding: 12px;
      margin-bottom: 16px;
      word-break: break-word;
    }

    .legacy-photo-files span {
      color: var(--muted);
      font-size: 9px;
    }

    .legacy-field-list {
      display: grid;
      gap: 0;
      margin: 0;
    }

    .legacy-field-list div {
      border-bottom: 1px solid rgba(0,0,0,.08);
      padding: 9px 0;
    }

    .legacy-field-list dt {
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: .05em;
      font-size: 8px;
      font-weight: 850;
    }

    .legacy-field-list dd {
      margin: 4px 0 0;
      white-space: pre-wrap;
      line-height: 1.5;
      font-size: 10px;
    }

    .admin-recovery-note {
      margin-top: 16px;
      border: 1px solid #e3c98b;
      background: #fff6df;
      border-radius: 7px;
      padding: 12px;
      font-size: 10px;
      line-height: 1.5;
    }

    .admin-recovery-note.is-good {
      border-color: #bcd6c6;
      background: #edf5f0;
    }

    .pricing-table-wrap {
      overflow-x: auto;
      border: 1px solid var(--line);
      border-radius: 10px;
    }

    .pricing-table-v2 {
      width: 100%;
      border-collapse: collapse;
      background: #fffdfa;
      font-size: 9px;
    }

    .pricing-table-v2 th,
    .pricing-table-v2 td {
      border-bottom: 1px solid var(--line);
      text-align: left;
      padding: 11px 10px;
      vertical-align: top;
    }

    .pricing-table-v2 th {
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: .05em;
      background: #f3efe7;
      font-size: 8px;
    }

    .pricing-table-v2 td strong,
    .pricing-table-v2 td small {
      display: block;
    }

    .pricing-table-v2 td small {
      color: var(--muted);
      margin-top: 3px;
    }

    .batch-grid-v2 {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 12px;
    }

    .batch-grid-v2 h3 {
      margin: 6px 0 10px;
      font-family: Georgia, serif;
      font-size: 23px;
      font-weight: 500;
    }

    .batch-grid-v2 article > strong {
      display: block;
      margin-bottom: 7px;
    }

    .batch-grid-v2 p,
    .batch-grid-v2 small {
      color: var(--muted);
      line-height: 1.5;
    }

    .future-batch-card {
      border-style: dashed !important;
    }

    .admin-order-row-v2 {
      display: grid;
      grid-template-columns: minmax(0,1fr) auto auto;
      gap: 20px;
      align-items: center;
      padding: 16px;
    }

    .admin-order-row-v2 > div:not(.admin-inline-detail) {
      display: grid;
      gap: 4px;
    }

    .admin-order-row-v2 small {
      color: var(--muted);
    }

    .legacy-review-card {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 14px;
      min-width: 0;
      padding: 16px;
      border: 1px solid var(--line);
      background: #fffdfa;
      border-radius: 10px;
      overflow: hidden;
    }

    .legacy-review-identity,
    .legacy-review-details {
      display: grid;
      gap: 6px;
      min-width: 0;
    }

    .legacy-review-identity {
      padding-bottom: 12px;
      border-bottom: 1px solid var(--line);
    }

    .legacy-review-identity > span,
    .legacy-review-details > span {
      min-width: 0;
      line-height: 1.5;
    }

    .legacy-review-order-id,
    .legacy-review-payment-id,
    .legacy-review-note p {
      overflow-wrap: anywhere;
      word-break: break-word;
    }

    .legacy-review-note {
      min-width: 0;
      padding: 12px;
      border: 1px solid var(--line);
      background: var(--cream);
      border-radius: 8px;
    }

    .legacy-review-note p {
      margin: 6px 0 0;
      white-space: normal;
      line-height: 1.55;
    }

    .legacy-review-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    .legacy-review-actions button {
      min-width: 0;
      white-space: normal;
    }

    .legacy-review-error {
      margin: 0;
    }

    .legacy-review-count {
      max-width: 320px;
      text-align: right;
      line-height: 1.4;
    }

    .admin-order-tools-v2 {
      display: grid;
      gap: 10px;
      margin-bottom: 18px;
    }

    .admin-order-tools-v2 .admin-search-v2 {
      margin-bottom: 0;
    }

    .admin-order-filters-v2 {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }

    .admin-inline-detail {
      grid-column: 1 / -1;
      margin: 0 -16px -16px;
    }

    .admin-order-detail-v2 {
      background: var(--cream);
      padding: 22px;
    }

    .admin-order-detail-v2 h2 {
      margin: 5px 0 18px;
      font-family: Georgia, serif;
      font-size: 25px;
      font-weight: 500;
    }

    .order-detail-columns {
      display: grid;
      grid-template-columns: 1fr .75fr;
      gap: 28px;
    }

    .admin-detail-card,
    .admin-fulfillment-part,
    .admin-pickup-part {
      padding: 18px;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: #fffdfa;
    }

    .admin-detail-card + .admin-detail-card {
      margin-top: 16px;
    }

    .admin-detail-card > h3,
    .admin-fulfillment-part h4,
    .admin-pickup-part fieldset label { display: flex; align-items: center; gap: 0.5rem; }
    .admin-pickup-part input[type="checkbox"] { width: auto; }
    [data-item-payment-decision] { display: grid; gap: 0.75rem; }
    [data-item-payment-decision] label { display: grid; gap: 0.25rem; min-width: 0; }
    [data-item-payment-decision] select { width: 100%; min-width: 0; }
    .admin-pickup-part h4 {
      margin: 0 0 12px;
    }

    .admin-fulfillment-parts,
    .admin-pickup-parts {
      display: grid;
      gap: 14px;
    }

    .admin-fulfillment-part,
    .admin-pickup-part {
      border-left: 4px solid var(--forest);
    }

    .admin-fulfillment-part.is-delayed {
      border-left-color: #b27622;
      background: #fff8e7;
    }

    .admin-fulfillment-part header {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 14px;
    }

    .admin-fulfillment-part header > div {
      display: grid;
      gap: 5px;
    }

    .admin-fulfillment-part ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .admin-order-item {
      margin-bottom: 12px;
      padding: 12px;
      border-left: 4px solid var(--forest);
      background: #fffdfa;
    }

    .admin-order-item.is-delayed {
      border-left-color: #b27622;
      background: #fff8e7;
    }

    .admin-order-item-fulfillment {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 12px;
      margin-top: 8px;
      font-size: 10px;
      letter-spacing: .02em;
    }

    .admin-order-item.is-delayed .admin-order-item-fulfillment strong {
      color: #85530d;
    }

    .order-detail-actions {
      display: grid;
      gap: 10px;
      margin-top: 18px;
    }

    .admin-payment-history {
      flex: 1 1 100%;
      display: grid;
      gap: 10px;
    }

    .admin-payment-entry {
      display: grid;
      gap: 4px;
      padding: 14px;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: #fffdfa;
    }

    .admin-buyer-group-card {
      margin-top: 18px;
      padding: 18px;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: #fffdfa;
    }

    .admin-buyer-group-card h3 {
      margin: 0 0 8px;
    }

    .admin-expired-reservation {
      display: grid;
      gap: 6px;
      margin: 14px 0;
      padding: 14px;
      border: 2px solid #9c2f24;
      border-radius: 9px;
      background: #fff0ed;
      color: #6f1f18;
    }

    .admin-buyer-group-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 14px;
    }

    .admin-buyer-group-actions select {
      flex: 1 1 320px;
      min-height: 44px;
      border: 1px solid var(--line);
      border-radius: 7px;
      background: #fff;
      padding: 9px 11px;
    }

    .buyer-sheet-list {
      display: grid;
      gap: 18px;
    }

    .buyer-sheet {
      border: 2px solid var(--forest);
      border-radius: 12px;
      background: #fff;
      padding: 24px;
    }

    .buyer-sheet header span,
    .buyer-sheet header small {
      display: block;
      color: var(--muted);
    }

    .buyer-sheet header h2 {
      margin: 5px 0;
      font-family: Georgia, serif;
      font-size: 34px;
      font-weight: 500;
    }

    .buyer-sheet header > strong {
      display: block;
      font-size: 24px;
    }

    .fulfillment-batch-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-top: 16px;
      padding: 12px;
      border-radius: 8px;
      background: var(--cream);
    }

    .fulfillment-status {
      border-radius: 999px;
      padding: 5px 9px;
      font-size: 11px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: .04em;
    }

    .fulfillment-status.is-open {
      color: #225f46;
      background: #dcefe5;
    }

    .fulfillment-status.is-prepared,
    .fulfillment-status.is-legacy_frozen {
      color: #78491f;
      background: #f4e4c6;
    }

    .fulfillment-status.is-delivered {
      color: #fff;
      background: var(--forest);
    }

    .fulfillment-batch-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: end;
      gap: 9px;
    }

    .fulfillment-combine-control {
      display: grid;
      gap: 4px;
      min-width: 290px;
    }

    .fulfillment-combine-control span {
      color: var(--muted);
      font-size: 10px;
      font-weight: 800;
      text-transform: uppercase;
    }

    .fulfillment-combine-control select {
      min-height: 42px;
      border: 1px solid var(--line);
      border-radius: 7px;
      background: #fff;
      padding: 8px 10px;
    }

    .fulfillment-item-action {
      display: block;
      margin-top: 5px;
      padding: 0;
      font-size: 11px;
    }

    .buyer-sheet table {
      width: 100%;
      margin: 18px 0;
      border-collapse: collapse;
    }

    .buyer-sheet th,
    .buyer-sheet td {
      border-bottom: 1px solid var(--line);
      padding: 10px 8px;
      text-align: left;
    }

    .buyer-sheet-checks {
      min-width: 220px;
    }

    .buyer-sheet-checks span {
      display: inline-block;
      min-width: 102px;
      padding: 8px 4px;
      white-space: nowrap;
    }

    #buyer-sheet-print-root {
      display: none;
    }

    @media print {
      body.printing-buyer-sheet > :not(#buyer-sheet-print-root) {
        display: none !important;
      }

      body.printing-buyer-sheet #buyer-sheet-print-root {
        display: block !important;
      }

      body.printing-buyer-sheet #buyer-sheet-print-root .buyer-sheet {
        position: static;
        width: 100%;
        border: 0;
        padding: 0;
        margin: 0;
      }

      body.printing-buyer-sheet #buyer-sheet-print-root .buyer-sheet + .buyer-sheet {
        break-before: page;
        page-break-before: always;
      }

      body.printing-buyer-sheet #buyer-sheet-print-root .buyer-sheet-print {
        display: none !important;
      }

      body.printing-buyer-sheet #buyer-sheet-print-root .fulfillment-batch-actions,
      body.printing-buyer-sheet #buyer-sheet-print-root .fulfillment-item-action {
        display: none !important;
      }

      body.printing-buyer-sheet #buyer-sheet-print-root thead {
        display: table-header-group;
      }

      body.printing-buyer-sheet #buyer-sheet-print-root tr {
        break-inside: avoid;
        page-break-inside: avoid;
      }
    }

    .admin-empty-v2,
    .admin-error-card {
      border: 1px dashed var(--line);
      background: #fffdfa;
      border-radius: 10px;
      padding: 30px;
      color: var(--muted);
    }


    .admin-product-editor {
      display: grid;
      gap: 18px;
    }

    .admin-photo-editor,
    .admin-data-editor {
      border: 2px solid var(--line);
      border-radius: 12px;
      padding: 18px;
      background: #fffdfa;
    }

    .public-data-editor {
      border-color: #a8c6b4;
    }

    .internal-data-editor {
      border-color: #d4ba82;
      background: #fff9ec;
    }

    .admin-product-editor-columns {
      display: grid;
      grid-template-columns:
        minmax(0,1.25fr)
        minmax(300px,.75fr);
      gap: 18px;
    }

    .admin-editor-heading {
      display: flex;
      justify-content: space-between;
      gap: 16px;
      align-items: center;
      border-bottom: 1px solid var(--line);
      padding-bottom: 12px;
      margin-bottom: 15px;
    }

    .admin-editor-heading span {
      display: block;
      color: var(--muted);
      font-size: 11px;
      font-weight: 900;
      letter-spacing: .08em;
    }

    .admin-editor-heading strong {
      display: block;
      margin-top: 4px;
      font-size: 16px;
    }

    .admin-data-editor form {
      display: grid;
      gap: 12px;
    }

    .admin-data-editor form label {
      display: grid;
      gap: 5px;
      font-size: 10px;
      font-weight: 800;
    }

    .admin-editor-guidance {
      margin: 0;
      color: var(--muted);
      font-size: 11px;
      line-height: 1.5;
    }

    .admin-data-editor input,
    .admin-data-editor textarea,
    .admin-data-editor select {
      width: 100%;
      box-sizing: border-box;
      border: 1px solid var(--line);
      border-radius: 7px;
      background: #fff;
      color: inherit;
      padding: 9px 10px;
      font: inherit;
    }

    .admin-editor-checkbox {
      display: flex !important;
      align-items: center;
      gap: 8px !important;
    }

    .admin-editor-checkbox input {
      width: auto;
    }

    .admin-form-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 6px;
    }

    .admin-upload-label {
      cursor: pointer;
    }

    .admin-photo-grid-v2 {
      display: grid;
      grid-template-columns:
        repeat(
          auto-fill,
          minmax(175px,1fr)
        );
      gap: 12px;
    }

    .admin-photo-grid-v2 article {
      position: relative;
      border: 1px solid var(--line);
      border-radius: 9px;
      background: #fff;
      padding: 8px;
    }

    .admin-photo-grid-v2 img {
      width: 100%;
      aspect-ratio: 1;
      object-fit: contain;
      display: block;
      background: #eeeae2;
      border-radius: 6px;
    }

    .admin-photo-grid-v2 article > b {
      position: absolute;
      left: 14px;
      top: 14px;
      border-radius: 999px;
      background: var(--forest);
      color: #fff;
      padding: 5px 8px;
      font-size: 8px;
      letter-spacing: .05em;
    }

    .admin-photo-grid-v2 article > div {
      display: grid;
      gap: 5px;
      margin-top: 7px;
    }

    .admin-photo-grid-v2 button {
      border: 1px solid var(--line);
      background: #fff;
      border-radius: 5px;
      padding: 6px;
      font-size: 9px;
      cursor: pointer;
    }

    .admin-no-photo-v2 {
      border: 1px dashed var(--line);
      background: #fff;
      border-radius: 8px;
      padding: 16px;
    }

    .admin-no-photo-v2 small {
      color: var(--muted);
      word-break: break-word;
    }

    @media (max-width: 860px) {
      .admin-topbar,
      .admin-section-heading-v2 {
        flex-direction: column;
        align-items: stretch;
      }

      .admin-top-actions {
        justify-content: flex-start;
      }

      .stats-grid-v2,
      .batch-grid-v2,
      .admin-columns-v2,
      .legacy-detail-grid,
      .order-detail-columns,
      .admin-product-editor-columns {
        grid-template-columns: 1fr;
      }

      .admin-filter-grid {
        grid-template-columns: 1fr;
      }

      .admin-fulfillment-part header {
        grid-template-columns: 1fr;
      }

      .admin-buyer-group-actions {
        display: grid;
      }

      @media screen {
        .buyer-sheet {
          padding: 16px;
          overflow: hidden;
        }

        .buyer-sheet table,
        .buyer-sheet tbody,
        .buyer-sheet tr,
        .buyer-sheet td {
          display: block;
          width: 100%;
        }

        .buyer-sheet thead {
          display: none;
        }

        .buyer-sheet tr {
          border-bottom: 1px solid var(--line);
          padding: 10px 0;
        }

        .buyer-sheet td {
          border: 0;
          padding: 4px 0;
          overflow-wrap: anywhere;
        }

        .buyer-sheet td::before {
          display: inline-block;
          width: 92px;
          color: var(--muted);
          font-size: 10px;
          font-weight: 800;
          text-transform: uppercase;
        }

        .buyer-sheet td:nth-child(1)::before { content: 'Artículo'; }
        .buyer-sheet td:nth-child(2)::before { content: 'Descripción'; }
        .buyer-sheet td:nth-child(3)::before { content: 'Cantidad'; }
        .buyer-sheet td:nth-child(4)::before { content: 'Pedido'; }
        .buyer-sheet td:nth-child(5)::before { content: 'Control'; }

        .buyer-sheet-checks {
          min-width: 0;
        }
      }

      .fulfillment-batch-actions {
        display: grid;
      }

      .legacy-product-summary,
      .admin-order-row-v2 {
        grid-template-columns: 1fr;
      }

      .legacy-price-summary {
        text-align: left;
      }

      .admin-inline-detail {
        grid-column: 1;
      }

      .legacy-review-actions {
        display: grid;
        grid-template-columns: 1fr;
      }

      .legacy-review-actions button {
        width: 100%;
      }

      .legacy-review-count {
        max-width: none;
        text-align: left;
      }
    }
  `;

  document.head.appendChild(
    style
  );
}


function adminOrderDeadline(value) {
  return new Date(Number(value)).toLocaleString('es-PY', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}


function adminExpectedPaymentAmount(
  order,
  payment,
  paidAmount,
  remainingBalance,
  dueNow
) {
  if (payment.amountPYG != null) {
    return Number(payment.amountPYG || 0);
  }

  if (payment.type === 'FULL') {
    return Number(order.totals?.totalPYG || 0);
  }

  if (payment.type === 'DEPOSIT') {
    return dueNow;
  }

  if (payment.type === 'FINAL' || paidAmount > 0) {
    return remainingBalance;
  }

  return dueNow;
}


function adminPickupWindow(item) {
  if (!item.pickupWindowStart || !item.pickupWindowEnd) {
    return '';
  }

  const start = new Date(`${item.pickupWindowStart}T12:00:00`);
  const end = new Date(`${item.pickupWindowEnd}T12:00:00`);

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return `${item.pickupWindowStart}–${item.pickupWindowEnd}`;
  }

  const startDay = start.toLocaleDateString('es-PY', { day: 'numeric' });
  const endText = end.toLocaleDateString('es-PY', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  return `${startDay}–${endText}`;
}


function adminPaymentType(type) {
  return ({
    DEPOSIT: 'Seña',
    FINAL: 'Pago del saldo',
    FULL: 'Pago total',
    PENDING: 'Pendiente de clasificación',
  })[type] || type || '';
}


function adminPaymentState(state) {
  return ({
    UNPAID: 'Sin pago confirmado',
    PARTIALLY_PAID: 'Pago parcial',
    DEPOSIT_SATISFIED: 'Seña completa / saldo pendiente',
    FULLY_PAID: 'Pago completo',
  })[state] || state || '';
}


function injectMarketingStyles() {
  if (document.getElementById('marketing-admin-styles')) return;
  const style = document.createElement('style');
  style.id = 'marketing-admin-styles';
  style.textContent = `
    .marketing-admin { display: grid; gap: 22px; }
    .marketing-generator { display: grid; grid-template-columns: minmax(170px, .8fr) minmax(190px, 1fr) auto; gap: 14px; align-items: end; }
    .marketing-generator label { display: grid; gap: 7px; font-weight: 700; }
    .marketing-generator input, .marketing-generator select { min-height: 46px; border: 1px solid #cfc7b9; border-radius: 10px; padding: 9px 11px; background: #fff; color: #26231f; font: inherit; }
    .marketing-generator .form-error { grid-column: 1 / -1; }
    .marketing-empty { padding: 42px 24px; border: 1px dashed #bdb4a5; border-radius: 16px; text-align: center; background: #faf8f4; }
    .marketing-empty h3, .marketing-empty p { margin: 0; }
    .marketing-empty p { margin-top: 8px; color: #655f56; }
    .marketing-preview { display: grid; gap: 24px; padding: 22px; border: 1px solid #d7d0c5; border-radius: 18px; background: #fff; }
    .marketing-preview-heading, .marketing-section-title, .marketing-actions { display: flex; gap: 14px; align-items: center; justify-content: space-between; }
    .marketing-preview-heading h3 { margin: 5px 0 0; }
    .marketing-preview-heading p { margin: 5px 0 0; color: #655f56; }
    .marketing-preview h4 { margin: 0 0 12px; font-size: .92rem; letter-spacing: .04em; }
    .marketing-section-title h4 { margin: 0; }
    .marketing-copy-card { padding: 18px; border-radius: 14px; background: #f5f1e9; }
    .marketing-copy-card pre { margin: 16px 0 0; white-space: pre-wrap; word-break: break-word; font: inherit; line-height: 1.55; }
    .marketing-photo-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
    .marketing-photo-grid article { display: grid; align-content: start; gap: 5px; overflow: hidden; border: 1px solid #ded8cd; border-radius: 12px; padding-bottom: 12px; }
    .marketing-photo-grid img { display: block; width: 100%; aspect-ratio: 4 / 3; object-fit: contain; background: #f2eee7; }
    .marketing-photo-grid strong, .marketing-photo-grid span { padding: 0 12px; }
    .marketing-photo-grid span { color: #655f56; line-height: 1.35; }
    .marketing-links ul { display: grid; gap: 10px; margin: 0; padding-left: 20px; }
    .marketing-links a { color: #145c45; font-weight: 700; }
    .marketing-actions { justify-content: flex-end; padding-top: 4px; }
    @media (max-width: 720px) {
      .marketing-generator { grid-template-columns: 1fr; }
      .marketing-generator .form-error { grid-column: 1; }
      .marketing-photo-grid { grid-template-columns: 1fr; }
      .marketing-preview-heading, .marketing-section-title, .marketing-actions { align-items: stretch; flex-direction: column; }
      .marketing-actions button { width: 100%; }
    }
  `;
  document.head.appendChild(style);
}


function injectSalePulseStyles() {
  if (document.getElementById('sale-pulse-admin-styles')) return;
  const style = document.createElement('style');
  style.id = 'sale-pulse-admin-styles';
  style.textContent = `
    .sale-pulse-panel { display: grid; gap: 22px; }
    .sale-pulse-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; }
    .sale-pulse-heading h2 { margin: 4px 0 8px; }
    .sale-pulse-heading p { margin: 4px 0; color: #655f56; }
    .sale-pulse-guard { margin: 0; padding: 12px 14px; border-left: 4px solid #b57b17; background: #fff5dc; color: #66480e; }
    .sale-pulse-windows { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
    .sale-pulse-windows > section, .sale-pulse-signals > section, .sale-pulse-sources { padding: 18px; border: 1px solid #ded8cd; border-radius: 14px; background: #faf8f4; }
    .sale-pulse-windows h3, .sale-pulse-signals h3, .sale-pulse-sources h3 { margin: 0 0 12px; }
    .sale-pulse-windows dl { margin: 0; display: grid; gap: 8px; }
    .sale-pulse-windows dl div { display: flex; justify-content: space-between; gap: 12px; padding-bottom: 7px; border-bottom: 1px solid #e7e1d8; }
    .sale-pulse-windows dd { margin: 0; font-weight: 850; }
    .sale-pulse-sources > div { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
    .sale-pulse-sources span { display: grid; gap: 4px; }
    .sale-pulse-signals { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
    .sale-pulse-list { margin: 0; padding-left: 22px; display: grid; gap: 11px; }
    .sale-pulse-list li { padding-left: 3px; }
    .sale-pulse-list span, .sale-pulse-list strong, .sale-pulse-list small { display: block; }
    .sale-pulse-list span { color: #655f56; font-size: .8rem; font-weight: 800; text-transform: uppercase; }
    .sale-pulse-list small { margin-top: 2px; color: #655f56; }
    .sale-pulse-empty { margin: 0; color: #655f56; }
    .sale-pulse-copy { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 18px; padding-top: 4px; }
    .sale-pulse-copy p { margin: 0; max-width: 720px; color: #655f56; }
    #regular-campaign-status { display: grid; gap: 12px; padding: 18px; border: 1px solid #ded8cd; border-radius: 14px; }
    #regular-campaign-status summary { cursor: pointer; font-weight: 800; padding: 8px 0; }
    #regular-campaign-status [data-regular-assignment] { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 12px 0; }
    #regular-campaign-status [data-regular-assignment] p { flex-basis: 100%; margin: 0; }
    #regular-campaign-status label { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; white-space: nowrap; }
    #regular-campaign-status input { width: 20px; height: 20px; min-height: 0; margin: 0; }
    #regular-campaign-status button { max-width: 100%; }
    .admin-overview-actions { display: grid; gap: 14px; margin-top: 24px; }
    .admin-overview-actions .admin-section-heading-v2 { margin-bottom: 0; }
    .admin-overview-actions .admin-section-heading-v2 h2 { margin-bottom: 0; }
    .admin-action-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
    .admin-action-card { min-width: 0; padding: 18px; border: 1px solid #dfc282; border-left: 5px solid #b57b17; border-radius: 14px; background: #fffaf0; }
    .admin-action-card-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; }
    .admin-action-card-heading > div { display: flex; align-items: baseline; gap: 10px; }
    .admin-action-card-heading span { font-weight: 800; }
    .admin-action-card-heading strong { color: #875d20; font-size: 1.5rem; }
    .admin-action-card > p { margin: 10px 0 0; color: #655f56; line-height: 1.5; }
    .admin-action-card .priority-order-list { margin-top: 14px; }
    .admin-technical-details { margin-top: 24px; border: 1px solid #ded8cd; border-radius: 14px; background: #faf8f4; }
    .admin-technical-details summary { display: flex; cursor: pointer; padding: 16px 18px; }
    .admin-technical-details summary span { display: grid; gap: 3px; }
    .admin-technical-details summary small { color: #655f56; font-weight: 500; }
    .admin-technical-content { display: grid; gap: 18px; padding: 0 18px 18px; border-top: 1px solid #e7e1d8; }
    .admin-technical-content .stats-grid-v2 { margin-top: 18px; }
    .admin-technical-content .admin-summary-list { margin-bottom: 0; }
    .admin-technical-content > button { justify-self: start; }
    @media (max-width: 900px) {
      .sale-pulse-windows, .sale-pulse-signals, .admin-action-grid { grid-template-columns: 1fr; }
      .sale-pulse-sources > div { grid-template-columns: 1fr; }
    }
    @media (max-width: 620px) {
      .sale-pulse-heading, .sale-pulse-copy { align-items: stretch; flex-direction: column; }
      .sale-pulse-heading button, .sale-pulse-copy button { width: 100%; }
      .admin-action-card-heading { align-items: stretch; flex-direction: column; }
      .admin-action-card-heading button, .admin-technical-content > button { width: 100%; }
    }
  `;
  document.head.appendChild(style);
}
