// 둘러보기(데모): 데몬 없이 화면 안에서 가짜 데몬(mock/demo-core.mjs)을 돌린다.
//
// 주소가 `?ws=demo:` 또는 `?ws=demo:<장면>` 이면 net.ts 가 진짜 WebSocket 대신 이것을 쓴다.
// 아이폰 앱의 「둘러보기」, 심사(맥 데몬이 없는 사람)가 쓴다. 장면 이름은 mock-daemon.mjs 머리 주석에 있다.
// 가짜 데몬은 처음 붙을 때만 따로 받아 온다(평소 화면 크기를 늘리지 않게).

export const isDemoUrl = (url: string): boolean => url.startsWith('demo:');

// net.ts 가 쓰는 만큼만 흉내 낸 WebSocket.
export class DemoSocket {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private session: { message(text: string): void; close(): void } | null = null;

  constructor(url: string) {
    const scenario = url.slice('demo:'.length).replace(/^\/+/, '') || 'cycle';
    void import('../mock/demo-core.mjs').then(
      ({ attach, configure }) => {
        if (this.readyState === 3) return;
        configure({ env: { MOCK_QUIET: '1' } });
        this.readyState = 1;
        this.onopen?.();
        // 가짜 데몬이 보내는 글은 진짜처럼 한 박자 뒤에 받는다(받는 쪽이 아직 그리는 중일 수 있다).
        this.session = attach(
          {
            get readyState() {
              return 1;
            },
            send: (text: string) => {
              window.setTimeout(() => {
                if (this.readyState === 1) this.onmessage?.({ data: text });
              }, 0);
            },
          },
          scenario,
        );
      },
      () => {
        this.readyState = 3;
        this.onerror?.();
        this.onclose?.();
      },
    );
  }

  send(text: string): void {
    if (this.readyState !== 1) return;
    window.setTimeout(() => this.session?.message(text), 0);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.session?.close();
    this.session = null;
    this.onclose?.();
  }
}
