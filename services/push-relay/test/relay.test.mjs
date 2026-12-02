// node --test services/push-relay/test  (의존성 없음. Node 의 WebCrypto 로 돈다)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeHandler } from '../src/index.js';
import { resetTokenCache } from '../src/apns.js';
import { issueTicket, readTicket, unb64url } from '../src/ticket.js';
import { readFileSync } from 'node:fs';

const FIX = JSON.parse(readFileSync(new URL('./attest-fixture.json', import.meta.url), 'utf8'));

const SECRET = 'x'.repeat(40);
const TOKEN = 'ab'.repeat(32);

async function testKeyPem() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const b64 = Buffer.from(der).toString('base64');
  return { pem: `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----\n`, publicKey: pair.publicKey };
}

async function env(extra = {}) {
  const { pem, publicKey } = await testKeyPem();
  return {
    env: { APNS_KEY: pem, APNS_KEY_ID: 'KEYID12345', APNS_TEAM_ID: '65X52X2Z5S', BUNDLE_ID: 'io.github.malgcheong.godambi', TICKET_SECRET: SECRET, ...extra },
    publicKey,
  };
}

const post = (path, body) => new Request(`https://relay.test${path}`, { method: 'POST', body: JSON.stringify(body) });

test('표는 서명으로만 확인되고, 고친 표는 거절된다', async () => {
  const ticket = await issueTicket(SECRET, TOKEN, 'sandbox');
  assert.deepEqual((await readTicket(SECRET, ticket)).token, TOKEN);
  assert.equal(await readTicket('y'.repeat(40), ticket), null);
  const [body, sig] = ticket.split('.');
  assert.equal(await readTicket(SECRET, `${body}x.${sig}`), null);
  assert.equal(await readTicket(SECRET, 'garbage'), null);
  await assert.rejects(issueTicket(SECRET, 'not-hex', 'sandbox'));
});

test('ATTEST_MODE: off 는 sandbox 표만, trust 는 보증서 없이도, 기본(apple)은 보증서가 있어야 준다', async () => {
  const handle = makeHandler();
  const off = (await env({ ATTEST_MODE: 'off' })).env;
  assert.equal((await handle(post('/v1/ticket', { token: TOKEN, env: 'sandbox' }), off)).status, 200);
  assert.equal((await handle(post('/v1/ticket', { token: TOKEN, env: 'production' }), off)).status, 403);
  const trust = (await env({ ATTEST_MODE: 'trust' })).env;
  const res = await handle(post('/v1/ticket', { token: TOKEN, env: 'production' }), trust);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).attested, false);
  const on = (await env()).env;
  const refused = await handle(post('/v1/ticket', { token: TOKEN, env: 'sandbox' }), on);
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).error, 'attest_required');
});

// ---------- App Attest (가짜 사슬 attest-fixture.json 으로) ----------

const attestEnv = async (extra = {}) => (await env({ ATTEST_ROOT_PEM: FIX.rootPem, ...extra })).env;
const ticketBody = (v, extra = {}) => ({ token: FIX.token, env: v.env, challenge: v.challenge, keyId: v.keyId, attestation: v.attestation, ...extra });

test('App Attest: 맞는 보증서면 확인된 표(a:1)를 준다', async () => {
  const handle = makeHandler(undefined, () => FIX.now + 60_000);
  const res = await handle(post('/v1/ticket', ticketBody(FIX.production)), await attestEnv());
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.attested, true);
  const ticket = await readTicket(SECRET, body.ticket);
  assert.equal(ticket.attested, true);
  assert.equal(ticket.env, 'production');
  // trust 모드에서도 보증서가 오면 확인한다.
  const trust = await handle(post('/v1/ticket', ticketBody(FIX.production)), await attestEnv({ ATTEST_MODE: 'trust' }));
  assert.equal((await trust.json()).attested, true);
});

test('App Attest: 진짜 아이폰 크기(5KB 넘는) 요청도 받는다', async () => {
  // 가짜 사슬은 1KB 남짓이라 본문 한도에 안 걸렸지만, 진짜 보증서는 5KB 안팎이다(빌드 6 에서 400 bad_json).
  const handle = makeHandler(undefined, () => FIX.now + 60_000);
  const res = await handle(post('/v1/ticket', ticketBody(FIX.production, { pad: 'x'.repeat(6000) })), await attestEnv());
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  // 알림 보내기는 여전히 작은 한도로 막는다.
  const push = await handle(post('/v1/push', { ticket: 'x', kind: 'test', pad: 'x'.repeat(3000) }), await attestEnv());
  assert.equal(push.status, 400);
});

test('App Attest: 고치거나 다른 데서 가져온 보증서는 거절한다', async () => {
  const handle = makeHandler(undefined, () => FIX.now + 60_000);
  const e = await attestEnv();
  const why = async (body, environment = e) => {
    const res = await handle(post('/v1/ticket', body), environment);
    assert.equal(res.status, 403);
    const out = await res.json();
    return out.reason ?? out.error;
  };
  // 다른 기기 토큰에 붙이면 nonce 가 맞지 않는다.
  assert.equal(await why(ticketBody(FIX.production, { token: 'cd'.repeat(32) })), 'nonce_mismatch');
  // 다른 열쇠 ID.
  assert.equal(await why(ticketBody(FIX.production, { keyId: FIX.development.keyId })), 'keyid_mismatch');
  // 다른 앱(번들 ID).
  assert.equal(await why(ticketBody(FIX.production), await attestEnv({ BUNDLE_ID: 'com.example.other' })), 'app_mismatch');
  // 진짜 Apple 루트로 보면 가짜 사슬은 이어지지 않는다.
  assert.equal(await why(ticketBody(FIX.production), (await env()).env), 'chain_middle');
  // 도전값을 고치면.
  assert.equal(await why(ticketBody(FIX.production, { challenge: `${FIX.production.challenge}x` })), 'bad_challenge');
  // 개발용 보증서로 배포 알림 길(production) 표는 안 된다.
  assert.equal(await why(ticketBody(FIX.development)), 'attest_env');
  // 망가진 보증서.
  assert.equal(await why(ticketBody(FIX.production, { attestation: 'AAAA' })), 'cbor_trailing');
});

