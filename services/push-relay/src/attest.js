// App Attest 확인: 표를 달라는 쪽이 App Store·TestFlight 에서 받은 진짜 고담비 앱인지 Apple 의 보증서로 본다.
//
// 앱이 하는 일(Push.swift):
//   1. 중계기에서 도전값(challenge)을 받는다(POST /v1/challenge).
//   2. DCAppAttestService 로 이 기기 안에 열쇠를 만들고, Apple 에 「이 열쇠는 진짜 앱 것」 보증서(attestation)를 받는다.
//      보증서에는 clientDataHash = SHA256(challenge + "|" + 기기 토큰 + "|" + env) 가 묶여 있다.
//   3. POST /v1/ticket {token, env, challenge, keyId, attestation} 을 보낸다.
//
// 여기서 확인하는 것(Apple 문서 「Validating apps that connect to your server」 순서):
//   - 보증서 인증서 사슬이 Apple App Attestation Root CA 까지 이어지고, 지금 유효하다.
//   - 잎 인증서의 nonce 확장(1.2.840.113635.100.8.2) = SHA256(authData ‖ clientDataHash).
//   - keyId = SHA256(잎 인증서 공개 열쇠) 이고, authData 의 credentialId 와 같다.
//   - authData 의 rpIdHash = SHA256("<팀 ID>.<번들 ID>"), 횟수 0, aaguid 가 appattest(배포) 또는 appattestdevelop(개발).
// 도전값은 중계기 서명으로만 확인한다(저장하지 않는다). 5분 지나면 받지 않는다.

import { b64url, unb64url } from './ticket.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Apple App Attestation Root CA (https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem).
 * SHA-256 지문 1C:B9:82:3B:A2:8B:A6:AD:2D:33:A0:06:94:1D:E2:AE:4F:51:3E:F1:D4:E8:31:B9:F7:E0:FA:7B:62:42:C9:32, 2045-03-15 까지. */
export const APPLE_ROOT_PEM = `-----BEGIN CERTIFICATE-----
MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYw
JAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0YXRpb24gUm9vdCBDQTETMBEGA1UECgwK
QXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNa
Fw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlv
biBSb290IENBMRMwEQYDVQQKDApBcHBsZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9y
bmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdh
NbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9au
Yen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9TgS41o0IwQDAPBgNVHRMBAf8EBTADAQH/
MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYw
CgYIKoZIzj0EAwMDaAAwZQIwQgFGnByvsiVbpTKwSga0kP0e8EeDS4+sQmTvb7vn
53O5+FRXgeLhpJ06ysC5PrOyAjEAp5U4xDgEgllF7En3VcE3iexZZtKeYnpqtijV
oyFraWVIyd/dganmrduC1bmTBGwD
-----END CERTIFICATE-----`;

const CHALLENGE_TTL_S = 300;
const AAGUID_PROD = 'appattest\0\0\0\0\0\0\0';
const AAGUID_DEV = 'appattestdevelop';

export class AttestError extends Error {}
const fail = (why) => {
  throw new AttestError(why);
};

// ---------- 도전값 ----------

async function hmac(secret) {
  if (!secret || secret.length < 32) throw new Error('TICKET_SECRET 가 없거나 짧아요(32자 이상)');
  return crypto.subtle.importKey('raw', enc.encode(`challenge:${secret}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function issueChallenge(secret, now = Date.now()) {
  const nonce = crypto.getRandomValues(new Uint8Array(16));
  const body = `${b64url(nonce)}.${Math.floor(now / 1000)}`;
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmac(secret), enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}

export async function checkChallenge(secret, challenge, now = Date.now()) {
  if (typeof challenge !== 'string' || challenge.length > 200) return false;
  const parts = challenge.split('.');
  if (parts.length !== 3) return false;
  const [nonce, issued, sig] = parts;
  let ok = false;
  try {
    ok = await crypto.subtle.verify('HMAC', await hmac(secret), unb64url(sig), enc.encode(`${nonce}.${issued}`));
  } catch {
    return false;
  }
  const age = Math.floor(now / 1000) - Number(issued);
  return ok && Number.isFinite(age) && age >= -30 && age <= CHALLENGE_TTL_S;
}

/** 앱과 똑같이 만든다: SHA256(challenge|token|env). */
export async function clientDataHash(challenge, token, apnsEnv) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${challenge}|${token}|${apnsEnv}`)));
}

// ---------- CBOR(보증서 겉봉) ----------

