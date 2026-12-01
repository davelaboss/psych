import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { getStore } from '@netlify/blobs';
import { sameOriginMutation } from './admin-sessions.mjs';

const cookieName = '__Host-psych_retiros';
const sessionKey = 'maria';
const lifetimeSeconds = 30 * 24 * 60 * 60;
const opaqueToken = /^[A-Za-z0-9_-]{43}$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const cookie = (token, age) =>
  `${cookieName}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;

function requestToken(request) {
  const cookies = (request.headers.get('cookie') || '').split(';')
    .map(value => value.trim()).filter(value => value.startsWith(cookieName + '='));
  const token = cookies[0]?.slice(cookieName.length + 1);
  return cookies.length === 1 && opaqueToken.test(token || '') ? token : null;
}

export function createRetirosSessions({
  store = () => getStore({ name: 'retiros-sessions', consistency: 'strong' }),
  credential = () => process.env.RETIROS_MARIA_ACCESS_KEY,
  now = Date.now,
} = {}) {
  function binding() {
    const key = credential();
    return opaqueToken.test(key || '') ? hash('retiros-maria-v1:' + key) : null;
  }

  async function current(request) {
    const token = requestToken(request);
    const expectedBinding = binding();
    if (!token || !expectedBinding) return null;
    const entry = await store().getWithMetadata(sessionKey, { type: 'json' });
    const session = entry?.data;
    if (session?.tokenHash !== hash(token) || session.binding !== expectedBinding ||
        !Number.isFinite(session.expiresAt) || session.expiresAt <= now()) return null;
    return entry;
  }

  return {
    async authorized(request) {
      const origin = request.headers.get('origin');
      if ((origin && origin !== new URL(request.url).origin) ||
          ['cross-site', 'same-site'].includes(request.headers.get('sec-fetch-site'))) return false;
      return Boolean(await current(request));
    },

    async login(request, key) {
      if (!sameOriginMutation(request)) return { status: 403 };
      const expected = binding();
      if (!expected) return { status: 503 };
      if (typeof key !== 'string' || !opaqueToken.test(key) ||
          !timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(hash('retiros-maria-v1:' + key), 'hex'))) {
        return { status: 401 };
      }
      const token = randomBytes(32).toString('base64url');
      await store().setJSON(sessionKey, {
        binding: expected,
        tokenHash: hash(token),
        expiresAt: now() + lifetimeSeconds * 1000,
      });
      return { status: 200, cookie: cookie(token, lifetimeSeconds) };
    },

    async logout(request) {
      if (!sameOriginMutation(request)) return { status: 403 };
      const entry = await current(request);
      if (entry) {
        // A second browser may have just signed in. Revoke only the observed session.
        await store().setJSON(sessionKey, { revoked: true }, { onlyIfMatch: entry.etag });
      }
      return { status: 200, cookie: cookie('', 0) };
    },
  };
}

export const retirosSessions = createRetirosSessions();