test('App Attest: 5분 지난 도전값은 받지 않는다', async () => {
  const late = makeHandler(undefined, () => FIX.now + 6 * 60_000);
  const res = await late(post('/v1/ticket', ticketBody(FIX.production)), await attestEnv());
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, 'bad_challenge');
});

test('도전값: 서명이 맞고 5분 안이면 받는다', async () => {
  const handle = makeHandler();
  const res = await handle(post('/v1/challenge', {}), (await env()).env);
  const { challenge } = await res.json();
  const { checkChallenge } = await import('../src/attest.js');
  assert.ok(await checkChallenge(SECRET, challenge));
  assert.ok(!(await checkChallenge(SECRET, challenge, Date.now() + 10 * 60_000)));
  assert.ok(!(await checkChallenge('y'.repeat(40), challenge)));
});

test('push: 기본(apple) 모드에서는 확인 안 된 옛 표를 410 으로 돌려 데몬이 짝을 지우게 한다', async () => {
  resetTokenCache();
  const handle = makeHandler(async () => new Response(null, { status: 200 }));
  const old = await issueTicket(SECRET, TOKEN, 'production');
  const res = await handle(post('/v1/push', { ticket: old, kind: 'done' }), (await env()).env);
  assert.equal(res.status, 410);
  assert.equal((await res.json()).reason, 'not_attested');
  // 옮기는 동안(trust)에는 옛 표도 보낸다.
  assert.equal((await handle(post('/v1/push', { ticket: old, kind: 'done' }), (await env({ ATTEST_MODE: 'trust' })).env)).status, 200);
});

test('push: Apple 에 맞는 주소·머리·출입증·내용으로 보낸다', async () => {
  resetTokenCache();
  const { env: e, publicKey } = await env();
  const calls = [];
  const handle = makeHandler(async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: 200 });
  });
  const ticket = await issueTicket(SECRET, TOKEN, 'sandbox', Date.now(), true);
  const res = await handle(post('/v1/push', { ticket, kind: 'permission', member: '맥 앱\n출시', memberId: 'm1', requestId: 'r9' }), e);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, `https://api.sandbox.push.apple.com/3/device/${TOKEN}`);
  assert.equal(init.headers['apns-topic'], 'io.github.malgcheong.godambi');
  assert.equal(init.headers['apns-push-type'], 'alert');
  assert.equal(init.headers['apns-collapse-id'], 'r9');
  const payload = JSON.parse(init.body);
  assert.equal(payload.aps.alert.title, '맥 앱 출시 승인 대기');
  assert.equal(payload.aps.category, 'PERMISSION');
  assert.equal(payload.requestId, 'r9');

  // 출입증(JWT)이 우리 키로 서명됐는지 공개키로 확인한다.
  const jwt = init.headers.authorization.replace('bearer ', '');
  const [h, c, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(unb64url(h)).toString()), { alg: 'ES256', kid: 'KEYID12345' });
  assert.equal(JSON.parse(Buffer.from(unb64url(c)).toString()).iss, '65X52X2Z5S');
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, unb64url(s), new TextEncoder().encode(`${h}.${c}`));
  assert.ok(ok);
});

test('push: 나쁜 표·종류는 거절, Apple 이 토큰을 버리면 410', async () => {
  resetTokenCache();
  const { env: e } = await env();
  const ticket = await issueTicket(SECRET, TOKEN, 'production', Date.now(), true);
  let handle = makeHandler(async () => new Response(null, { status: 200 }));
  assert.equal((await handle(post('/v1/push', { ticket: 'nope', kind: 'done' }), e)).status, 401);
  assert.equal((await handle(post('/v1/push', { ticket, kind: 'hack' }), e)).status, 400);
  assert.equal((await handle(post('/v1/push', { ticket, kind: 'ask', member: '세션' }), e)).status, 200);
  assert.equal((await handle(post('/v1/push', { ticket, kind: 'test' }), e)).status, 200);

  handle = makeHandler(async () => new Response(JSON.stringify({ reason: 'Unregistered' }), { status: 410 }));
  assert.equal((await handle(post('/v1/push', { ticket, kind: 'done' }), e)).status, 410);

  handle = makeHandler(async () => new Response(JSON.stringify({ reason: 'TooManyRequests' }), { status: 429 }));
  const res = await handle(post('/v1/push', { ticket, kind: 'failed' }), e);
  assert.equal(res.status, 502);
  assert.equal((await res.json()).reason, 'TooManyRequests');
});

test('push: 횟수 제한 바인딩이 막으면 429', async () => {
  resetTokenCache();
  const { env: e } = await env({ PUSH_LIMIT: { limit: async () => ({ success: false }) } });
  const handle = makeHandler(async () => new Response(null, { status: 200 }));
  const ticket = await issueTicket(SECRET, TOKEN, 'sandbox', Date.now(), true);
  assert.equal((await handle(post('/v1/push', { ticket, kind: 'done' }), e)).status, 429);
});
