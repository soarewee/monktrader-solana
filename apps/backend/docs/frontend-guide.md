# 프론트엔드 연동 가이드 (금융 백엔드)

프론트팀이 백엔드를 붙일 때 순서대로 읽으면 되는 문서다. 엔드포인트별 요청·응답 상세는 [`api.md`](api.md),
실제로 동작하는 레퍼런스 구현은 데모 프론트 [`demo/src/`](../demo/src)에 있다. 데모가 이 문서의 모든 흐름을 실제로
돌려 봤으니(2026-11-22 실거래 E2E 포함) 막히면 데모 코드를 먼저 보자.

| 무엇 | 어디 |
| --- | --- |
| API (Railway, 암스테르담) | `https://api-production-a89525e1.up.railway.app` |
| 데모 프론트 | `https://demo-production-a6587988.up.railway.app` |
| 로컬 API | `npm run dev` → `http://localhost:8787` |
| 레퍼런스 코드 | `demo/src/main.tsx`(Privy 설정), `api.ts`(fetch 래퍼), `App.tsx`(바스켓·견적·페이퍼·라이브·청산), `Onboarding.tsx`(온보딩 단계), `presets.ts`(바스켓 예시) |

---

## 1. 큰 그림

```
[채팅/에이전트] ──바스켓 JSON──▶ [프론트] ──Bearer Privy 토큰──▶ [금융 백엔드] ──▶ Hyperliquid / Jupiter / Polymarket
                                    │                                 │
                                    └── 유저 서명 (딱 2번: 위임, unified 전환) ──┘ 이후 주문은 서버가 Privy 서버 서명
```

- **LLM/프론트는 서명하지 않는다.** 프론트는 바스켓(구조화 데이터)만 보낸다. 견적·검증·서명은 백엔드가 한다.
- 유저가 직접 서명하는 건 온보딩의 **서버 서명자 위임**(Privy `addSigners`)과 **HL unified 전환** 한 번뿐.
  그 뒤 주문·청산은 "바스켓 한 번 승인"으로 서버가 서명한다(출금은 Privy 정책상 서버가 서명 불가).
- 모든 금액은 USD, 모든 응답은 JSON.

## 2. Privy 설정 (로그인 + 임베디드 지갑)

```tsx
import { PrivyProvider } from "@privy-io/react-auth";

<PrivyProvider
  appId={import.meta.env.VITE_PRIVY_APP_ID}
  config={{
    loginMethods: ["email", "google"],
    embeddedWallets: { ethereum: { createOnLogin: "all-users" }, solana: { createOnLogin: "all-users" } },
  }}
>
```

- **EVM + Solana 임베디드 지갑이 둘 다 있어야 한다.** 백엔드는 유저의 임베디드 지갑(외부 지갑 아님)을 Privy에서 찾아
  쓴다. 없으면 `404 no_wallets`.
- 자동 생성은 Privy 기본 모달 로그인에서만 동작. 커스텀 로그인 UI를 만들면 로그인 직후 지갑 생성 함수를 직접 호출해야 한다.
- 외부 지갑(MetaMask, Phantom)으로 로그인해도 임베디드 지갑이 따로 생성된다(대시보드 설정). **거래는 임베디드 지갑으로만**
  하고, 외부 지갑은 임베디드 지갑으로 자금을 보내는 용도다.
- Privy 대시보드 → 허용 도메인에 프론트 주소(로컬 `http://localhost:5173` / `3000`, 배포 도메인)를 추가해야 로그인된다.
- 백엔드 CORS 허용 목록은 서버 환경 변수 `CORS_ORIGINS`(콤마 구분). 새 도메인이면 금융 백엔드에 추가 요청.

## 3. API 호출 규칙

```ts
const { getAccessToken } = usePrivy();
const res = await fetch(`${API_URL}${path}`, {
  method: body === undefined ? "GET" : "POST",
  headers: { authorization: `Bearer ${await getAccessToken()}`, ...(body ? { "content-type": "application/json" } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
```

