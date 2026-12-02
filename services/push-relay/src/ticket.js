// 「보내도 되는 표」: 중계기가 기기 토큰을 넣어 서명해 준다. 저장하지 않고 서명만으로 확인한다.
//
// 모양: base64url(JSON 내용) + "." + base64url(HMAC-SHA256(내용))
// 내용: { v: 1, t: 기기 토큰(hex), e: "production" | "sandbox", i: 발급 시각(초), a?: 1(App Attest 로 확인한 앱) }

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function unb64url(text) {
  const s = atob(text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function hmacKey(secret) {
  if (!secret || secret.length < 32) throw new Error('TICKET_SECRET 가 없거나 짧아요(32자 이상)');
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

/** APNs 기기 토큰은 16진수 문자열이다(보통 64자). */
export function validToken(token) {
  return typeof token === 'string' && /^[0-9a-f]{64,200}$/.test(token);
}

export function validEnv(env) {
  return env === 'production' || env === 'sandbox';
}

export async function issueTicket(secret, token, apnsEnv, now = Date.now(), attested = false) {
  if (!validToken(token)) throw new Error('기기 토큰 모양이 아니에요');
  if (!validEnv(apnsEnv)) throw new Error('env 는 production 이나 sandbox');
  const body = b64url(enc.encode(JSON.stringify({ v: 1, t: token, e: apnsEnv, i: Math.floor(now / 1000), ...(attested ? { a: 1 } : {}) })));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}

/** 맞으면 { token, env, issuedAt, attested } 를, 아니면 null 을 준다. */
export async function readTicket(secret, ticket) {
  if (typeof ticket !== 'string' || ticket.length > 1024) return null;
  const [body, sig, extra] = ticket.split('.');
  if (!body || !sig || extra !== undefined) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), unb64url(sig), enc.encode(body));
  } catch {
    return null;
  }
  if (!ok) return null;
  try {
    const data = JSON.parse(dec.decode(unb64url(body)));
    if (data.v !== 1 || !validToken(data.t) || !validEnv(data.e)) return null;
    return { token: data.t, env: data.e, issuedAt: data.i, attested: data.a === 1 };
  } catch {
    return null;
  }
}