/** App Attest 보증서에 나오는 것만 읽는다: 정수·바이트·글자·배열·맵. */
export function cbor(bytes) {
  let at = 0;
  const need = (n) => {
    if (at + n > bytes.length) fail('cbor_short');
  };
  const len = (info) => {
    if (info < 24) return info;
    const size = { 24: 1, 25: 2, 26: 4, 27: 8 }[info];
    if (!size) fail('cbor_len');
    need(size);
    let n = 0;
    for (let i = 0; i < size; i++) n = n * 256 + bytes[at + i];
    at += size;
    return n;
  };
  const item = (depth) => {
    if (depth > 8) fail('cbor_deep');
    need(1);
    const head = bytes[at++];
    const major = head >> 5;
    const n = len(head & 31);
    switch (major) {
      case 0:
        return n;
      case 1:
        return -1 - n;
      case 2:
        need(n);
        at += n;
        return bytes.subarray(at - n, at);
      case 3:
        need(n);
        at += n;
        return dec.decode(bytes.subarray(at - n, at));
      case 4:
        return Array.from({ length: n }, () => item(depth + 1));
      case 5: {
        const map = new Map();
        for (let i = 0; i < n; i++) {
          const key = item(depth + 1);
          map.set(key, item(depth + 1));
        }
        return map;
      }
      default:
        return fail('cbor_type');
    }
  };
  const value = item(0);
  if (at !== bytes.length) fail('cbor_trailing');
  return value;
}

// ---------- DER(인증서) ----------

/** DER 한 덩이: { tag, start(머리 포함), body(내용 시작), end }. */
function der(bytes, at = 0) {
  if (at + 2 > bytes.length) fail('der_short');
  const tag = bytes[at];
  let n = bytes[at + 1];
  let body = at + 2;
  if (n & 0x80) {
    const size = n & 0x7f;
    if (size < 1 || size > 3 || body + size > bytes.length) fail('der_len');
    n = 0;
    for (let i = 0; i < size; i++) n = n * 256 + bytes[body + i];
    body += size;
  }
  const end = body + n;
  if (end > bytes.length) fail('der_short');
  return { tag, start: at, body, end };
}

function children(bytes, node) {
  const out = [];
  for (let at = node.body; at < node.end; ) {
    const child = der(bytes, at);
    out.push(child);
    at = child.end;
  }
  return out;
}

const content = (bytes, node) => bytes.subarray(node.body, node.end);

function oid(bytes) {
  const parts = [Math.floor(bytes[0] / 40), bytes[0] % 40];
  let n = 0;
  for (let i = 1; i < bytes.length; i++) {
    n = n * 128 + (bytes[i] & 0x7f);
    if (!(bytes[i] & 0x80)) {
      parts.push(n);
      n = 0;
    }
  }
  return parts.join('.');
}

function time(bytes, node) {
  const s = dec.decode(content(bytes, node));
  // UTCTime YYMMDDhhmmssZ, GeneralizedTime YYYYMMDDhhmmssZ
  const m = node.tag === 0x17 ? /^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/.exec(s) : /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/.exec(s);
  if (!m) fail('der_time');
  let year = Number(m[1]);
  if (node.tag === 0x17) year += year < 50 ? 2000 : 1900;
  return Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
}

const CURVES = { '1.2.840.10045.3.1.7': ['P-256', 32], '1.3.132.0.34': ['P-384', 48] };
const HASHES = { '1.2.840.10045.4.3.2': 'SHA-256', '1.2.840.10045.4.3.3': 'SHA-384' };

/** 인증서에서 필요한 것만 꺼낸다. */
export function parseCert(bytes) {
  const top = der(bytes);
  if (top.tag !== 0x30 || top.end !== bytes.length) fail('cert_shape');
  const [tbs, sigAlg, sigVal] = children(bytes, top);
  if (!tbs || !sigAlg || !sigVal) fail('cert_shape');
  let parts = children(bytes, tbs);
  if (parts[0]?.tag === 0xa0) parts = parts.slice(1); // 판 번호
  const [, , , validity, , spki, ...rest] = parts;
  if (!validity || !spki) fail('cert_shape');
  const [notBefore, notAfter] = children(bytes, validity);
  const [spkiAlg, spkiKey] = children(bytes, spki);
  const [, curveOid] = children(bytes, spkiAlg);
  const curve = CURVES[oid(content(bytes, curveOid))];
  if (!curve) fail('cert_curve');
  const extensions = new Map();
  const extsWrap = rest.find((n) => n.tag === 0xa3);
  if (extsWrap) {
    const [seq] = children(bytes, extsWrap);
    for (const ext of children(bytes, seq)) {
      const fields = children(bytes, ext);
      const value = fields[fields.length - 1];
      extensions.set(oid(content(bytes, fields[0])), content(bytes, value));
    }
  }
  const [sigAlgOid] = children(bytes, sigAlg);
  const hash = HASHES[oid(content(bytes, sigAlgOid))];
  if (!hash) fail('cert_sigalg');
  const sigBits = content(bytes, sigVal);
  return {
    tbs: bytes.subarray(tbs.start, tbs.end),
    spki: bytes.subarray(spki.start, spki.end),
    publicPoint: content(bytes, spkiKey).subarray(1), // BIT STRING 앞의 남는 비트 수 한 바이트를 뺀다
    curve: curve[0],
    curveSize: curve[1],
    notBefore: time(bytes, notBefore),
    notAfter: time(bytes, notAfter),
    hash,
    signature: sigBits.subarray(1),
    extensions,
  };
}

