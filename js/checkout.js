// File: js/checkout.js

const CHECKOUT_CART_KEY =
  'mudanza-demo-cart';

const LAST_ORDER_KEY =
  'mudanza-last-order';

const CHECKOUT_ID_KEY =
  'mudanza-cart-checkout-id';


function bootCheckoutRoutes() {
  installMyOrderLink();

  const path =
    window.location.pathname
      .replace(/\/+$/, '') || '/';

  if (path === '/checkout') {
    renderCheckoutPage();
    return;
  }

  if (
    path.startsWith('/pedido/')
  ) {
    renderOrderPage();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootCheckoutRoutes, { once: true });
} else {
  bootCheckoutRoutes();
}


function installMyOrderLink() {
  let saved;

  try {
    saved =
      JSON.parse(
        localStorage.getItem(
          LAST_ORDER_KEY
        ) || 'null'
      );
  } catch {
    return;
  }

  if (
    !saved?.id ||
    !saved?.access
  ) {
    return;
  }

  const nav =
    document.querySelector(
      '.site-header nav'
    );

  if (
    !nav ||
    nav.querySelector(
      '.my-order-link'
    )
  ) {
    return;
  }

  const cartLink =
    nav.querySelector(
      '.cart-link'
    );

  const mobileMenu =
    nav.querySelector(
      '.mobile-nav-links'
    );

  const link =
    document.createElement('a');

  link.className =
    'my-order-link';

  link.href =
    `/pedido/${encodeURIComponent(
      saved.id
    )}?access=${encodeURIComponent(
      saved.access
    )}`;

  link.textContent =
    'Mi pedido';

  if (mobileMenu) {
    mobileMenu.appendChild(link);
  } else if (cartLink) {
    nav.insertBefore(
      link,
      cartLink
    );
  } else {
    nav.appendChild(link);
  }
}


function getCheckoutCart() {
  try {
    const stored =
      JSON.parse(
        localStorage.getItem(
          CHECKOUT_CART_KEY
        ) ||
        '{"ids":[],"quantities":{}}'
      );

    return {
      createdAt:
        Number(stored.createdAt || 0) || null,

      expiresAt:
        Number(stored.expiresAt || 0) || null,

      ids:
        Array.isArray(stored.ids)
          ? stored.ids
          : [],

      quantities:
        stored.quantities &&
        typeof stored.quantities ===
          'object'
          ? stored.quantities
          : {},
    };
  } catch {
    return {
      createdAt: null,
      expiresAt: null,
      ids: [],
      quantities: {},
    };
  }
}


// Presentation only: all amounts and terms come from the existing cart snapshot.
function renderCheckoutSummary(items, totals) {
  const pickupGroups = new Map();
  const itemRows = items.map(({ product, quantity }) => {
    const dueNow = dueNowForProduct(product) * quantity;
    const future = (product.askingPricePYG - dueNowForProduct(product)) * quantity;
    if (product.saleMode === 'DELAYED' || product.pickupWindowStart || product.pickupAvailableDate) {
      const key = JSON.stringify([
        product.pickupWindowStart, product.pickupWindowEnd,
        product.pickupAvailableDate === product.pickupWindowStart ? null : product.pickupAvailableDate,
      ]);
      if (!pickupGroups.has(key)) pickupGroups.set(key, { product, labels: [] });
      pickupGroups.get(key).labels.push(`Ítem ${product.itemNumber || product.title}`);
    }
    return `
      <div class="checkout-item">
        <strong>${escapeHtml(product.title)}</strong>
        <span class="checkout-item-detail">${product.itemNumber ? `Ítem ${escapeHtml(product.itemNumber)} · ` : ''}Cantidad: ${quantity} · Precio unitario: ${formatPYG(product.askingPricePYG)}</span>
        <div class="checkout-item-payment">
          <span>${product.saleMode === 'DELAYED' ? `Ahora · Seña ${Number(product.depositPercent)}%` : 'A pagar ahora'}</span>
          <strong>${formatPYG(dueNow)}</strong>
        </div>
        ${future > 0 ? `<span class="checkout-item-detail">Saldo pendiente: ${formatPYG(future)}</span>` : ''}
      </div>`;
  }).join('');
  const pickupRows = Array.from(pickupGroups.values()).map(({ product, labels }) => `
    <p><strong>Disponibilidad original · ${escapeHtml(labels.join(', '))}</strong><br>
      ${escapeHtml(formatPickupWindow(product.pickupWindowStart, product.pickupWindowEnd))}${product.pickupAvailableDate && product.pickupAvailableDate !== product.pickupWindowStart ? ` · Desde ${escapeHtml(product.pickupAvailableDate)}` : ''}
    </p>`).join('');

  return `
    <span class="section-kicker">RESUMEN</span>
    <h2>Tu compra</h2>
    <dl class="checkout-totals">
      <div><dt>Valor total</dt><dd>${formatPYG(totals.total)}</dd></div>
      <div class="summary-due"><dt>A pagar ahora</dt><dd>${formatPYG(totals.dueNow)}</dd></div>
      <div><dt>Saldo pendiente</dt><dd>${formatPYG(totals.future)}</dd></div>
    </dl>
    <div class="checkout-items">${itemRows}</div>
    <div class="checkout-shared-terms">
      <p><strong>Retiro habitual del 6 al 12 de diciembre de 2026</strong><br>Se requiere un turno confirmado y el pago que corresponda.</p>
      ${totals.future > 0 ? `<p><strong>Pago final del saldo pendiente</strong><br>${DELAYED_FINAL_PAYMENT_WINDOW}</p>` : ''}
      ${pickupRows}
    </div>`;
}