- `/v1/*`는 전부 Privy 액세스 토큰 필요. 토큰은 매 요청마다 `getAccessToken()`으로 받기(만료 자동 갱신).
- 에러 형식은 항상 `{ "error": { "code", "message", "details?" } }`. **UI 분기는 `code`로** 한다(`message`는 사람용).
- 오래 걸리는 요청: 입금·리밸런스 최대 2~4분, 전체 청산 최대 ~1.5분, 라이브 실행 수십 초. fetch 타임아웃을 짧게 걸지 말고
  버튼은 중복 클릭을 막을 것(서버도 사용자당 동시 실행을 막지만 UX상).

## 4. 바스켓 (에이전트 → 백엔드 계약)

```json
{
  "id": "bullish-elon",
  "notionalUsd": 100,
  "legs": [
    { "id": "long-tsla-perp", "entity": "Tesla", "productId": "xyz:TSLA", "rail": "hyperliquid", "assetClass": "equity", "side": "long", "weight": 0.5, "sources": ["..."] },
    { "id": "long-tslax", "entity": "Tesla (xStocks)", "productId": "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", "rail": "jupiter-swap", "assetClass": "equity", "side": "long", "weight": 0.25 },
    { "id": "no-trump-out", "entity": "Trump out before 2027", "productId": "0x63c7…", "rail": "prediction", "venue": "polymarket", "assetClass": "prediction", "side": "long", "outcome": "no", "weight": 0.25 }
  ]
}
```

| 필드 | 값 |
| --- | --- |
| `rail` | `hyperliquid`(퍼프: 크립토 `BTC`, 주식/원자재 `xyz:NVDA`·`xyz:GOLD`, 비상장·소형주·아시아 `io:ANTH`·`io:TCNT`. 허용 HIP-3 거래소는 `xyz`, `io`, `para`(Paragon 중소형주)) · `jupiter-swap`(솔라나 토큰: **mint 주소**) · `prediction`(예측시장 라우터: `venue` = `polymarket`(conditionId) 또는 `limitless`(slug)) · `jupiter-prediction`(예비 경로, `POLY-…` 마켓 ID) |
| `assetClass` | `crypto` · `equity` · `private`(프리IPO) · `commodity` · `prediction` |
| `side` | `long`/`short`. **숏은 Hyperliquid만.** 예측시장은 `long` + `outcome: "yes"|"no"` |
| `weight` | 합이 정확히 1 |

백엔드가 다시 검증하는 규칙(UI에서 미리 막아 주면 좋음):

- 레그 최소 금액: **Hyperliquid $10**, **예측시장 $5**, Jupiter 스왑은 사실상 없음(데모는 $1로 표시). 레그 금액 = `notionalUsd × weight`.
  - HL은 수량을 거래소 단위로 내림하므로 $10 딱 맞추면 미달할 수 있다. 서버가 한 단위(최대 10%) 올려 보정하지만 **$10.5 이상** 권장.
- 바스켓 총액 ≤ $1,000 (MVP 상한).
- `private` 레그는 개당 10%, 합계 20% 이하 + 경고 표시 필수(응답 `warnings`를 그대로 보여 줄 것).
- Jupiter 토큰은 검증된 토큰만, 태그가 `assetClass`와 맞아야 함. 상품 검색: `GET /v1/tokens/search?q=NVDAx`.
- 예측시장 후보(실시간 호가, 여러 베뉴): `GET /v1/prediction/candidates?q=fed` — 보통 에이전트가 고르고 바스켓에 넣어 준다.
- 우리가 파는 상품 전체 목록(가격 없음): `GET /v1/catalog/products?tickers=NVDA&kind=company`, `GET /v1/catalog/predictions?q=fed&tags=sports` — 둘러보기 화면이 필요하면 이걸 쓴다.

실패하면 `400 basket_invalid` + `details: string[]`(사람이 읽을 수 있는 이유).

## 5. 흐름 A — 페이퍼 (누구나 바로, 돈 없이)

로그인만 하면 된다. 실제 메인넷 시세로 견적을 내고 가상 체결한다.

1. `POST /v1/baskets/quote` (body = 바스켓) → 레그별 `quote`(예상가·수량·수수료) 또는 `error`. 일부 레그 실패해도 200.
2. `POST /v1/baskets/paper` (body = 바스켓) → 가상 체결, 유저별로 저장.
3. `GET /v1/paper/pnl` → 포지션 + 현재가 + `pnlUsd`, `totalPnlUsd`. (`GET /v1/paper/positions`는 PnL 없이 목록만)