/** DER ECDSA 서명(SEQUENCE{r, s})을 WebCrypto 가 받는 r‖s 로 바꾼다. */
function rawSignature(sig, size) {
  const seq = der(sig);
  const [r, s] = children(sig, seq);
  const out = new Uint8Array(size * 2);
  for (const [i, node] of [r, s].entries()) {
    let v = content(sig, node);
    while (v.length > size && v[0] === 0) v = v.subarray(1);
    if (v.length > size) fail('sig_len');
    out.set(v, i * size + (size - v.length));
  }
  return out;
}

async function signedBy(cert, issuer) {
  const key = await crypto.subtle.importKey('spki', issuer.spki, { name: 'ECDSA', namedCurve: issuer.curve }, false, ['verify']);
  return crypto.subtle.verify({ name: 'ECDSA', hash: cert.hash }, key, rawSignature(cert.signature, issuer.curveSize), cert.tbs);
}

export function pemToDer(pem) {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

/** nonce 확장 값: OCTET STRING 안의 SEQUENCE { [1] { OCTET STRING nonce } } 에서 32바이트를 꺼낸다. */
function extensionNonce(value) {
  let node = der(value);
  for (let depth = 0; depth < 4 && node.tag !== 0x04; depth++) {
    const [child] = children(value, node);
    if (!child) break;
    node = child;
  }
  if (node.tag !== 0x04) fail('nonce_shape');
  return content(value, node);
}

/**
 * 보증서를 확인한다. 맞으면 { env: 'production' | 'development' } 를 준다. 아니면 AttestError.
 * @param {{ attestation: string, keyId: string, clientDataHash: Uint8Array, appId: string, rootPem?: string, now?: number }} input
 */
export async function verifyAttestation({ attestation, keyId, clientDataHash: hash, appId, rootPem = APPLE_ROOT_PEM, now = Date.now() }) {
  if (typeof attestation !== 'string' || attestation.length > 12000) fail('attestation_missing');
  if (typeof keyId !== 'string' || keyId.length > 100) fail('keyid_missing');
  let raw;
  let keyIdBytes;
  try {
    raw = Uint8Array.from(atob(attestation), (c) => c.charCodeAt(0));
    keyIdBytes = Uint8Array.from(atob(keyId), (c) => c.charCodeAt(0));
  } catch {
    fail('base64');
  }
  const obj = cbor(raw);
  if (!(obj instanceof Map) || obj.get('fmt') !== 'apple-appattest') fail('fmt');
  const stmt = obj.get('attStmt');
  const authData = obj.get('authData');
  const x5c = stmt instanceof Map ? stmt.get('x5c') : null;
  if (!Array.isArray(x5c) || x5c.length !== 2 || !(authData instanceof Uint8Array)) fail('shape');

  // 1. 인증서 사슬: 잎 ← 중간 ← Apple 루트.
  const leaf = parseCert(x5c[0]);
  const middle = parseCert(x5c[1]);
  const root = parseCert(pemToDer(rootPem));
  for (const cert of [leaf, middle, root]) {
    if (now < cert.notBefore || now > cert.notAfter) fail('cert_expired');
  }
  if (!(await signedBy(middle, root))) fail('chain_middle');
  if (!(await signedBy(leaf, middle))) fail('chain_leaf');

  // 2. nonce = SHA256(authData ‖ clientDataHash) 가 잎 인증서에 박혀 있다.
  const ext = leaf.extensions.get('1.2.840.113635.100.8.2');
  if (!ext) fail('nonce_missing');
  const joined = new Uint8Array(authData.length + hash.length);
  joined.set(authData);
  joined.set(hash, authData.length);
  if (!same(extensionNonce(ext), await sha256(joined))) fail('nonce_mismatch');

  // 3. keyId = SHA256(잎 공개 열쇠).
  if (leaf.publicPoint.length !== 65 || leaf.publicPoint[0] !== 4) fail('leaf_key');
  if (!same(await sha256(leaf.publicPoint), keyIdBytes)) fail('keyid_mismatch');

  // 4. authData: rpIdHash(32) flags(1) count(4) aaguid(16) credIdLen(2) credId
  if (authData.length < 55) fail('authdata_short');
  if (!same(authData.subarray(0, 32), await sha256(enc.encode(appId)))) fail('app_mismatch');
  const count = new DataView(authData.buffer, authData.byteOffset + 33, 4).getUint32(0);
  if (count !== 0) fail('counter');
  const aaguid = dec.decode(authData.subarray(37, 53));
  const credLen = (authData[53] << 8) | authData[54];
  if (!same(authData.subarray(55, 55 + credLen), keyIdBytes)) fail('credid_mismatch');
  if (aaguid === AAGUID_PROD) return { env: 'production' };
  if (aaguid === AAGUID_DEV) return { env: 'development' };
  return fail('aaguid');
}
