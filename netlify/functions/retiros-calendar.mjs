import { jsonResponse } from './_shared/commerce.mjs';
import { readRetiros, validRetirosRange } from './_shared/retiros-reading.mjs';
import { retirosSessions } from './_shared/retiros-session.mjs';
import { sameOriginMutation } from './_shared/admin-sessions.mjs';

const errors = {
  401: 'El acceso no es válido o la sesión venció.',
  403: 'Origen no permitido.',
  503: 'El acceso a Retiros no está disponible en este momento.',
};

export function createRetirosCalendarHandler({ sessions = retirosSessions, read = readRetiros } = {}) {
  return async request => {
    const { method } = request;
    if (!['GET', 'POST', 'DELETE'].includes(method)) return jsonResponse({ error: 'Método no permitido.' }, 405);
    try {
      if (method === 'GET') {
        if (!await sessions.authorized(request)) return jsonResponse({ error: errors[401] }, 401);
        const url = new URL(request.url);
        const start = url.searchParams.get('start') || '';
        const end = url.searchParams.get('end') || '';
        if (!validRetirosRange(start, end)) return jsonResponse({ error: 'Elegí un período de hasta 28 días.' }, 400);
        return jsonResponse(await read(start, end, url.origin));
      }
      if (!sameOriginMutation(request)) return jsonResponse({ error: errors[403] }, 403);
      let result;
      if (method === 'POST') {
        const body = await request.text();
        if (body.length > 200) return jsonResponse({ error: 'Solicitud inválida.' }, 400);
        let data;
        try { data = JSON.parse(body); } catch { return jsonResponse({ error: 'Solicitud inválida.' }, 400); }
        result = await sessions.login(request, data?.key);
      } else {
        result = await sessions.logout(request);
      }
      const response = result.status === 200 ? jsonResponse({ ok: true })
        : jsonResponse({ error: errors[result.status] }, result.status);
      if (result.cookie) response.headers.set('set-cookie', result.cookie);
      return response;
    } catch {
      console.error('RETIROS_REQUEST_FAILED', { method });
      return jsonResponse({ error: method === 'GET' ? 'No se pudieron cargar los retiros.' : errors[503] }, 503);
    }
  };
}

export default createRetirosCalendarHandler();
