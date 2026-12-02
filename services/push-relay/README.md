# 고담비 푸시 중계기

아이폰 앱에 알림을 보내는 Cloudflare Worker. 모든 사용자의 데몬이 이 하나를 같이 쓴다.
사용자 목록도 저장하는 것도 없다. 누구에게 보낼지는 각자의 맥(데몬)이 안다.

```
[아이폰 앱] ─기기 토큰·표(짝지을 때)─▶ [자기 맥 데몬] ─표+알림 종류─▶ [중계기] ─▶ [Apple 푸시] ─▶ 아이폰
```

- `POST /v1/challenge` → `{challenge}`: App Attest 에 묶을 도전값(5분, 저장하지 않고 서명으로 확인).
- `POST /v1/ticket` `{token, env, challenge, keyId, attestation}` → `{ticket, attested}`: 앱이 「보내도 되는 표」를 받는다.
  보증서(App Attest)를 Apple App Attestation Root CA 까지 확인한다(`src/attest.js`). `ATTEST_MODE`:
  - `apple`(기본, 출시): 보증서가 있어야 표를 준다. 확인 안 된 옛 표로 온 알림은 410 → 데몬이 그 짝을 지운다.
  - `trust`(옮기는 동안만): 보증서가 오면 확인하고, 없으면 그냥 준다.
  - `off`(개발): 보증서 없이 sandbox 표만.
- `POST /v1/push` `{ticket, kind: permission|ask|done|failed|test, member?, memberId?, requestId?}` → 200 / 401 나쁜 표 / 410 기기 없어짐(데몬은 짝을 지운다) / 429 횟수 초과 / 502 Apple 실패.
- 알림에는 종류와 세션 이름만 싣는다. 명령 원문·대화는 받지 않는다.

```bash
npm test                          # 의존성 없음 (node --test). App Attest 는 가짜 사슬 test/attest-fixture.json 으로 본다
node test/make-attest-fixture.mjs # 가짜 사슬을 다시 만들 때(openssl 필요)
npx wrangler secret put APNS_KEY  # 올리기 전 비밀값 (.p8 내용, TICKET_SECRET)
npm run deploy                    # 청우가 시킬 때만
```
