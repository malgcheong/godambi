// 서버 목록: 고담비 데몬이 여러 컴퓨터에서 돌 때 한 화면에서 골라 옮겨 간다.
//
// 서버를 바꾸면 그 서버가 내주는 페이지로 같은 탭에서 옮겨 간다(서버마다 자기 판의 화면을 쓰므로 판이 달라도 맞는다).
// 목록은 이 기기의 브라우저에 남는다. 다만 저장 칸은 주소(출처)마다 따로라서, 옮겨 갈 때 목록을 주소의 # 뒤에 실어 보내고
// 받은 쪽이 자기 목록에 합친다. 127.0.0.1 같은 이 컴퓨터 주소는 다른 기기에서 뜻이 없어 실어 보내지 않는다.

export interface Server {
  // 출처(`https://macmini.tail1234.ts.net:9444`). 뒤에 / 없이.
  url: string;
  name: string;
}

const KEY = 'nh-simple.servers';
const HASH = 'servers=';

// 주소를 출처 꼴로: 「macmini.tail1234.ts.net:9444」 → 「https://macmini.tail1234.ts.net:9444」. 못 읽으면 null.
export function normalizeUrl(text: string): string | null {
  let value = text.trim();
  if (!value) return null;
  if (!/^[a-z]+:\/\//i.test(value)) value = `https://${value}`;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function isLoopback(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
  } catch {
    return false;
  }
}

// 주소로 짓는 기본 이름: Tailscale 이름의 첫 마디(「macmini」). 이 컴퓨터 주소면 「이 컴퓨터」.
export function defaultName(url: string): string {
  if (isLoopback(url)) return '이 컴퓨터';
  try {
    return new URL(url).hostname.split('.')[0] || url;
  } catch {
    return url;
  }
}

function read(): Server[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((item) => {
      const url = typeof item?.url === 'string' ? normalizeUrl(item.url) : null;
      if (!url) return [];
      const name = typeof item?.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 40) : defaultName(url);
      return [{ url, name }];
    });
  } catch {
    return [];
  }
}

function write(list: Server[]): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // 저장이 막혀 있으면 이번 창에서만 쓴다.
  }
  listeners.forEach((fn) => fn());
}

const listeners = new Set<() => void>();

export function subscribeServers(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// 앞의 것을 남기고 같은 주소는 하나만.
function merge(base: Server[], more: Server[]): Server[] {
  const out = [...base];
  for (const server of more) if (!out.some((s) => s.url === server.url)) out.push(server);
  return out;
}

let cache: Server[] | null = null;

// 지금 목록. 이 페이지를 내준 서버는 늘 들어 있다.
export function servers(): Server[] {
  if (!cache) cache = merge(read(), [{ url: location.origin, name: defaultName(location.origin) }]);
  return cache;
}

function save(list: Server[]): void {
  cache = list;
  write(list);
}

export function addServer(url: string, name?: string): Server | null {
  const origin = normalizeUrl(url);
  if (!origin) return null;
  const server = { url: origin, name: name?.trim() || defaultName(origin) };
  save(merge(servers(), [server]));
  return server;
}

export function removeServer(url: string): void {
  save(servers().filter((s) => s.url !== url));
}

export function renameServer(url: string, name: string): void {
  const clean = name.trim().slice(0, 40);
  save(servers().map((s) => (s.url === url ? { ...s, name: clean || defaultName(url) } : s)));
}

// 다른 기기에서 뜻이 있는 것만 싣는다.
function exportable(list: Server[]): Server[] {
  return list.filter((s) => !isLoopback(s.url));
}

function encode(list: Server[]): string {
  const bytes = new TextEncoder().encode(JSON.stringify(list.map(({ url, name }) => ({ url, name }))));
  let text = '';
  bytes.forEach((b) => (text += String.fromCharCode(b)));
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode(text: string): Server[] {
  try {
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    const json = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    const raw = JSON.parse(json) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((item) => {
      const url = typeof item?.url === 'string' ? normalizeUrl(item.url) : null;
      return url ? [{ url, name: typeof item?.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 40) : defaultName(url) }] : [];
    });
  } catch {
    return [];
  }
}

// 다른 서버에서 옮겨 오며 실어 온 목록을 합치고 주소에서 지운다. 페이지가 뜰 때 한 번 부른다.
export function takeServersFromHash(): void {
  const hash = location.hash.replace(/^#/, '');
  if (!hash.startsWith(HASH)) return;
  const brought = decode(hash.slice(HASH.length));
  if (brought.length > 0) save(merge(servers(), brought));
  history.replaceState(null, '', location.pathname + location.search);
}

// 그 서버의 페이지로 같은 탭에서 옮겨 간다. 이 페이지의 시험용 주소 뒷부분(?ws= 등)은 가져가지 않는다.
export function switchTo(url: string): void {
  if (url === location.origin) return;
  location.assign(`${url}/#${HASH}${encode(exportable(servers()))}`);
}

// 데몬이 원격 접속을 켤 때 고르는 HTTPS 포트(crates/nh-daemon/src/remote.rs 의 PORTS 와 같은 순서).
export const REMOTE_PORTS = [443, 8443, 9444, 9445, 9446, 10443];
// 찾을 때만 더 두드리는 포트: 버튼이 생기기 전에 손으로 열 때 흔히 쓰던 것.
const OLDER_PORTS = [8600];

// 그 주소가 고담비인가: 고담비가 내주는 아이콘 그림이 실리는지로 안다(그림은 다른 출처에서도 읽힌다).
// 같은 포트에 다른 서비스가 있으면 그림이 없어 걸러진다.
export function looksLikeGodambi(url: string, waitMs = 5000): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image();
    let timer = 0;
    const done = (ok: boolean): void => {
      window.clearTimeout(timer);
      image.onload = image.onerror = null;
      image.src = '';
      resolve(ok);
    };
    timer = window.setTimeout(() => done(false), waitMs);
    image.onload = () => done(image.naturalWidth === 192);
    image.onerror = () => done(false);
    image.src = `${url}/icon-192.png`;
  });
}

// Tailscale 기기 이름으로 고담비가 열린 주소를 찾는다. 후보 포트를 한꺼번에 두드려, 답한 것 가운데 앞 순서의 것을 준다. 없으면 null.
export async function findGodambi(host: string, alsoPort?: number): Promise<string | null> {
  const ports = [...new Set([...REMOTE_PORTS, ...OLDER_PORTS, ...(alsoPort ? [alsoPort] : [])])];
  const urls = ports.map((port) => (port === 443 ? `https://${host}` : `https://${host}:${port}`));
  const found = await Promise.all(urls.map((url) => looksLikeGodambi(url)));
  return urls.find((_, i) => found[i]) ?? null;
}

// 보여 줄 때의 포트 글자: 「:9444」. 포트를 안 적는 주소(443)는 「:443」.
export function portLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return `:${parsed.port || (parsed.protocol === 'http:' ? '80' : '443')}`;
  } catch {
    return '';
  }
}