표시 규칙: `expectedPrice`는 **수수료 제외** 가격, `feeUsd` 별도(`price × size + fee ≈ notional`). 예측시장 가격은 확률(0.387 = 38.7¢).

## 6. 흐름 B — 라이브 온보딩 (유저당 1회)

`GET /v1/onboarding`의 `stage`를 보고 다음 행동 하나만 보여 주면 된다. 각 행동 후 다시 `GET`해서 갱신.
구현은 `demo/src/Onboarding.tsx`가 그대로 레퍼런스다.

| `stage` | 화면 | 프론트가 할 일 |
| --- | --- | --- |
| `needs_signer` | "서버 서명자 위임" 버튼 | 아래 코드 A |
| `needs_funding` | 입금 주소 + 필요 금액 | `next.address`(유저 Solana 임베디드 지갑)에 USDC `next.minUsd` + SOL `next.minSol`(0.01) 보내라고 안내. 복사 버튼 + "보냈어요 → 새로고침" |
| `needs_deposit` | "$10 Hyperliquid 입금" 버튼 | `POST /v1/onboarding/deposit` `{}` (서버 서명, ~15초) |
| `deposit_pending` | "입금 처리 중" | 30초~1분 후 새로고침 |
| `needs_signature` | "unified 계정 켜기" 버튼 | 아래 코드 B (유저 서명 1회) |
| `ready` | 완료 | 라이브 거래 가능 |
| `unsupported_account` | `next.message` 표시 | 지원 문의 |

**코드 A — 서버 서명자 위임** (EVM·Solana 두 지갑 모두, 이미 된 지갑은 건너뜀):

```ts
const { addSigners } = useSigners();
const { stage, next, signers, hyperliquid, solana } = onboarding;   // GET /v1/onboarding 응답
if (!signers.evm)    await addSigners({ address: hyperliquid.address, signers: [{ signerId: next.signerId, policyIds: [next.policyIds.evm] }] });
if (!signers.solana) await addSigners({ address: solana.address,      signers: [{ signerId: next.signerId, policyIds: [next.policyIds.solana] }] });
```

정책상 서버 키는 HL 주문(Agent 서명)과 허용된 솔라나 프로그램(CCTP, Jupiter, 예측시장)만 서명할 수 있고 **출금·송금은 못 한다.**
유저에게 "주문만 대신 넣고 출금은 못 함"이라고 안내하면 된다.

**코드 B — Hyperliquid unified 전환** (임베디드 EVM 지갑으로 서명):

```ts
import { ExchangeClient, HttpTransport } from "@nktkas/hyperliquid";
import { createWalletClient, custom } from "viem";
import { arbitrum } from "viem/chains";

const w = wallets.find((x) => x.address.toLowerCase() === hyperliquid.address.toLowerCase()); // useWallets()
const wallet = createWalletClient({ account: w.address, chain: arbitrum, transport: custom(await w.getEthereumProvider()) });
const exchange = new ExchangeClient({ transport: new HttpTransport({ isTestnet: next.network === "testnet" }), wallet });
await exchange.userSetAbstraction(next.params);
```

`POST /v1/onboarding/deposit` 응답 `outcome.status`: `done`(입금 완료, `credited`) · `timeout`/`in_flight`(전송 중 — **다시 누르지 말고** 새로고침) ·
`failed`(아무것도 안 움직임, 재시도 가능). 서버 측 스위치(`ALLOW_ONBOARDING_DEPOSITS` 또는 라이브 모드)가 꺼져 있으면 `409 live_disabled`.

## 6-1. 예측시장 베뉴 온보딩 (Polymarket 직접 · Limitless, 유저당 1회)

예측시장은 백엔드 라우터(rail `prediction`)가 Polymarket과 Limitless로 체결한다. 페이퍼는 온보딩 없이 된다.
실거래 전에 베뉴별로 한 번씩 유저 서명이 필요하다. 서버는 출금할 수 있는 서명을 절대 하지 않으므로, 아래 서명은 반드시 앱에서 유저가 한다.