async function renderCheckoutPage() {
  const main =
    document.querySelector('main');

  if (!main) {
    return;
  }

  document.title =
    'Finalizar compra | Venta de Mudanza';

  if (window.__staticCartReady) await window.__staticCartReady;
  if (!window.__staticCartSynchronized) {
    renderCheckoutLoadError(
      'No pudimos confirmar tu carrito.',
      'Intentá nuevamente en unos minutos.'
    );
    return;
  }

  if (window.__checkoutRecovery) {
    const recovered = window.__checkoutRecovery;
    window.location.replace(`/pedido/${encodeURIComponent(recovered.orderId)}?access=${encodeURIComponent(recovered.accessToken)}`);
    return;
  }

  const cart =
    getCheckoutCart();

  if (!cart.ids.length) {
    main.innerHTML = `
      <section class="empty-cart">
        <span>Finalizar compra</span>
        <h1>Tu carrito está vacío.</h1>
        <p>
          Volvé al catálogo para elegir artículos.
        </p>
        <a
          class="primary-action"
          href="/#articulos"
        >
          Ver artículos
        </a>
      </section>
    `;
    completeCheckoutRoute();
    return;
  }

  try {
    if (typeof window.loadAuthoritativeCatalog !== 'function') {
      throw new Error('No se pudo iniciar la carga del catálogo.');
    }
    await window.loadAuthoritativeCatalog();
  } catch (error) {
    console.error('Checkout:', error);
    renderCheckoutLoadError(
      'No se pudo cargar tu compra.',
      'No mostramos un estado incompleto. Intentá nuevamente en unos minutos.'
    );
    return;
  }

  const leaseExpiresAt = Number(cart.expiresAt || 0);

  const products =
    cart.ids
      .map(
        (id) =>
          getEmbeddedProductById(id)
      )
      .filter(Boolean);

  if (products.length !== cart.ids.length) {
    renderCheckoutLoadError(
      'No se pudieron cargar todos tus artículos.',
      'No mostramos una compra incompleta. Intentá nuevamente en unos minutos.'
    );
    return;
  }

  const items =
    products.map(
      (product) => {
        const quantity =
          Number(
            cart.quantities[
              product.id
            ] || 1
          );

        return {
          product,
          quantity,
        };
      }
    );

  const totals =
    items.reduce(
      (sum, entry) => {
        const unitDue =
          dueNowForProduct(
            entry.product
          );

        sum.total +=
          entry.product
            .askingPricePYG *
          entry.quantity;

        sum.dueNow +=
          unitDue *
          entry.quantity;

        sum.future +=
          (
            entry.product
              .askingPricePYG -
            unitDue
          ) *
          entry.quantity;

        return sum;
      },
      {
        total: 0,
        dueNow: 0,
        future: 0,
      }
    );

  main.innerHTML = `
    <section
      class="checkout-shell"
    >
      <div class="page-heading">
        <span class="section-kicker">
          FINALIZAR COMPRA
        </span>

        <h1>
          Tus datos
        </h1>

        ${leaseExpiresAt && typeof reservationCardHtml === 'function' ? reservationCardHtml('Completá este paso') : ''}
      </div>

      <div class="checkout-grid">

        <form
          id="checkout-form"
          class="checkout-card"
        >
          <label>
            <span>
              Nombre y apellido
            </span>

            <input
              type="text"
              name="name"
              autocomplete="name"
              required
            >
          </label>

          <label class="final-sale-acknowledgment">
            <input
              type="checkbox"
              name="finalSaleAcknowledged"
              value="true"
              required
            >
            <span>Entiendo que la mayoría de los artículos son usados, que todas las ventas son finales y que no se realizan entregas. Me corresponde retirar la compra en el domicilio del vendedor según la coordinación establecida. Revisaré los artículos al retirarlos y entiendo que, una vez retirados del domicilio, no se aceptan devoluciones, cambios ni reembolsos.</span>
          </label>

          <label>
            <span>
              WhatsApp
            </span>

            <input
              type="tel"
              name="phone"
              autocomplete="tel"
              placeholder="+595..."
              required
            >
          </label>

          <label>
            <span>
              Correo electrónico
              <small>
                (opcional)
              </small>
            </span>

            <input
              type="email"
              name="email"
              autocomplete="email"
            >
          </label>

          <p
            id="checkout-error"
            class="form-error"
            role="alert"
            hidden
          ></p>

          <button
            class="primary-action"
            type="submit"
          >
            Crear pedido y ver datos
            de transferencia
          </button>

        </form>

        <aside
          class="cart-summary checkout-order-summary"
        >
          ${renderCheckoutSummary(items, totals)}
        </aside>

      </div>
    </section>
  `;

  injectCheckoutStyles();

  startCheckoutLeaseCountdown();

  document
    .getElementById(
      'checkout-form'
    )
    ?.addEventListener(
      'submit',
      async function (event) {
        event.preventDefault();

        const form =
          event.currentTarget;

        const button =
          form.querySelector(
            'button[type="submit"]'
          );

        const errorBox =
          document.getElementById(
            'checkout-error'
          );

        const data =
          new FormData(form);

        if (data.get('finalSaleAcknowledged') !== 'true') {
          errorBox.textContent = 'Debés aceptar la política de venta final antes de crear el pedido.';
          errorBox.hidden = false;
          return;
        }

        button.disabled = true;

        button.textContent =
          'Creando pedido…';

        errorBox.hidden = true;

        try {
          let checkoutId = localStorage.getItem(CHECKOUT_ID_KEY);
          if (!checkoutId) {
            checkoutId = crypto.randomUUID();
            localStorage.setItem(CHECKOUT_ID_KEY, checkoutId);
          }
          const response =
            await fetch(
              '/api/orders/create',
              {
                method: 'POST',

                headers: {
                  'content-type':
                    'application/json',
                },

                body:
                  JSON.stringify({
                    buyer: {
                      name:
                        data.get(
                          'name'
                        ),

                      phone:
                        data.get(
                          'phone'
                        ),

                      email:
                        data.get(
                          'email'
                        ),
                    },

                    checkoutId,

                    finalSaleAcknowledged: true,
                    finalSalePolicyVersion: FINAL_SALE_POLICY_VERSION,

                    items:
                      items.map(
                        ({
                          product,
                          quantity,
                        }) => ({
                          productId:
                            product.id,

                          quantity,
                        })
                      ),
                  }),
              }
            );

          const result =
            await response.json();

          if (!response.ok) {
            throw new Error(
              result.error ||
              'No se pudo crear el pedido.'
            );
          }

          const saved = {
            id:
              result.order.id,

            access:
              result.accessToken,
          };

          localStorage.setItem(
            LAST_ORDER_KEY,
            JSON.stringify(saved)
          );

          localStorage.removeItem(
            CHECKOUT_CART_KEY
          );
          localStorage.removeItem(CHECKOUT_ID_KEY);
          if (typeof clearCartReservationUi === 'function') clearCartReservationUi();

          if (
            typeof updateStaticCartCount ===
            'function'
          ) {
            updateStaticCartCount();
          }

          window.location.assign(
            `/pedido/${encodeURIComponent(
              saved.id
            )}?access=${encodeURIComponent(
              saved.access
            )}`
          );
        } catch (error) {
          errorBox.textContent =
            error instanceof Error && !(error instanceof TypeError || error instanceof SyntaxError)
              ? error.message
              : 'No se pudo crear el pedido.';

          errorBox.hidden = false;

          button.disabled = false;

          button.textContent =
            'Crear pedido y ver datos de transferencia';
        }
      }
    );

  completeCheckoutRoute();
}

function completeCheckoutRoute() {
  document.documentElement.classList.remove('checkout-route-pending');
}

function renderCheckoutLoadError(title, message) {
  const main = document.querySelector('main');
  if (!main) return;

  main.innerHTML = `
    <section class="empty-cart" role="alert">
      <span>FINALIZAR COMPRA</span>
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
      <a class="primary-action" href="/checkout">Volver a intentar</a>
    </section>
  `;
  completeCheckoutRoute();
}


async function renderOrderPage() {
  const main =
    document.querySelector('main');

  if (!main) {
    return;
  }

  document.title =
    'Mi pedido | Venta de Mudanza';

  const path =
    window.location.pathname
      .replace(/\/+$/, '');

  const orderId =
    decodeURIComponent(
      path.slice(
        '/pedido/'.length
      )
    );

  const url =
    new URL(
      window.location.href
    );

  let access =
    url.searchParams.get(
      'access'
    );

  if (!access) {
    try {
      const saved =
        JSON.parse(
          localStorage.getItem(
            LAST_ORDER_KEY
          ) || 'null'
        );

      if (
        saved?.id === orderId
      ) {
        access =
          saved.access;
      }
    } catch {
      // Ignore invalid local state.
    }
  }

  if (!access) {
    main.innerHTML = `
      <section class="empty-cart">
        <span>Mi pedido</span>
        <h1>
          Falta el enlace privado.
        </h1>
        <p>
          Abrí el enlace original que
          recibiste al realizar la compra.
        </p>
      </section>
    `;

    return;
  }

  main.innerHTML = `
    <section class="empty-cart">
      <span>Mi pedido</span>
      <h1>
        Cargando pedido…
      </h1>
    </section>
  `;

  try {
    const response =
      await fetch(
        `/api/orders/get?id=${encodeURIComponent(
          orderId
        )}&access=${encodeURIComponent(
          access
        )}`,
        {
          cache: 'no-store',
        }
      );

    const result =
      await response.json();

    if (!response.ok) {
      throw new Error(
        result.error ||
        'No se pudo cargar el pedido.'
      );
    }

    localStorage.setItem(
      LAST_ORDER_KEY,
      JSON.stringify({
        id: orderId,
        access,
      })
    );

    displayOrder(
      result.order,
      access
    );
  } catch (error) {
    main.innerHTML = `
      <section class="empty-cart">
        <span>Mi pedido</span>

        <h1>
          No pudimos abrir el pedido.
        </h1>

        <p>
          ${escapeHtml(
            error instanceof Error && !(error instanceof TypeError || error instanceof SyntaxError)
              ? error.message
              : 'Intentá nuevamente.'
          )}
        </p>
      </section>
    `;
  }
}


