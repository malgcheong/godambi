// Apple 푸시(APNs)로 보내기. 출입증(JWT, ES256)은 한 번 만들어 50분 동안 다시 쓴다(Apple 은 20~60분 사이 갱신을 권함).

import { b64url } from './ticket.js';

const enc = new TextEncoder();
const HOSTS = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };
const JWT_TTL_MS = 50 * 60 * 1000;

let cached = null; // { keyId, at, jwt }

function pemToDer(pem) {
  const text = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

export async function providerToken({ key, keyId, teamId }, now = Date.now()) {
  if (cached && cached.keyId === keyId && now - cached.at < JWT_TTL_MS) return cached.jwt;
  const header = b64url(enc.encode(JSON.stringify({ alg: 'ES256', kid: keyId })));
  const claims = b64url(enc.encode(JSON.stringify({ iss: teamId, iat: Math.floor(now / 1000) })));
  const signingKey = await crypto.subtle.importKey('pkcs8', pemToDer(key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  // WebCrypto 의 ECDSA 서명은 r||s(64바이트) 모양이라 JWS 에 그대로 쓴다.
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signingKey, enc.encode(`${header}.${claims}`)));
  const jwt = `${header}.${claims}.${b64url(sig)}`;
  cached = { keyId, at: now, jwt };
  return jwt;
}

export function resetTokenCache() {
  cached = null;
}

/**
 * 알림 하나를 보낸다. 결과: { status: 'sent' | 'gone' | 'failed', apnsStatus, reason? }
 * 'gone' 이면 그 기기 토큰은 더 쓸 수 없다(앱을 지움 등). 데몬이 짝을 지우면 된다.
 */
export async function sendPush({ fetchImpl = fetch, creds, bundleId, token, env, payload, collapseId }) {
  const jwt = await providerToken(creds);
  const headers = {
    authorization: `bearer ${jwt}`,
    'apns-topic': bundleId,
    'apns-push-type': 'alert',
    'apns-priority': '10',
    'content-type': 'application/json',
  };
  if (collapseId) headers['apns-collapse-id'] = collapseId.slice(0, 64);
  const res = await fetchImpl(`${HOSTS[env]}/3/device/${token}`, { method: 'POST', headers, body: JSON.stringify(payload) });
  if (res.status === 200) return { status: 'sent', apnsStatus: 200 };
  let reason;
  try {
    reason = (await res.json()).reason;
  } catch {
    reason = undefined;
  }
  if (res.status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered') {
    return { status: 'gone', apnsStatus: res.status, reason };
  }
  if (res.status === 403 && reason === 'ExpiredProviderToken') resetTokenCache();
  return { status: 'failed', apnsStatus: res.status, reason };
}