**Polymarket (권장: HL 서명과 한 번에)** — `GET /v1/onboarding` 응답의 `polymarket` 필드에 남은 서명이 한꺼번에 온다
(`stage: "sign"`, `signatures: [{kind:"session"|"approvals", nonce, typedData}]`, `deadline`). HL unified 서명(코드 B)을 할 때
같이 각 `typedData`를 `eth_signTypedData_v4`로 서명하고 `POST /v1/onboarding/polymarket {deadline, signatures:[{kind, signature}]}`
한 번으로 보낸다. 서버가 순서대로(세션 → 승인) 제출한다. `polymarket.stage: "ready"`면 끝.

개별 단계 API(디버깅·재시도용) — `GET /v1/polymarket/onboarding`
- `stage: "sign_session"` / `"sign_approvals"`: 응답의 `typedData`를 Privy EVM 지갑으로 `eth_signTypedData_v4` 서명 →
  `POST /v1/polymarket/onboarding {step, signature, nonce, deadline}` (nonce·deadline은 받은 값 그대로).
  - 첫 번째: 우리 세션 키(거래 전용, 출금 불가, 180일) 승인. 두 번째: Polymarket 거래소에 대한 거래 승인.
- `stage: "ready"`: 끝. 이후 주문은 서버가 세션 키로 넣는다. 자금은 Polygon의 Polymarket 입금 지갑(`depositWallet`, pUSD)에 있어야 한다.

**Limitless** — `GET /v1/limitless/onboarding[?market=<slug>]`
- `stage: "sign_message"`: `message`를 Privy EVM 지갑으로 `personal_sign` → `POST /v1/limitless/onboarding {message, signature}`.
- `stage: "ready"`: `approvals`(Base 트랜잭션 목록)를 유저 지갑에서 보낸다(가스 ETH 필요). 시장마다 거래소가 다를 수 있어서 `market`을 넘긴다.

Opinion은 비교용으로만 연결돼 있고 체결하지 않는다(화면에 노출할 필요 없음).

## 7. 흐름 C — 라이브 거래 (승인 한 번)

```
POST /v1/baskets/approve (바스켓)  →  견적 + approvalId (60초 유효)  →  유저가 숫자 확인 후 "확인"
POST /v1/baskets/execute { approvalId }  →  레그별 결과
```

- `approve` 응답의 레그별 가격·수수료를 그대로 보여 주고 "확인"을 받는다. 60초 안에 `execute` 안 하면 `404 approval_not_found` → 다시 approve.
- 실행 시 레그마다 재견적, 가격이 1% 넘게 불리하게 움직이면 **전체 미제출**(부분 체결된 바스켓이 생기지 않음).
- 레그 결과 `status`: `filled` · `partial` · `pending`(예측시장: 키퍼가 곧 체결) · `rejected`(거래소 거부, 안전) · `unknown`.
  - **`unknown` = 보냈는데 결과 확인 못 함.** "재시도" 버튼을 띄우지 말고 포지션을 새로고침해서 확인시킬 것.
- 자금이 레일 사이에 부족하면: `POST /v1/funding/plan`(조회만) → 필요 시 `POST /v1/funding/rebalance`. HL→Solana 방향은
  `outcome.status: "needs_user_signature"`로 오고, `exchange.sendToEvmWithData(outcome.action.params)`를 유저가 서명한다.
- Polymarket 레그 자금: `POST /v1/funding/polymarket {amountUsd}` — 유저 Solana USDC를 Polymarket 입금 지갑(pUSD)으로 보낸다(서버 서명, 1~2분). 도착분이 약 $2.6 미만이면 `409 funding_refused`(아무것도 안 보냄). 보낸 뒤 생긴 문제는 `200 status: "pending"` + `signature`로 온다 — 이때는 **다시 보내기 버튼을 주지 말고** signature를 보여 준다.

## 8. 라이브 포지션 · 전체 청산