function displayOrder(
  order,
  access
) {
  const main =
    document.querySelector('main');

  if(order.ownerRetention?.kind==='NO_CASH_OWNER_RETENTION'){
    main.innerHTML=`<section class="order-shell"><h1>Retención personal</h1><p>${escapeHtml(order.id)}</p>
      <section class="checkout-card" role="status"><p>Los artículos fueron retenidos por David y María. No hubo intercambio real de dinero, venta a cliente ni entrega.</p>
      <p>No realices una transferencia. El registro original se conserva como historial.</p></section></section>`;
    return;
  }

  if (order.status === 'CANCELLED') {
    const cancellationMessage = order.cancelledBy === 'CUSTOMER'
      ? 'Cancelaste este pedido. Los artículos fueron liberados y ya no están reservados para vos.'
      : order.cancelledBy === 'ADMIN'
        ? 'Este pedido fue cancelado por el vendedor. Los artículos fueron liberados y ya no están reservados para este pedido.'
        : 'Este pedido fue cancelado. Los artículos ya no están reservados para este pedido.';
    main.innerHTML = `
      <section class="order-shell">
        <div class="page-heading">
          <span class="section-kicker">MI PEDIDO</span>
          <h1>Pedido cancelado.</h1>
          <p>${escapeHtml(order.id)}</p>
        </div>
        <section class="checkout-card cancelled-order-card" role="status">
          <p>${escapeHtml(cancellationMessage)}</p>
          <p><strong>No realices una transferencia.</strong> Si ya transferiste, contactanos por WhatsApp.</p>
          <h2>Artículos del pedido cancelado</h2>
          <ul>${order.items.map(item => `<li><strong>${orderItemLabel(item)}</strong><br><span>Cantidad: ${item.quantity}</span></li>`).join('')}</ul>
          <div class="order-lower-actions">
            <a class="primary-action" href="/">Volver al catálogo</a>
            <a class="secondary-action" href="https://wa.me/595972588347?text=${encodeURIComponent(`Hola, quisiera consultar por mi pedido cancelado ${order.id}.`)}" target="_blank" rel="noreferrer">Consultar por WhatsApp</a>
          </div>
        </section>
      </section>
    `;
    injectCheckoutStyles();
    return;
  }

  const payments = order.payments || [];
  const paidAmount = Number(order.paidAmountPYG || 0);
  const remainingBalance = Number(order.remainingBalancePYG ?? order.totals.totalPYG);
  const grossOrderTotal = Number(order.grossOrderTotalPYG ?? order.totals.totalPYG ?? 0);
  const refundedAmount = Number(order.refundedAmountPYG || 0);
  const adjustedOrderTotal = Number(order.adjustedOrderTotalPYG ?? grossOrderTotal);
  const netReceived = Number(order.netReceivedPYG ?? paidAmount);
  const dueNow = Number(order.totals.dueNowPYG || 0);
  const delayedOrder = order.items.some(item => item.saleMode === 'DELAYED');
  const requiredDeposit = Math.min(adjustedOrderTotal, dueNow);
  const depositShortfall = Math.max(0, requiredDeposit - Math.max(0, netReceived));
  const expectedNow = delayedOrder && Date.now() < Date.parse('2026-12-01T00:00:00-03:00')
    ? depositShortfall : remainingBalance;
  const overpayment = Math.max(0, netReceived - adjustedOrderTotal);
  const paymentState = remainingBalance === 0 && (adjustedOrderTotal > 0 || paidAmount > 0)
    ? 'FULLY_PAID'
    : netReceived > 0 && depositShortfall > 0
      ? 'PARTIALLY_PAID'
      : requiredDeposit < adjustedOrderTotal && depositShortfall === 0 && remainingBalance > 0
        ? 'DEPOSIT_SATISFIED'
        : netReceived > 0 ? 'PARTIALLY_PAID' : 'UNPAID';
  const status = ['READY_TO_SCHEDULE', 'PICKUP_SCHEDULED', 'PICKED_UP'].includes(order.status)
    ? orderStatusLabel(order.status)
    : ({
        PARTIALLY_PAID: 'Pago parcial confirmado',
        DEPOSIT_SATISFIED: 'Seña confirmada',
        FULLY_PAID: 'Pago completo',
      })[paymentState] || orderStatusLabel(order.status);

  const fulfillmentParts = Array.isArray(order.fulfillments) && order.fulfillments.length
    ? order.fulfillments
    : [{ timingKey: 'IMMEDIATE', timingLabel: 'Retiro', items: order.items,
        dueNowPYG: dueNow, futureBalancePYG: Number(order.totals.futureBalancePYG || 0),
        schedulingEligible: false }];
  const items = fulfillmentParts.map(part => `
    <section class="order-fulfillment-part ${part.timingKey === 'IMMEDIATE' ? 'is-immediate' : 'is-delayed'}">
      <header>
        <span class="section-kicker">${escapeHtml(part.timingLabel).toUpperCase()}</span>
        <strong>Consultá la habilitación de cada artículo en la sección Retiro.</strong>
      </header>
      <div class="fulfillment-financials">
        <span>Pago requerido ahora: ${formatPYG(part.dueNowPYG)}</span>
        ${Number(part.futureBalancePYG || 0) > 0 ? `<span>Saldo posterior de estos artículos: ${formatPYG(part.futureBalancePYG)}</span>` : ''}
      </div>
      ${(part.items || []).map(
        (item) => `
          <article class="order-item ${item.image ? 'has-image' : ''}">
            ${
              item.image
                ? `
                  <img
                    src="/${stripLeadingSlash(
                      item.image
                    )}"
                    alt=""
                  >
                `
                : ''
            }

            <div>
              <strong>
                ${orderItemLabel(item)}
              </strong>

              <span>
                Cantidad:
                ${item.quantity}
              </span>

              <span>Precio unitario acordado: ${formatPYG(item.unitPricePYG)}</span>
              ${item.saleMode === 'DELAYED' ? `<span>Seña acordada: ${Number(item.depositPercent)}%</span>` : ''}

              <span>
                A pagar ahora:
                ${formatPYG(
                  item.dueNowPYG
                )}
              </span>

              ${
                item.futureBalancePYG > 0
                  ? `
                    ${
                      remainingBalance > 0
                        ? `
                          <span>
                            Saldo posterior:
                            ${formatPYG(
                              item.futureBalancePYG
                            )}
                          </span>

                          <span>Pago final: ${DELAYED_FINAL_PAYMENT_WINDOW}</span>
                        `
                        : ''
                    }

                    <span>Disponibilidad original: ${escapeHtml(formatPickupWindow(
                      item.pickupWindowStart,
                      item.pickupWindowEnd
                    ))}</span>

                    ${
                      remainingBalance === 0
                        ? '<span>El pago completo no adelanta la fecha de retiro.</span>'
                        : ''
                    }
                  `
                  : ''
              }
            </div>
          </article>
        `
      ).join('')}
    </section>
  `).join('');

  const awaitingInitialPayment = order.status === 'AWAITING_INITIAL_PAYMENT';
  const awaitingFinalPayment = order.status === 'DEPOSIT_CONFIRMED' && remainingBalance > 0;
  const receiptReceived = ['RECEIPT_RECEIVED', 'FINAL_RECEIPT_RECEIVED'].includes(order.status);
  const reservationExpired = order.status === 'RESERVATION_EXPIRED' || order.reservationState === 'EXPIRED';
  const customerCancellationEligible = awaitingInitialPayment && !order.receipt &&
    paidAmount === 0 && netReceived === 0 && payments.length === 0;
  const paymentActivityStarted = Boolean(order.receipt) || paidAmount > 0 || netReceived > 0 ||
    ['RECEIPT_RECEIVED', 'VERIFYING_PAYMENT', 'FINAL_RECEIPT_RECEIVED',
      'DEPOSIT_CONFIRMED', 'PAYMENT_CONFIRMED', 'PAID_IN_FULL',
      'READY_TO_SCHEDULE', 'PICKUP_SCHEDULED', 'PICKED_UP'].includes(order.status);
  const whatsappUrl = `https://wa.me/595972588347?text=${encodeURIComponent(
    `Hola, quisiera consultar por mi pedido ${order.id}.`
  )}`;

  if (reservationExpired) {
    main.innerHTML = `
      <section class="order-shell">
        <div class="page-heading">
          <span class="section-kicker">MI PEDIDO</span>
          <h1>${escapeHtml(order.id)}</h1>
          <p>Pedido de ${escapeHtml(order.buyer.name)}</p>
        </div>
        <section class="reservation-expired-card" role="alert">
          <span>RESERVA VENCIDA</span>
          <h2>Tu reserva venció. No realices la transferencia todavía.</h2>
          <p>Uno o más artículos ya no están disponibles para renovar este pedido completo. No cargues un comprobante ni transfieras dinero.</p>
          <p>Consultanos antes de intentar una nueva compra.</p>
        </section>
        <section class="checkout-card">
          <h2>Artículos del pedido</h2>
          ${items}
        </section>
        <a class="secondary-action" href="https://wa.me/595972588347?text=${encodeURIComponent(`Hola, quisiera consultar por la reserva vencida de mi pedido ${order.id}.`)}" target="_blank" rel="noreferrer">Consultar por WhatsApp</a>
      </section>
    `;
    injectCheckoutStyles();
    return;
  }

  const paymentHistory = payments.map(payment => `
    <article class="payment-history-entry">
      <strong>${escapeHtml(formatPaymentDate(payment.confirmedAt))}</strong>
      <span>${formatPYG(payment.amountPYG)}</span>
    </article>
  `).join('');

  main.innerHTML = `
    <section
      class="order-shell"
    >
      <div class="page-heading">
        <span class="section-kicker">
          MI PEDIDO
        </span>

        <h1>
          ${escapeHtml(
            order.id
          )}
        </h1>

        <p>
          Pedido de
          ${escapeHtml(
            order.buyer.name
          )}
        </p>
      </div>

      <div class="order-status-card">
        <span>
          Estado actual
        </span>

        <strong>
          ${escapeHtml(status)}
        </strong>
      </div>

      ${awaitingInitialPayment && order.holdExpiresAt ? `
        <section class="reservation-deadline-card" role="status">
          <span>RESERVA DEL PEDIDO</span>
          <strong>Reservado hasta: ${escapeHtml(formatOrderDeadline(order.holdExpiresAt))}</strong>
          <p>Los artículos están reservados mientras completás la transferencia y enviás el comprobante.</p>
          ${order.reservationRenewed ? '<p><strong>Tu reserva fue renovada por 2 horas.</strong></p>' : ''}
        </section>
      ` : ''}

      <div class="checkout-grid">
        <aside
          class="cart-summary order-payment-section"
        >
          <span class="section-kicker">
            PAGO
          </span>

          ${renderCustomerFinancialSummary(order)}

          ${
            awaitingInitialPayment || awaitingFinalPayment
              ? renderBankSection(
                  order,
                  access,
                  awaitingFinalPayment
                )
              : ''
          }

          ${paymentHistory ? `<section class="payment-history"><h3>Historial de pagos</h3>${paymentHistory}</section>` : ''}

          ${
            receiptReceived
              ? `
                <div class="pickup-confirm">
                  <strong>
                    ${order.status === 'FINAL_RECEIPT_RECEIVED' ? 'Comprobante del saldo recibido' : 'Comprobante recibido'}
                  </strong>

                  <span>
                    Ahora verificaremos que
                    los fondos hayan ingresado
                    a la cuenta. No necesitás
                    volver a cargarlo.
                  </span>
                </div>
              `
              : ''
          }
        </aside>

        <section
          class="checkout-card order-items-section"
        >
          <h2>
            Artículos
          </h2>

          ${items}
        </section>

      </div>

      <section class="checkout-card" id="pickup-scheduler" aria-live="polite">
        <h2>Retiro</h2>
        <p>Cargando horarios de retiro…</p>
      </section>

      <div class="order-lower-actions">
        <a
          class="secondary-action"
          target="_blank"
          rel="noreferrer"
          href="${whatsappUrl}"
        >
          Consultar por WhatsApp
        </a>
        ${customerCancellationEligible ? `
          <button class="destructive-secondary-action" id="cancel-order-trigger" type="button">
            Cancelar pedido
          </button>
        ` : ''}
      </div>

      ${paymentActivityStarted ? `
        <p class="payment-started-cancellation-help">
          ¿Necesitás cancelar? <a href="${whatsappUrl}" target="_blank" rel="noreferrer">Contactanos por WhatsApp.</a>
        </p>
      ` : ''}

      <div class="pickup-policy-reminder order-policy-reminder">
        <strong>Recordatorio: Revisá los artículos al retirarlos. Una vez retirados, la venta es final. Retiro únicamente.</strong>
        <span>${DELAYED_PICKUP_NOTICE}</span>
      </div>

      ${customerCancellationEligible ? `
        <dialog class="cancel-order-dialog" id="cancel-order-dialog" aria-labelledby="cancel-order-title" aria-describedby="cancel-order-description cancel-order-transfer-warning">
          <h2 id="cancel-order-title">¿Cancelar este pedido?</h2>
          <p id="cancel-order-description">Los artículos se liberarán inmediatamente y podrán ser comprados por otra persona.</p>
          <p id="cancel-order-transfer-warning"><strong>Si ya realizaste una transferencia, no canceles el pedido desde aquí. Contactanos por WhatsApp.</strong></p>
          <p class="form-error" id="cancel-order-error" role="alert" hidden></p>
          <div class="cancel-order-dialog-actions">
            <button class="primary-action" id="keep-order-button" type="button" autofocus>No, mantener pedido</button>
            <button class="destructive-action" id="confirm-cancel-order" type="button">Sí, cancelar pedido</button>
          </div>
        </dialog>
      ` : ''}
    </section>
  `;

  injectCheckoutStyles();

  setupPickupScheduler(order, access).then(() => {
    if (window.location.hash === '#pickup-scheduler') {
      document.getElementById('pickup-scheduler')?.scrollIntoView({ block: 'start' });
    }
  });

  if (awaitingInitialPayment || awaitingFinalPayment) {
    setupBankAliasCopy(order.bank?.alias);
    setupReceiptUpload(
      order,
      access
    );
  }

  if (customerCancellationEligible) {
    setupCustomerCancellation(order, access);
  }
}

