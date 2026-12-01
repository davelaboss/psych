import { retirosSessions } from './_shared/retiros-session.mjs';

const signIn = `
  <section class="sign-in">
    <h1>Retiros</h1>
    <form id="retiros-login" method="post">
      <label for="access-key">Clave de acceso</label>
      <input id="access-key" type="password" autocomplete="current-password" required>
      <button type="submit">Ingresar</button>
      <p id="login-status" role="status"></p>
    </form>
  </section>`;

const calendar = `
  <header class="page-heading"><h1>Retiros</h1><button id="logout" type="button">Cerrar sesión</button></header>
  <nav class="views" aria-label="Vista del calendario">
    <button type="button" data-view="agenda" aria-pressed="true">Agenda</button>
    <button type="button" data-view="day" aria-pressed="false">Día</button>
    <button type="button" data-view="week" aria-pressed="false">Semana</button>
    <button type="button" data-view="four" aria-pressed="false">4 semanas</button>
  </nav>
  <div class="date-nav">
    <button id="previous" type="button" aria-label="Período anterior">‹</button>
    <p id="period"></p>
    <button id="next" type="button" aria-label="Período siguiente">›</button>
    <button id="today" type="button">Hoy</button>
  </div>
  <div class="refresh">
    <p id="last-updated">Sin actualización</p>
    <button id="refresh" type="button">Actualizar</button>
  </div>
  <p id="calendar-status" role="status"></p>
  <div id="calendar-grid"></div>
  <section id="appointments" aria-label="Turnos"></section>`;

function page(content, status = 200) {
  return new Response(`<!doctype html>
<html lang="es-PY">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Retiros</title>
  <link rel="stylesheet" href="/css/retiros.css">
  <script type="module" src="/js/retiros.js"></script>
</head>
<body><main>${content}</main></body>
</html>`, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    },
  });
}

export function createRetirosPageHandler(sessions = retirosSessions) {
  return async request => {
    if (!['GET', 'HEAD'].includes(request.method)) {
      return page('<h1>Método no permitido</h1>', 405);
    }
    try {
      return page(await sessions.authorized(request) ? calendar : signIn);
    } catch {
      return page('<h1>Retiros</h1><p>No se pudo verificar la sesión.</p><a href="/retiros">Reintentar</a>', 503);
    }
  };
}

export default createRetirosPageHandler();
