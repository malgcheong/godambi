// 고담비 푸시 중계기 (Cloudflare Worker)
//
// 모든 사용자의 데몬이 같이 쓰는 하나뿐인 중계기다. 사용자 목록도, 저장하는 것도 없다.
// - POST /v1/challenge : App Attest 에 묶을 도전값을 준다(5분).
// - POST /v1/ticket : 아이폰 앱이 「보내도 되는 표」를 받는다(진짜 앱인지 App Attest 로 확인한 뒤).
// - POST /v1/push   : 데몬이 표와 알림 종류(permission·ask·done·failed·test)를 보내면 Apple 푸시로 넘긴다.
// 세션 내용·명령 원문은 받지 않는다. 알림에는 종류와 세션 이름만 싣는다.
//
// 비밀값(wrangler secret): APNS_KEY(.p8 내용), TICKET_SECRET(32자 이상)
// 설정값(wrangler.toml vars): APNS_KEY_ID, APNS_TEAM_ID, BUNDLE_ID, ATTEST_MODE
//   ATTEST_MODE = apple(기본, 심사·출시): App Attest 로 확인한 앱에만 표를 주고, 확인 안 된 옛 표로 온 알림은 410 으로 돌려
//                 데몬이 그 짝을 지우게 한다.
//               = trust(옮기는 동안만): 보증서가 오면 확인하고, 안 오면 그냥 준다.
//               = off(개발): 보증서 없이 sandbox 표만 준다.
// 선택 바인딩: PUSH_LIMIT(Workers Rate Limiting) — 표마다 보내는 횟수 제한

import { sendPush } from './apns.js';
import { AttestError, checkChallenge, clientDataHash, issueChallenge, verifyAttestation } from './attest.js';
import { issueTicket, readTicket, validEnv, validToken } from './ticket.js';

const MAX_BODY = 2048;
// 표 청하기는 App Attest 보증서(진짜 아이폰은 base64 로 5KB 안팎)를 싣는다. attest.js 의 보증서 한도(12000자)보다 넉넉히.
const MAX_TICKET_BODY = 16384;

function json(status, data) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