function setupCustomerCancellation(order, access) {
  const trigger = document.getElementById('cancel-order-trigger');
  const dialog = document.getElementById('cancel-order-dialog');
  const keepOrder = document.getElementById('keep-order-button');
  const confirmCancellation = document.getElementById('confirm-cancel-order');
  const errorBox = document.getElementById('cancel-order-error');
  if (!trigger || !dialog || !keepOrder || !confirmCancellation || !errorBox) return;

  trigger.addEventListener('click', () => {
    errorBox.hidden = true;
    dialog.showModal();
  });
  keepOrder.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => trigger.focus());
  confirmCancellation.addEventListener('click', async () => {
    confirmCancellation.disabled = true;
    confirmCancellation.textContent = 'Cancelando pedido…';
    errorBox.hidden = true;
    try {
      const response = await fetch('/api/orders/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderId: order.id, access }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo cancelar el pedido.');
      dialog.close();
      displayOrder(result.order, access);
    } catch (error) {
      errorBox.textContent = error instanceof Error && !(error instanceof TypeError || error instanceof SyntaxError)
        ? error.message
        : 'No se pudo cancelar el pedido.';
      errorBox.hidden = false;
      confirmCancellation.disabled = false;
      confirmCancellation.textContent = 'Sí, cancelar pedido';
    }
  });
}

