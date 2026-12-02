// 시험용 가짜 App Attest 보증서를 만든다(Apple 것과 같은 모양: 루트 P-384 → 중간 P-384 → 잎 P-256 + nonce 확장).
// openssl 이 있어야 한다. 한 번 만들어 attest-fixture.json 으로 두고, 시험(relay.test.mjs)은 그 파일만 읽는다.
//   node services/push-relay/test/make-attest-fixture.mjs
import { execFileSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SECRET = 'x'.repeat(40);
const TOKEN = 'ab'.repeat(32);
const APP_ID = '65X52X2Z5S.io.github.malgcheong.godambi';
const NOW = Date.UTC(2026, 11, 2, 3, 0, 0);

const dir = mkdtempSync(join(tmpdir(), 'attest-fixture-'));
const at = (name) => join(dir, name);
const ssl = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
const sha = (...parts) => createHash('sha256').update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest();
const b64url = (buf) => Buffer.from(buf).toString('base64url');

// 작은 CBOR 쓰기(맵·배열·바이트·글자만).
function cbor(value) {
  const head = (major, n) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
    const b = Buffer.alloc(5);
    b[0] = (major << 5) | 26;
    b.writeUInt32BE(n, 1);
    return b;
  };
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(cbor)]);
  const entries = Object.entries(value);
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, v]) => [cbor(k), cbor(v)])]);
}

ssl('ecparam', '-name', 'secp384r1', '-genkey', '-noout', '-out', at('root.key'));
ssl('req', '-x509', '-new', '-key', at('root.key'), '-sha384', '-days', '36500', '-subj', '/CN=Test Attest Root', '-out', at('root.pem'));
ssl('ecparam', '-name', 'secp384r1', '-genkey', '-noout', '-out', at('mid.key'));
ssl('req', '-new', '-key', at('mid.key'), '-subj', '/CN=Test Attest CA 1', '-out', at('mid.csr'));
writeFileSync(at('mid.ext'), 'basicConstraints=critical,CA:true\nkeyUsage=critical,keyCertSign,cRLSign\n');
ssl('x509', '-req', '-in', at('mid.csr'), '-CA', at('root.pem'), '-CAkey', at('root.key'), '-CAcreateserial', '-sha384', '-days', '36500', '-extfile', at('mid.ext'), '-out', at('mid.pem'));
const mid = ssl('x509', '-in', at('mid.pem'), '-outform', 'DER');

/** 잎 하나와 그에 맞는 보증서. aaguid·토큰·env 를 바꿔 여러 벌 만든다. */
function variant(name, aaguid, apnsEnv) {
  ssl('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', at(`${name}.key`));
  const spki = ssl('ec', '-in', at(`${name}.key`), '-pubout', '-outform', 'DER');
  const point = spki.subarray(spki.length - 65);
  const keyId = sha(point);
  const authData = Buffer.concat([
    sha(APP_ID),
    Buffer.from([0x40]),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from(aaguid, 'latin1'),
    Buffer.from([0, 32]),
    keyId,
    Buffer.from([0xa0]), // 공개 열쇠(COSE) 자리. 확인에 쓰지 않는다.
  ]);
  const nonceBytes = Buffer.alloc(16, name.length);
  const body = `${b64url(nonceBytes)}.${Math.floor(NOW / 1000)}`;
  const challenge = `${body}.${b64url(createHmac('sha256', `challenge:${SECRET}`).update(body).digest())}`;
  const cdh = sha(`${challenge}|${TOKEN}|${apnsEnv}`);
  const nonce = sha(authData, cdh);
  const ext = `30:24:a1:22:04:20:${[...nonce].map((b) => b.toString(16).padStart(2, '0')).join(':')}`;
  writeFileSync(at(`${name}.ext`), `1.2.840.113635.100.8.2=DER:${ext}\n`);
  ssl('req', '-new', '-key', at(`${name}.key`), '-subj', `/CN=${keyId.toString('hex')}`, '-out', at(`${name}.csr`));
  ssl('x509', '-req', '-in', at(`${name}.csr`), '-CA', at('mid.pem'), '-CAkey', at('mid.key'), '-CAcreateserial', '-sha256', '-days', '36500', '-extfile', at(`${name}.ext`), '-out', at(`${name}.pem`));
  const leaf = ssl('x509', '-in', at(`${name}.pem`), '-outform', 'DER');
  const attestation = cbor({ fmt: 'apple-appattest', attStmt: { x5c: [leaf, mid], receipt: Buffer.from('receipt') }, authData });
  return { env: apnsEnv, challenge, keyId: keyId.toString('base64'), attestation: attestation.toString('base64') };
}

const fixture = {
  note: '시험용 가짜 사슬. make-attest-fixture.mjs 가 만든다. 진짜 Apple 보증서가 아니다.',
  secret: SECRET,
  token: TOKEN,
  now: NOW,
  rootPem: readFileSync(at('root.pem'), 'utf8'),
  production: variant('prod', 'appattest\0\0\0\0\0\0\0', 'production'),
  development: variant('develop', 'appattestdevelop', 'production'),
};
writeFileSync(new URL('./attest-fixture.json', import.meta.url), `${JSON.stringify(fixture, null, 2)}\n`);
rmSync(dir, { recursive: true, force: true });
console.log('attest-fixture.json 을 만들었어요');