async function readJson(request, max = MAX_BODY) {
  const text = await request.text();
  if (text.length > max) return null;
  try {
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

function clean(value, max) {
  if (typeof value !== 'string') return undefined;
  // 줄바꿈·제어 문자를 빼고 길이를 자른다.
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return text ? Array.from(text).slice(0, max).join('') : undefined;
}

/** 알림 종류마다 보이는 글. 내용은 싣지 않는다. */
export function buildPayload(kind, { member, memberId, requestId }) {
  const who = member ?? '세션';
  const base = { memberId, requestId };
  switch (kind) {
    case 'permission':
      return {
        aps: {
          alert: { title: `${who} 승인 대기`, body: '길게 눌러 허용하거나 거절하세요.' },
          sound: 'default',
          category: 'PERMISSION',
          'thread-id': memberId ?? 'godambi',
        },
        kind,
        ...base,
      };
    case 'ask':
      return { aps: { alert: { title: `${who} 답을 기다려요`, body: '정할 것이 있어요. 열어서 답해 주세요.' }, sound: 'default', 'thread-id': memberId ?? 'godambi' }, kind, ...base };
    case 'test':
      return { aps: { alert: { title: '고담비 알림 시험', body: '이 아이폰으로 알림이 잘 와요.' }, sound: 'default' }, kind };
    case 'done':
      return { aps: { alert: { title: `${who} 끝남`, body: '맡긴 일을 마쳤어요.' }, sound: 'default', 'thread-id': memberId ?? 'godambi' }, kind, ...base };
    case 'failed':
      return { aps: { alert: { title: `${who} 멈춤`, body: '일이 멈췄어요. 열어서 확인하세요.' }, sound: 'default', 'thread-id': memberId ?? 'godambi' }, kind, ...base };
    default:
      return null;
  }
}

function mode(env) {
  return env.ATTEST_MODE === 'trust' || env.ATTEST_MODE === 'off' ? env.ATTEST_MODE : 'apple';
}

async function handleChallenge(env) {
  return json(200, { challenge: await issueChallenge(env.TICKET_SECRET) });
}

/** 보증서를 확인한다. 맞으면 null, 아니면 돌려줄 응답. */
async function attest(body, apnsEnv, env, now) {
  if (!(await checkChallenge(env.TICKET_SECRET, body.challenge, now))) return json(403, { error: 'bad_challenge' });
  try {
    const result = await verifyAttestation({
      attestation: body.attestation,
      keyId: body.keyId,
      clientDataHash: await clientDataHash(body.challenge, body.token, apnsEnv),
      appId: `${env.APNS_TEAM_ID}.${env.BUNDLE_ID}`,
      rootPem: env.ATTEST_ROOT_PEM, // 시험에서만 바꾼다. 없으면 Apple 루트.
      now,
    });
    // 개발용 App Attest(Xcode 로 직접 깐 앱)는 개발 알림 길(sandbox)에만 표를 준다.
    if (result.env === 'development' && apnsEnv !== 'sandbox') return json(403, { error: 'attest_env' });
    return null;
  } catch (error) {
    if (error instanceof AttestError) return json(403, { error: 'attest_failed', reason: error.message });
    throw error;
  }
}

async function handleTicket(request, env, now) {
  const body = await readJson(request, MAX_TICKET_BODY);
  if (!body) return json(400, { error: 'bad_json' });
  const apnsEnv = body.env === 'sandbox' ? 'sandbox' : 'production';
  if (!validToken(body.token) || !validEnv(apnsEnv)) return json(400, { error: 'bad_token' });
  const how = mode(env);
  let attested = false;
  if (body.attestation !== undefined || how === 'apple') {
    if (body.attestation === undefined) return json(403, { error: 'attest_required' });
    const refused = await attest(body, apnsEnv, env, now);
    if (refused) return refused;
    attested = true;
  } else if (how === 'off' && apnsEnv !== 'sandbox') {
    // 개발용: App Attest 없이 표를 준다. 개발 빌드(sandbox)에만 허용한다.
    return json(403, { error: 'attest_required' });
  }
  // trust: 옮기는 동안만 보증서 없이도 준다.
  return json(200, { ticket: await issueTicket(env.TICKET_SECRET, body.token, apnsEnv, now, attested), attested });
}

async function handlePush(request, env, fetchImpl) {
  const body = await readJson(request);
  if (!body) return json(400, { error: 'bad_json' });
  const ticket = await readTicket(env.TICKET_SECRET, body.ticket);
  if (!ticket) return json(401, { error: 'bad_ticket' });
  // App Attest 를 거치지 않은 옛 표(trust 시절)는 기기가 없어진 것으로 답한다. 데몬은 그 짝을 지우고, 앱은 새로 등록한 표를 쓴다.
  if (mode(env) === 'apple' && !ticket.attested) return json(410, { error: 'device_gone', reason: 'not_attested' });

  if (env.PUSH_LIMIT) {
    const { success } = await env.PUSH_LIMIT.limit({ key: ticket.token });
    if (!success) return json(429, { error: 'too_many' });
  }

  const fields = { member: clean(body.member, 40), memberId: clean(body.memberId, 64), requestId: clean(body.requestId, 128) };
  const payload = buildPayload(body.kind, fields);
  if (!payload) return json(400, { error: 'bad_kind' });

  const result = await sendPush({
    fetchImpl,
    creds: { key: env.APNS_KEY, keyId: env.APNS_KEY_ID, teamId: env.APNS_TEAM_ID },
    bundleId: env.BUNDLE_ID,
    token: ticket.token,
    env: ticket.env,
    payload,
    collapseId: fields.requestId,
  });
  if (result.status === 'sent') return json(200, { ok: true });
  if (result.status === 'gone') return json(410, { error: 'device_gone', reason: result.reason });
  return json(502, { error: 'apns_failed', apnsStatus: result.apnsStatus, reason: result.reason });
}

export function makeHandler(fetchImpl = (...args) => fetch(...args), clock = () => Date.now()) {
  return async function handle(request, env) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/') return new Response('godambi push relay\n');
    if (request.method !== 'POST') return json(405, { error: 'method' });
    if (url.pathname === '/v1/challenge') return handleChallenge(env);
    if (url.pathname === '/v1/ticket') return handleTicket(request, env, clock());
    if (url.pathname === '/v1/push') return handlePush(request, env, fetchImpl);
    return json(404, { error: 'not_found' });
  };
}

export default { fetch: makeHandler() };