async function setupPickupScheduler(order, access) {
  const target = document.getElementById('pickup-scheduler');
  if (!target) return;
  try {
    const query = new URLSearchParams({ id: order.id, access });
    const response = await fetch(`/api/orders/pickup?${query}`, { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'No se pudieron cargar los horarios.');
    target.innerHTML = `<h2>Retiro</h2>
      <p>Hora de Paraguay. Nuevos turnos de una hora.</p>
      ${data.normalWindow ? `<p>Disponibilidad habitual de los artículos pendientes: ${escapeHtml(formatPickupWindow(data.normalWindow.startDate, data.normalWindow.endDate))}. El retiro requiere un turno confirmado y el pago que corresponda.</p>` : ''}
      <p>Para agendar cada artículo inmediato, Admin debe confirmar el pago total. Para un artículo de retiro posterior, debe confirmar la seña acordada; el saldo se paga antes de retirarlo. El pago total acordado y verificado satisface el requisito de pago de los artículos pendientes. Subir un comprobante no habilita el agendamiento.</p>
      ${customerCoordinatedPickupMarkup(data.coordinated)}
      <div class="pickup-fulfillment-list">
        ${(data.fulfillments || []).map((part, index) => {
          const appointment = part.appointment?.status === 'SCHEDULED' ? part.appointment : null;
          const current = appointment?.slotKey ? appointment.slotKey.replace('|', ' · ') : '';
          const formId = `pickup-scheduler-form-${index}`;
          return `<section class="pickup-fulfillment-card">
            <h3>Disponibilidad original: ${escapeHtml(part.timingLabel)}</h3>
            <p>Artículos: ${(part.items || []).map(item => escapeHtml(orderItemLabel(item))).join(', ')}</p>
            ${appointment ? `<p><strong>Horario confirmado:</strong> ${escapeHtml(current)}</p>` : ''}
            ${appointment ? `<p>Artículos agendados: ${(part.items || []).filter(item => appointment.itemIds == null || appointment.itemIds.includes(item.productId)).map(item => escapeHtml(orderItemLabel(item))).join(', ')}. El horario existente se conserva.</p>` : ''}
            <ul>${(part.itemEligibility || []).map(item => `<li>${escapeHtml(orderItemLabel(part.items.find(i => i.productId === item.productId)))}: ${item.delivered ? 'Ya entregado' : item.schedulingEligible ? item.fundingSource === 'FULL_ORDER' ? 'Pago total del pedido confirmado' : 'Pago requerido confirmado' : item.reviewRequired || item.reason === 'ITEM_ALLOCATION_REQUIRED' ? 'Pendiente de revisión o asignación del pago por Admin' : 'Pendiente de confirmación del pago requerido por Admin'}</li>`).join('')}</ul>
            ${part.writesPaused ? '<p role="status">Los cambios de retiros están pausados temporalmente. Tu pedido y horario existente se conservan.</p>' : part.schedulingEligible ? `<form id="${formId}" data-pickup-timing-key="${escapeHtml(part.timingKey)}">
              <fieldset><legend>Artículos para este retiro</legend>${(part.items || []).filter(item => (part.schedulableItemIds || []).includes(item.productId)).map(item => `<label><input type="checkbox" name="itemIds" value="${escapeHtml(item.productId)}"${!appointment || appointment.itemIds == null || appointment.itemIds.includes(item.productId) ? ' checked' : ''}> ${escapeHtml(orderItemLabel(item))}</label>`).join('')}</fieldset>
              <label>${appointment ? 'Cambiar horario' : 'Elegí un horario'}
                <select name="slotKey" required>
                  <option value="">Seleccioná fecha y horario</option>
                  ${(part.slots || []).filter(slot => slot.remaining > 0 || slot.selected).map(slot =>
                    `<option value="${escapeHtml(slot.key)}"${slot.selected ? ' selected' : ''}>${escapeHtml(slot.key.replace('|', ' · '))} · ${slot.remaining} lugar(es)</option>`).join('')}
                </select>
              </label>
              <button class="primary-action" type="submit">${appointment ? 'Cambiar retiro' : 'Agendar retiro'}</button>
              <p class="form-error" role="alert" hidden></p>
            </form>` : `<p>${part.status === 'CANCELLED' ? 'Pedido cancelado.' :
              part.itemEligibility?.length && part.itemEligibility.every(item => item.delivered) ? 'Todos los artículos de este grupo ya fueron entregados.' :
                part.itemIds?.length && data.coordinated?.appointments?.length ? 'Consultá los retiros coordinados arriba.' :
                  'No hay artículos habilitados para un nuevo retiro. Revisá la confirmación del pago y si la reserva sigue activa.'}</p>`}
          </section>`;
        }).join('')}
      </div>`;
    bindCustomerCoordinatedPickup(target, data.coordinated, order, access);
    target.querySelectorAll('[data-pickup-timing-key]').forEach(form => {
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const button = form.querySelector('button[type="submit"]');
        const error = form.querySelector('.form-error');
        if (button.disabled) return;
        button.disabled = true;
        error.hidden = true;
        try {
          const saved = await fetch('/api/orders/pickup', { method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ orderId: order.id, access,
              timingKey: form.dataset.pickupTimingKey,
              itemIds: new FormData(form).getAll('itemIds'),
              expectedRevision: data.fulfillments.find(part => part.timingKey === form.dataset.pickupTimingKey)?.appointment?.revision ?? 0,
              slotKey: new FormData(form).get('slotKey') }) });
          const result = await saved.json();
          if (!saved.ok) throw new Error(result.error || 'No se pudo agendar el retiro.');
          await setupPickupScheduler(order, access);
        } catch (problem) {
          error.textContent = problem instanceof TypeError || problem instanceof SyntaxError
            ? 'No se pudo agendar el retiro. Intenta de nuevo.' : problem.message;
          error.hidden = false;
          button.disabled = false;
        }
      });
    });
  } catch (error) {
    target.innerHTML = `<h2>Retiro</h2><p>${escapeHtml(error instanceof TypeError || error instanceof SyntaxError ? 'No se pudieron cargar los horarios. Intenta de nuevo.' : error.message)}</p>`;
  }
}

function customerCoordinatedPickupMarkup(coordinated) {
  if (!coordinated) return '';
  const { appointments, option } = coordinated;
  const slots = option?.slots.filter(slot => slot.remaining > 0 || slot.selected) || [];
  return `${appointments.map(appointment => `<section class="pickup-fulfillment-card">
    <h3>Retiro coordinado</h3>
    <p><strong>Horario confirmado:</strong> ${escapeHtml(appointment.slotKey.replace('|', ' · '))}</p>
    <p>Artículos: ${appointment.items.map(item => escapeHtml(orderItemLabel(item))).join(', ')}</p>
    ${appointment.ownerException ? '<p><strong>Excepción de horario autorizada por el propietario.</strong></p>' : ''}
    ${appointment.ownerManaged ? '<p>Contactá a Admin si necesitás cambiar este retiro.</p>' : ''}
    </section>`).join('')}
    ${slots.length ? `<section class="pickup-fulfillment-card"><h3>Retirar juntos los artículos pendientes</h3>
      <form data-customer-coordinated-pickup><label>Horario<select name="slotKey" required>
        <option value="">Seleccioná fecha y horario</option>${slots.map(slot =>
        `<option value="${escapeHtml(slot.key)}"${slot.selected ? ' selected' : ''}>${escapeHtml(slot.key.replace('|', ' · '))} · ${slot.remaining} lugar(es)</option>`).join('')}
      </select></label><button class="primary-action" type="submit">${option.appointment ? 'Cambiar retiro conjunto' : 'Agendar retiro conjunto'}</button>
      <p class="form-error" role="alert" hidden></p></form></section>` : ''}`;
}