- `GET /v1/live/positions` → `{ positions: [{ rail, productId, side, size, entryPrice, markPrice, unrealizedPnlUsd }] }` (읽기 전용, 실제 지갑 기준).
- `POST /v1/positions/close` `{}` → 모든 레일의 **모든 포지션을 시장가로 청산**한다(라이브 모드에서만).
  - HL: 모든 퍼프 포지션 reduce-only 청산. Jupiter: 지갑의 검증된 비-USDC 토큰을 USDC로 매도.
    예측시장: 매도 주문 제출(키퍼가 비동기 체결) → 대금은 JupUSD로 들어오므로 서버가 최대 60초 기다렸다가 USDC로 환전.
  - **지갑에 원래 있던 토큰도 팔린다.** 버튼 문구를 "전체 청산(지갑의 모든 토큰을 USDC로)" 수준으로 명확히, 확인 모달 필수.
  - 응답 `results[]`: `{ rail, productId, status: "closed"|"partial"|"submitted"|"rejected"|"unknown", ref?, reason? }`.
    `submitted`(예측시장) / 마지막 줄 `unknown` "proceeds will be converted on the next close"면 1분 후 한 번 더 누르면 된다.
  - 한 레일을 못 읽으면 요청 전체가 실패하지 않고 `status: "unknown"`, `productId: "*"`(HL 덱이면 `"xyz:*"`) 줄로 온다 → 포지션 새로고침 후 다시 누르기.
  - 요청이 최대 ~1.5분 걸린다. 사용자당 하나만 동시 실행(두 번째는 `409 close_in_progress`).

## 9. 에러 코드 → UI

| code | HTTP | 보여 줄 것 |
| --- | --- | --- |
| `unauthorized` | 401 | 다시 로그인 |
| `basket_invalid` | 400 | `details` 목록 |
| `no_wallets` | 404 | 임베디드 지갑 생성 필요(로그인 다시 / 지갑 생성 호출) |
| `onboarding_required` | 409 | 온보딩 화면으로 (`details.stage`) |
| `signer_not_set_up` | 409 | 위임 단계로 |
| `basket_partial` | 409 | 견적 실패 레그(`details`) — 보통 최소 금액 미달, 금액/비중 조정 |
| `approval_not_found` | 404 | 승인 만료 → 다시 승인 |
| `live_disabled` | 409 | "현재 서버는 페이퍼 모드" — 페이퍼만 노출 |
| `wrong_stage` / `wrong_network` | 409 | 온보딩 새로고침 |
| `rebalance_in_progress` | 409 | 진행 중인 전송 있음, 잠시 후 |
| `close_in_progress` | 409 | 전체 청산이 이미 진행 중 — 끝날 때까지 대기 |
| `upstream_unavailable` | 503 | 외부(Privy/HL/RPC) 일시 장애, 재시도 |
| `funding_refused` | 409 | Polymarket 입금을 보내지 않았음(금액이 너무 작거나 지갑 미설정) — `message` 표시, 다시 시도 가능 |
| `rate_limited` | 429 | 예측시장 후보 검색을 너무 자주 함(IP당 분당 30회) — `Retry-After`초 뒤에 |

## 10. 서버 모드 (중요)

배포 서버는 **기본 페이퍼 모드**다. 라이브 거래·청산은 금융 백엔드가 서버 환경 변수로 켤 때만 동작한다(그 외엔 `409 live_disabled`).
그래서 팀원 테스트는:

- **페이퍼**: 누구나 자기 Google/이메일로 로그인해서 바로 가능(자기 임베디드 지갑이 자동 생성됨).
- **라이브**: 자기 임베디드 Solana 지갑에 USDC($10.35 이상 + 거래 금액)와 SOL 0.01을 넣고 온보딩 완료 + 서버 라이브 모드 필요.
  라이브 테스트하려면 금융 백엔드에 미리 말해 주세요(켜고 끄는 건 서버 설정).
- 공용 테스트 계정("current user")은 온보딩·잔고가 세팅돼 있으니 **잔고를 건드리지 말 것**(데모용).

## 11. 하지 말 것

- 프론트에서 주문 tx를 만들거나 서명하지 말 것(위의 두 서명 제외). 가격·수량은 서버 견적만 믿는다.
- mint 주소·마켓 ID 하드코딩 금지 → 상품 카탈로그/검색 API에서 받는다(데모 `presets.ts`는 예시일 뿐).
- `unknown` 결과를 자동 재시도하지 말 것(중복 주문 위험).
- 한국·미국 IP에서는 예측시장 주문이 막힌다(서버는 암스테르담이라 OK, 프론트에서 직접 Jupiter·Polymarket을 호출하지 말 것).