function bindCustomerCoordinatedPickup(target, coordinated, order, access) {
  const form = target.querySelector('[data-customer-coordinated-pickup]');
  if (!form || !coordinated?.option) return;
  const { appointment, revisions } = coordinated.option;
  let newId;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const error = form.querySelector('.form-error');
    if (button.disabled) return;
    button.disabled = true;
    error.hidden = true;
    try {
      const response = await fetch('/api/orders/pickup', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'coordinate', orderId: order.id, access, revisions,
          id: appointment ? appointment.timingKey.split(':')[1] : (newId ??= crypto.randomUUID()),
          slotKey: new FormData(form).get('slotKey') }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo agendar el retiro.');
      await setupPickupScheduler(order, access);
    } catch (problem) {
      error.textContent = problem instanceof TypeError || problem instanceof SyntaxError ?
        'No se pudo agendar el retiro. Intenta de nuevo.' : problem.message;
      error.hidden = false;
      button.disabled = false;
    }
  });
}


function renderCustomerFinancialSummary(order) {
  const grossOrderTotal = Number(order.grossOrderTotalPYG ?? order.totals?.totalPYG ?? 0);
  const paidAmount = Number(order.paidAmountPYG || 0);
  const refundedAmount = Number(order.refundedAmountPYG || 0);
  const adjustedOrderTotal = Number(order.adjustedOrderTotalPYG ?? grossOrderTotal);
  const netReceived = Number(order.netReceivedPYG ?? paidAmount);
  const remainingBalance = Number(order.remainingBalancePYG ?? grossOrderTotal);
  const dueNow = Number(order.totals?.dueNowPYG || 0);
  const delayedOrder = order.items?.some(item => item.saleMode === 'DELAYED');
  const mixedOrder = delayedOrder && order.items?.some(item => item.saleMode === 'IMMEDIATE');
  const depositShortfall = Math.max(0,
    Math.min(adjustedOrderTotal, dueNow) - Math.max(0, netReceived));
  const expectedNow = delayedOrder && Date.now() < Date.parse('2026-12-01T00:00:00-03:00')
    ? depositShortfall : remainingBalance;
  const overpayment = Math.max(0, netReceived - adjustedOrderTotal);
  const installmentRows = delayedOrder ? `
    <div><dt>${mixedOrder ? 'Pago inicial requerido' : 'Seña requerida'}</dt><dd>${formatPYG(Math.min(adjustedOrderTotal, dueNow))}</dd></div>
    <div><dt>${mixedOrder ? 'Faltante del pago inicial' : 'Faltante de seña'}</dt><dd>${formatPYG(depositShortfall)}</dd></div>
    <div><dt>Importe esperado ahora</dt><dd>${formatPYG(expectedNow)}</dd></div>
    ${remainingBalance > expectedNow ? `<div><dt>Saldo posterior tras este pago</dt><dd>${formatPYG(remainingBalance - expectedNow)}</dd></div>` : ''}
  ` : '';
  const overpaymentRow = overpayment > 0
    ? `<div><dt>Saldo a favor</dt><dd>${formatPYG(overpayment)}</dd></div>` : '';

  if (refundedAmount > 0) {
    return `
      <dl>
        <div><dt>Total original</dt><dd>${formatPYG(grossOrderTotal)}</dd></div>
        <div><dt>Ajuste / reembolso</dt><dd>${formatPYG(refundedAmount)}</dd></div>
        <div><dt>Total ajustado</dt><dd>${formatPYG(adjustedOrderTotal)}</dd></div>
        <div class="summary-due"><dt>Pagado</dt><dd>${formatPYG(paidAmount)}</dd></div>
        <div><dt>Reembolsado</dt><dd>${formatPYG(refundedAmount)}</dd></div>
        <div><dt>Saldo pendiente</dt><dd>${formatPYG(remainingBalance)}</dd></div>
        ${installmentRows}
        ${overpaymentRow}
      </dl>
    `;
  }

  return `
    <dl>
      <div><dt>Valor total</dt><dd>${formatPYG(grossOrderTotal)}</dd></div>
      <div class="summary-due"><dt>Pagado</dt><dd>${formatPYG(paidAmount)}</dd></div>
      <div><dt>Saldo pendiente</dt><dd>${formatPYG(remainingBalance)}</dd></div>
      ${installmentRows}
      ${overpaymentRow}
    </dl>
  `;
}


function renderBankSection(
  order,
  access,
  finalPayment = false
) {
  if (!order.bank?.configured) {
    return `
      <div class="pickup-confirm">
        <strong>
          Datos bancarios pendientes
        </strong>

        <span>
          No realices la transferencia
          todavía. Los datos bancarios
          se están configurando.
        </span>
      </div>
    `;
  }

  return `
    <div class="bank-details">
      <h3>${finalPayment ? 'Pagos adicionales' : 'Datos para transferencia'}</h3>

      ${finalPayment ? renderCustomerFinancialSummary(order) : ''}

      <dl>
        <div>
          <dt>Titular</dt>
          <dd>
            ${escapeHtml(
              order.bank.accountName
            )}
          </dd>
        </div>

        <div>
          <dt>CI</dt>
          <dd>
            ${escapeHtml(
              order.bank.identification
            )}
          </dd>
        </div>

        <div>
          <dt>Entidad</dt>
          <dd>
            ${escapeHtml(
              order.bank.bankName
            )}
          </dd>
        </div>

        <div>
          <dt>N° de cuenta</dt>
          <dd>
            ${escapeHtml(
              order.bank.accountNumber
            )}
          </dd>
        </div>

        <div>
          <dt>Moneda</dt>
          <dd>
            ${escapeHtml(
              order.bank.currency
            )}
          </dd>
        </div>
      </dl>

      <div class="bank-alias">
        <div>
          <span>Alias</span>
          <input
            id="bank-alias-value"
            type="text"
            readonly
            value="${escapeHtml(order.bank.alias)}"
            aria-label="Alias bancario"
          >
        </div>
        <button
          class="secondary-action"
          id="copy-bank-alias"
          type="button"
        >Copiar alias</button>
        <small id="bank-alias-copy-status" role="status" aria-live="polite"></small>
      </div>

      ${finalPayment
        ? `<p>Podés realizar un pago adicional de hasta <strong>${formatPYG(order.remainingBalancePYG)}</strong>. Cada importe se descuenta del saldo cuando el vendedor lo verifica.</p>`
        : Number(order.totals.futureBalancePYG || 0) > 0
          ? `<p>Podés transferir la seña de <strong>${formatPYG(order.totals.dueNowPYG)}</strong>, un importe mayor, o el pago total de <strong>${formatPYG(order.totals.totalPYG)}</strong>. El vendedor registrará el importe real verificado.</p>`
          : `<p>Transferí exactamente <strong>${formatPYG(order.totals.totalPYG)}</strong>.</p>`
      }

      <form
        id="receipt-form"
        class="receipt-upload-highlight"
        aria-labelledby="receipt-upload-heading"
      >
        <h3 id="receipt-upload-heading">${finalPayment ? 'Después de transferir este pago, subí tu comprobante aquí' : 'Después de transferir, subí tu comprobante aquí'}</h3>
        <p>Necesitamos que cargues el comprobante en esta página para poder verificar tu pago. No lo envíes solamente por WhatsApp.</p>
        <label>
          <span>
            Elegí el archivo de tu comprobante
          </span>

          <input
            type="file"
            name="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            required
            aria-describedby="receipt-file-help receipt-error"
          >
        </label>

        <p
          id="receipt-error"
          class="form-error"
          role="alert"
          hidden
        ></p>

        <button
          class="primary-action"
          type="submit"
        >
          Enviar comprobante
        </button>

        <small id="receipt-file-help">
          JPEG, PNG, WebP o PDF.
          Máximo 3 MB.
        </small>
        <p class="receipt-verification-note">Subir el comprobante no confirma el pago. El vendedor debe verificar que los fondos hayan ingresado.</p>
      </form>
    </div>
  `;
}


function setupBankAliasCopy(alias) {
  const button =
    document.getElementById('copy-bank-alias');

  if (!button || !alias) {
    return;
  }

  button.addEventListener('click', async function () {
    const status =
      document.getElementById('bank-alias-copy-status');

    try {
      await navigator.clipboard.writeText(alias);
      status.textContent = 'Alias copiado';
    } catch {
      const aliasValue =
        document.getElementById('bank-alias-value');

      aliasValue.focus();
      aliasValue.select();
      status.textContent = 'Alias seleccionado; cópialo.';
    }
  });
}


function setupReceiptUpload(
  order,
  access
) {
  const form =
    document.getElementById(
      'receipt-form'
    );

  if (!form) {
    return;
  }

  form.addEventListener(
    'submit',
    async function (event) {
      event.preventDefault();

      const button =
        form.querySelector(
          'button[type="submit"]'
        );

      const errorBox =
        document.getElementById(
          'receipt-error'
        );

      const data =
        new FormData(form);

      const fileInput = form.querySelector('input[type="file"]');
      const file = data.get('file');
      let validationError = '';
      if (!file || !file.name) validationError = 'Selecciona el comprobante.';
      else if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(file.type)) {
        validationError = 'El comprobante debe ser JPEG, PNG, WebP o PDF.';
      } else if (file.size <= 0 || file.size > 3_000_000) {
        validationError = 'El comprobante debe pesar entre 1 byte y 3 MB.';
      }
      if (validationError) {
        errorBox.textContent = validationError;
        errorBox.hidden = false;
        fileInput.setAttribute('aria-invalid', 'true');
        fileInput.focus();
        return;
      }
      fileInput.removeAttribute('aria-invalid');

      data.append(
        'orderId',
        order.id
      );

      data.append(
        'access',
        access
      );

      button.disabled = true;

      button.textContent =
        'Enviando comprobante…';

      errorBox.hidden = true;

      try {
        const response =
          await fetch(
            '/api/orders/receipt',
            {
              method: 'POST',
              body: data,
            }
          );

        const result =
          await response.json();

        if (!response.ok) {
          throw new Error(
            result.error ||
            'No se pudo enviar el comprobante.'
          );
        }

        displayOrder(
          result.order,
          access
        );
      } catch (error) {
        errorBox.textContent =
          error instanceof Error && !(error instanceof TypeError || error instanceof SyntaxError)
            ? error.message
            : 'No se pudo enviar el comprobante.';

        errorBox.hidden = false;

        button.disabled = false;

        button.textContent =
          'Enviar comprobante';
      }
    }
  );
}


function orderStatusLabel(status) {
  const labels = {
    CANCELLED: 'Pedido cancelado',
    RESERVATION_EXPIRED: 'Reserva vencida',
    AWAITING_INITIAL_PAYMENT:
      'Esperando transferencia',

    RECEIPT_RECEIVED:
      'Comprobante recibido',

    FINAL_RECEIPT_RECEIVED:
      'Comprobante del saldo recibido',

    VERIFYING_PAYMENT:
      'Verificando pago',

    INITIAL_PAYMENT_CONFIRMED:
      'Pago inicial confirmado',

    BALANCE_DUE:
      'Saldo pendiente',

    PAID_IN_FULL:
      'Pago completo',

    PAYMENT_CONFIRMED:
      'Pago confirmado',

    DEPOSIT_CONFIRMED:
      'Seña confirmada',
  
    READY_TO_SCHEDULE:
      'Listo para coordinar retiro',

    PICKUP_SCHEDULED:
      'Retiro programado',

    PICKED_UP:
      'Retirado',
  };

  return (
    labels[status] ||
    'Estado por confirmar'
  );
}


function formatOrderDeadline(value) {
  return new Date(Number(value)).toLocaleString('es-PY', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}


function formatPaymentDate(value) {
  if (!value) return 'Fecha no disponible';
  return new Date(Number(value)).toLocaleDateString('es-PY', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}


function paymentTypeLabel(type) {
  return ({
    DEPOSIT: 'Seña',
    FINAL: 'Pago del saldo',
    FULL: 'Pago total',
    PENDING: 'Pendiente de clasificación',
  })[type] || type || '';
}


function orderItemLabel(item) {
  const number = item.itemNumber == null
    ? ''
    : `Item ${String(item.itemNumber).padStart(3, '0')} · `;
  return `${escapeHtml(number)}${escapeHtml(item.title)}`;
}


function startCheckoutLeaseCountdown() {
  const cart = getCheckoutCart();
  if (cart.expiresAt && typeof startCartReservationCountdown === 'function') {
    startCartReservationCountdown(cart.expiresAt);
  }
}


function injectCheckoutStyles() {
  if (
    document.getElementById(
      'checkout-extra-styles'
    )
  ) {
    return;
  }

  const style =
    document.createElement(
      'style'
    );

  style.id =
    'checkout-extra-styles';

  style.textContent = `
    .checkout-shell,
    .order-shell {
      max-width: 1180px;
      margin: 0 auto;
      padding: 48px 24px 80px;
    }

    .checkout-grid {
      display: grid;
      grid-template-columns:
        minmax(0, 1.5fr)
        minmax(280px, .75fr);
      gap: 32px;
      align-items: start;
    }

    .order-shell > .checkout-grid {
      grid-template-areas: "items payment";
    }

    .order-items-section {
      grid-area: items;
      min-width: 0;
    }

    .order-payment-section {
      grid-area: payment;
      min-width: 0;
      align-self: start;
    }

    .checkout-card,
    .order-status-card {
      background: var(--paper);
      border: 1px solid var(--line);
      border-radius: 16px;
      padding: 24px;
    }

    .checkout-card {
      display: grid;
      gap: 18px;
    }

    .pickup-policy-reminder {
      display: grid;
      gap: 9px;
      border: 2px solid var(--clay);
      border-radius: 12px;
      background: #fff8f4;
      padding: 18px;
    }

    .final-sale-acknowledgment {
      grid-template-columns: 22px 1fr;
      align-items: start;
      gap: 12px !important;
      border: 2px solid var(--forest);
      border-radius: 12px;
      background: #f3faf6;
      padding: 16px;
      font-weight: 700;
      line-height: 1.5;
    }

    .checkout-card .final-sale-acknowledgment input {
      width: 20px;
      min-height: 20px;
      margin: 2px 0 0;
      padding: 0;
    }

    .pickup-policy-reminder span {
      display: block;
    }

    .order-policy-reminder {
      margin-top: 18px;
      padding: 14px 16px;
      border-width: 1px;
      font-size: .92rem;
    }

    .order-lower-actions {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 12px;
      margin-top: 22px;
    }

    .order-lower-actions .primary-action,
    .order-lower-actions .secondary-action,
    .order-lower-actions button {
      width: auto;
    }

    .destructive-secondary-action,
    .destructive-action {
      min-height: 44px;
      padding: 11px 16px;
      border-radius: 8px;
      cursor: pointer;
      font: inherit;
      font-weight: 700;
    }

    .destructive-secondary-action {
      border: 1px solid #9c2f24;
      background: transparent;
      color: #8a2a20;
    }

    .destructive-action {
      border: 1px solid #9c2f24;
      background: #9c2f24;
      color: white;
    }

    .destructive-action:disabled {
      cursor: wait;
      opacity: .65;
    }

    .payment-started-cancellation-help {
      margin: 14px 0 0;
      color: var(--muted);
    }

    .payment-started-cancellation-help a {
      font-weight: 700;
    }

    .cancel-order-dialog {
      width: min(520px, calc(100% - 32px));
      margin: auto;
      padding: 24px;
      border: 1px solid var(--line);
      border-radius: 16px;
      background: var(--paper);
      color: inherit;
      box-shadow: 0 18px 60px rgba(19, 36, 27, .28);
    }

    .cancel-order-dialog::backdrop {
      background: rgba(19, 36, 27, .58);
    }

    .cancel-order-dialog h2 {
      margin-top: 0;
    }

    .cancel-order-dialog-actions {
      display: flex;
      justify-content: flex-end;
      flex-wrap: wrap;
      gap: 12px;
      margin-top: 22px;
    }

    .cancelled-order-card {
      margin-top: 24px;
    }

    .order-fulfillment-part,
    .pickup-fulfillment-card {
      display: grid;
      gap: 12px;
      padding: 16px;
      border: 1px solid var(--line);
      border-left: 4px solid var(--forest);
      border-radius: 10px;
      background: #fffdfa;
    }

    .order-fulfillment-part + .order-fulfillment-part,
    .pickup-fulfillment-card + .pickup-fulfillment-card {
      margin-top: 14px;
    }

    .order-fulfillment-part.is-delayed {
      border-left-color: #b27622;
      background: #fff8e7;
    }

    .order-fulfillment-part header,
    .fulfillment-financials,
    .pickup-fulfillment-list {
      display: grid;
      gap: 6px;
    }

    .pickup-fulfillment-card fieldset label {
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
    .pickup-fulfillment-card input[type="checkbox"] { width: auto; }
    .pickup-fulfillment-card h3 {
      margin: 0;
    }

    .checkout-card label,
    #receipt-form label {
      display: grid;
      gap: 7px;
    }

    .checkout-card input,
    #receipt-form input {
      width: 100%;
      min-height: 46px;
      padding: 10px 12px;
      border: 1px solid var(--line);
      border-radius: 8px;
      background: white;
      color: inherit;
    }

    .checkout-order-summary .checkout-totals { margin: 0 0 16px; }
    .checkout-order-summary .checkout-totals .summary-due {
      display: grid;
      gap: 4px;
      margin: 8px 0;
      padding: 14px;
      border-radius: 10px;
      background: #e7f1eb;
      color: var(--forest-dark);
    }
    .checkout-order-summary .summary-due dd { font-size: 1.9rem !important; line-height: 1.15; text-align: left; }
    .checkout-order-summary .checkout-items { gap: 0; }
    .checkout-order-summary .checkout-item { padding: 12px 0; gap: 4px; }
    .checkout-order-summary .checkout-item-detail { font-size: 14px !important; color: var(--muted); }
    .checkout-item-payment { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .checkout-shared-terms { font-size: .85rem; line-height: 1.45; }
    .checkout-shared-terms p, .checkout-shared-terms strong { font-size: 14px !important; }
    .checkout-shared-terms p { margin: 12px 0 0; }

    .checkout-items,
    .bank-details,
    #receipt-form {
      display: grid;
      gap: 14px;
    }

    #receipt-form.receipt-upload-highlight {
      margin-top: 20px;
      padding: 22px;
      border: 2px solid var(--forest);
      border-radius: 14px;
      background: #edf5ef;
      box-shadow: 0 5px 18px rgba(23, 62, 46, .10);
    }

    #receipt-form h3 {
      margin: 0;
      font-size: 1.4rem;
      line-height: 1.3;
      color: var(--forest-dark);
    }

    #receipt-form p { margin: 0; line-height: 1.5; }
    #receipt-form label > span { font-weight: 700; }
    #receipt-form input[type="file"] { border: 2px solid var(--forest); }
    #receipt-form input[type="file"]::file-selector-button {
      padding: 10px 12px;
      margin-right: 10px;
      border: 0;
      border-radius: 6px;
      background: var(--forest);
      color: white;
      font-weight: 700;
      cursor: pointer;
    }
    #receipt-form .primary-action { width: 100%; min-height: 50px; font-weight: 700; }
    #receipt-form .receipt-verification-note { font-size: .9rem; }

    .payment-history {
      display: grid;
      gap: 10px;
      margin-top: 18px;
    }

    .payment-history-entry {
      display: grid;
      gap: 4px;
      padding: 12px;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: white;
    }

    .checkout-item,
    .order-item {
      display: grid;
      gap: 5px;
      padding: 14px 0;
      border-bottom:
        1px solid var(--line);
    }

    .order-item {
      grid-template-columns: 1fr;
    }

    .order-item.has-image {
      grid-template-columns: 86px 1fr;
    }

    .order-item img {
      width: 86px;
      height: 86px;
      object-fit: cover;
      border-radius: 10px;
    }

    .order-item > div {
      display: grid;
      gap: 5px;
    }

    .order-status-card {
      margin: 20px 0 28px;
      display: flex;
      justify-content: space-between;
      gap: 20px;
      align-items: center;
    }

    .order-status-card strong {
      font-size: 1.1rem;
    }

    .reservation-deadline-card,
    .reservation-expired-card {
      display: grid;
      gap: 8px;
      margin: 0 0 28px;
      padding: 22px;
      border-radius: 14px;
    }

    .reservation-deadline-card {
      border: 2px solid var(--forest);
      background: #edf5ef;
    }

    .reservation-deadline-card > strong {
      font-size: 1.3rem;
    }

    .reservation-deadline-card p,
    .reservation-expired-card p,
    .reservation-expired-card h2 {
      margin: 0;
    }

    .reservation-expired-card {
      border: 3px solid #9c2f24;
      background: #fff0ed;
      color: #6f1f18;
    }

    .bank-details {
      margin-top: 18px;
      padding-top: 18px;
      border-top:
        1px solid var(--line);
    }

    .bank-details dl {
      display: grid;
      gap: 8px;
    }

    .bank-details dl > div {
      display: flex;
      justify-content: space-between;
      gap: 18px;
    }

    .bank-alias {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px 16px;
      padding: 14px;
      border: 1px solid var(--forest);
      border-radius: 10px;
      background: #f1f7f3;
    }

    .bank-alias > div {
      display: grid;
      gap: 3px;
      margin-right: auto;
    }

    .bank-alias > div span {
      color: var(--muted);
      font-size: .82rem;
    }

    .bank-alias > div input {
      min-width: min(22rem, 100%);
      min-height: 42px;
      padding: 6px 9px;
      border: 1px solid var(--line);
      border-radius: 6px;
      background: #fff;
      color: var(--forest-dark);
      font-size: 1.15rem;
      font-weight: 800;
      overflow-wrap: anywhere;
    }

    .bank-alias button {
      min-height: 42px;
      cursor: pointer;
    }

    .bank-alias small {
      flex-basis: 100%;
    }

    @media (max-width: 760px) {
      .checkout-grid {
        grid-template-columns: 1fr;
      }

      .order-shell > .checkout-grid {
        grid-template-areas:
          "payment"
          "items";
      }

      .order-status-card {
        align-items: flex-start;
        flex-direction: column;
      }

      .order-lower-actions,
      .cancel-order-dialog-actions {
        align-items: stretch;
        flex-direction: column;
      }

      .order-lower-actions .primary-action,
      .order-lower-actions .secondary-action,
      .order-lower-actions button,
      .cancel-order-dialog-actions button {
        width: 100%;
        text-align: center;
      }

      .cancel-order-dialog {
        padding: 20px;
      }
    }
  `;

  document.head.appendChild(
    style
  );
}
