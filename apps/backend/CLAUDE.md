# CLAUDE.md — Monktrader 금융 백엔드 (`apps/backend`)

이 파일은 Claude Code가 `apps/backend`에서 작업할 때 읽는 컨텍스트다. 저장소 전체 규칙(커밋 형식, 브랜치)은
루트 [`AGENTS.md`](../../AGENTS.md)와 [`CONTRIBUTING.md`](../../CONTRIBUTING.md)를 따른다. 제품 결정은 Agentic-AdFi 저장소에서 한다.
결정된 사항과 근거만 적는다. 바뀌면 이 파일부터 고친다.

이 저장소는 **부산 블록체인 해커톤용 Solana 빌드**다(결정 2026-12-02). Hyperliquid, Polymarket 직접, Limitless,
Opinion, CCTP 자금 이동, EVM 서명은 모두 뺐다. 무엇을 뺐는지는
[`docs/research/solana-venues/removal-inventory.md`](../../docs/research/solana-venues/removal-inventory.md).

## 제품 한 줄

유저가 자연어 한 줄("일론 머스크에 불리시", "AI 버블 꺼진다")을 입력하면, LLM이 테마를 리서치해
주식·크립토·원자재·예측시장·스테이블코인 예치를 섞은 **롱숏 바스켓**을 만들고 실제로 실행하는 금융 에이전트.
수익은 유저 구독이 아니라 실행 베뉴가 낸다(스폰서 베뉴, builder fee, 통합자 수수료).

- 타깃: 크립토 네이티브 글로벌 트레이더. 한국·미국 유저는 타깃이 아니다.
- 이 빌드는 Solana 베뉴만 쓴다. 브로커 API(Alpaca 등)는 범위 밖.

## 팀과 이 저장소의 범위

| 역할 | 담당 |
| --- | --- |
| 프론트엔드 | 채팅 UI, 바스켓 카드, 승인·견적 화면, 공유·포크 |
| 에이전트 엔지니어 | 인텐트 파서, 리서치 하네스, 엔티티 그래프, 평가 세트 |
| **금융 백엔드 (`apps/backend`)** | 카테고리 라우터, 베뉴 연결, 지갑·서명, 모니터링, 페이퍼 엔진 |
| 베뉴/광고 | 상품 카탈로그, 유동성 필터, 광고 슬롯·옥션 메커니즘, builder code |
| 그로스 | 데모 테이크, 콘텐츠, 대회, 테마 검수 |

## 아키텍처 원칙 (지키지 않으면 PR 반려)

1. **LLM은 서명 권한이 없다.** LLM은 바스켓(구조화 데이터)만 만든다. 트랜잭션 생성·검증·서명은
   결정적(deterministic) 실행 엔진이 한다. 프롬프트 주입·환각으로 이상한 주문이 나와도 엔진 검증, 서명 전 가드,
   Privy 정책에서 막혀야 한다.
2. **카테고리마다 레일 하나, 베뉴마다 어댑터 하나.** 레일은 `perp`·`spot`·`earn`·`prediction` 네 개이고 각각
   `CategoryRouter`(`src/rails/router/router.ts`)다. 라우터는 `RailAdapter`(`quote → buildTx → (paper | sign+send) →
   status → positions`)를 구현하고, 그 뒤에 베뉴(`Venue`, `src/rails/router/venue.ts`)가 붙는다.
3. **페이퍼 모드와 실거래는 같은 코드 경로.** 실제 메인넷 시세로 견적·트랜잭션 생성까지 동일하게
   돌고, 마지막 "서명·전송"만 가상 체결로 바뀐다. 이 엔진이 곧 유저용 연습 모드다.
4. **종목 ID·mint 주소를 하드코딩하지 않는다.** 항상 조회하거나 상품 카탈로그에서 가져온다.
5. **외부 베타 API는 어댑터로 감싼다.** Jupiter Prediction API는 베타라 응답이 바뀔 수 있다.

## 다른 팀과의 계약 (`src/domain/types.ts`)

- 바스켓 레그: 엔티티, `productId`, `rail`(카테고리), 롱/숏, 비중, 근거 출처. `venue`는 선택(넣으면 그 베뉴로 고정,
  비우면 라우터가 고름). `decisionTag`는 스키마에 남아 있지만 지금 어떤 베뉴도 주문에 싣지 않는다.
- 상품 키(`productId`): perp = 정규화된 기초자산(`SOL`, `NVDA`, `GOLD`; 별칭은 `src/rails/perp/symbols.ts`),
  spot = 토큰 mint, earn = 예치할 스테이블코인 mint, prediction = Jupiter 마켓 ID.
- 숏은 `perp`만. 예측시장의 "숏"은 No 매수. earn 레그는 `assetClass: "cash"`이고 `cash`는 earn에서만.
- 견적(금융 백엔드 소유): 예상 체결가(수수료 제외), 수수료, 슬리피지, `sponsored`, `venue`(고른 베뉴),
  `alternatives`(비교한 다른 베뉴의 점수나 실패 이유).

## 실행 레일 (카테고리 라우터)

| 레일 | 베뉴 | 상품 키 | 롱/숏 |
| --- | --- | --- | --- |
| `perp` | Phoenix (`src/rails/perp/phoenix.ts`), Pacifica (`src/rails/perp/pacifica.ts`) | 기초자산 (`SOL`, `NVDA`, `GOLD`) | 둘 다 |
| `spot` | Jupiter (`src/rails/spot/jupiter.ts`), Raydium (`src/rails/spot/raydium.ts`) | 토큰 mint | 롱만 |
| `earn` | Jupiter Lend (`src/rails/earn/jupiterLend.ts`), Kamino (`src/rails/earn/kamino.ts`) | 스테이블코인 mint | 예치(롱)만 |
| `prediction` | Jupiter Prediction (`src/rails/prediction/jupiter.ts`, 베뉴 ID `jupiter`) | Jupiter 마켓 ID | Yes/No 매수 |

### 라우터가 베뉴를 고르는 법 (결정 2026-12-02)

- 견적: 상품을 다루는 실행 가능한 베뉴 전부에 견적을 받고, 점수(`score`)가 가장 낮은 베뉴를 고른다(최선 체결).
  점수: perp/spot = 수수료와 일회성 비용을 포함한 단위당 USD(숏 perp은 순수령액의 음수), earn = −순 APY(bp),
  prediction = 계약당 총비용.
- 스폰서: `SPONSORED_VENUES`에 있는 베뉴는 최선 점수 대비 `MAX_SPONSOR_PREMIUM_BPS` 안에 있을 때만 이긴다.
  기본값 0 = 같거나 더 좋을 때만(AGENTS.md "최선 체결이 스폰서보다 먼저"). 같은 입력이면 항상 같은 베뉴(동점은 먼저 온 견적).
- 고른 베뉴는 견적에 고정된다(`quote.venue`, 나머지는 `quote.alternatives`). 승인 후 실행은 **그 베뉴에서만** 다시 견적을
  받는다(`Executor.executeApproved`가 레그에 `venue`를 박아 재견적). 승인 뒤 라우터가 베뉴를 바꾸지 않는다.
- perp 점수에는 일회성 담보 비용이 들어간다: 그 베뉴에 쉬고 있는 증거금이 레그 금액보다 적으면 나중에 출금할 때 드는
  수수료(Phoenix $0 실측 2026-12-03, Pacifica $1)를 단위당 비용으로 더한다. 이미 증거금이 있는 베뉴가 소액 주문에서 이긴다.

### Perp: Phoenix · Pacifica

- Phoenix(Eternal 프로그램): 지갑 USDC → Ember로 Phoenix USDC 입금 + 주문을 **한 트랜잭션**에 넣는다(주문이 실패하면
  입금도 안 됨). 첫 주문 전 트레이더 등록 tx가 따로 나가고, Phoenix가 onboarder로 공동 서명해 보낸다. 증거금 1x + 2% 버퍼,
  IOC 시장가(평균가 ±50bp 지정가).
- Pacifica: 오더북·매칭이 오프체인이다. 주문은 정규화 JSON 메시지(키 정렬)를 지갑이 서명해서 보낸다. 증거금은 Pacifica
  프로그램으로의 USDC 입금(최소 $10)이고 이건 Solana tx.
- **출금은 서버가 서명하지 않는다.** Phoenix 출금은 최상위 SPL `Approve`가 필요한데 Privy DENY 규칙이 거부한다.
  Pacifica 출금 메시지는 메시지 가드와 Privy 정책이 일부러 거부한다. 그래서 청산해도 증거금은 베뉴에 남고,
  `GET /v1/live/positions`에 `productId: "collateral"` 행으로 보이며, 다음 주문이 그 증거금을 먼저 쓴다.
  Phoenix 증거금은 유저가 지갑 화면의 Withdraw 버튼으로 뺀다: 서버가 서명 안 된 출금 tx를 만들고
  (`POST /v1/withdrawals/phoenix`), 유저가 브라우저에서 Privy로 직접 서명하고, 서버는 보내기만 한다(`/submit`,
  Phoenix 프로그램을 부르고 유저 지갑이 수수료를 내는 tx만 받음). 서버 키의 권한은 넓히지 않았다.
  2026-12-03 실측: 출금 수수료 없음($9.534486, $11.097946 그대로 도착).
  Pacifica 출금도 유저가 서명한다: 서버가 `withdraw` 메시지를 만들고(`POST /v1/withdrawals/pacifica`), 유저가 Privy
  `useSignMessage`로 서명하고, 서버가 Pacifica에 전달한다. 수수료 $1, 배치로 몇 분 뒤 도착(실측 2회). Pacifica가
  출금 가능액을 반올림해서 보여주므로(11.04586 표시, 실제 11.0458598) 1 micro-USDC 적게 요청한다.
  웹의 "Close everything"은 청산이 끝나면 남은 증거금 출금 서명을 베뉴마다 한 번씩 바로 요청한다.
  Pacifica 주문 이력은 체결을 10초 넘게 늦게 보여줄 때가 있다. close-all은 이력이 비면 포지션이 사라졌는지로 판단한다.
  Privy `signMessage`는 브라우저에 `Buffer`가 있어야 한다(`apps/web/src/polyfills.ts`).
- **약관.** 온보딩 첫 단계 `needs_terms`. 문구와 버전은 `src/onboarding/terms.ts`(`TERMS_VERSION`), 수락 기록은
  `terms_acceptances`(마이그레이션 10). 문구를 바꾸면 버전을 올린다. 그러면 모든 유저가 다시 수락하기 전까지
  `POST /v1/baskets/execute`가 `409 terms_not_accepted`.
- isolated 전용 마켓(Phoenix의 GOLD, SILVER, COPPER, WTI 등)은 **페이퍼만**. `buildTx`가 거부하므로 페이퍼는 경고와 함께
  견적가로 체결되고, 라이브는 그 레그가 실패한다.

### Spot: Jupiter · Raydium

- Jupiter: **Swap V2** `/swap/v2/order` → `/swap/v2/execute`. Ultra는 유지보수 중단이라 쓰지 않는다. 라이브는
  Metis 라우트만(`excludeRouters=jupiterz,dflow,okx`) — 다른 라우터 프로그램은 Privy 허용 목록 밖.
- Raydium: Trade API(`transaction-v1.raydium.io`)로 견적·tx. 검증된 목록이 없으므로 mint와 assetClass 검사는 Jupiter의
  `TokenRegistry`를 그대로 쓴다. 마크 가격도 Jupiter.
- 두 베뉴 모두 같은 단위(받는 토큰당 USD, 수수료 포함)로 점수를 낸다. 전체 청산 시 spot 매도는 Jupiter가 한다.

### Earn: Jupiter Lend · Kamino

- Jupiter Lend Earn: 예치·상환 한 instruction(유동성 레이어는 CPI). 점수 = −총 APY.
- Kamino kVaults: 큐레이션한 볼트만(`KAMINO_VAULTS`, 기본 Steakhouse USDC). 유동성 있고, 열려 있고, 테스트가 아닌
  스테이블코인 볼트만 넣는다. 예치 시 볼트 지분이 Farms에 스테이킹된다(지갑의 지분 토큰 잔고만 보면 0일 수 있음 →
  포지션은 Kamino API로 읽는다). 볼트의 즉시 출금 버퍼를 넘는 출금은 늦어질 수 있다.
- earn 지분 토큰(jlUSDC 등)은 spot 포지션이 아니다. spot 청산이 팔지 않는다.

### LP · Loop: Meteora · Kamino Lend (연습 자금 전용, 결정 2026-12-07)

- 사용자가 웹에서 주식 leg를 "Loop it on Kamino" / "Put it in a Meteora pool"로 바꿔서 만든다. 에이전트는 제안하지 않는다.
- `lp`(`src/rails/lp/meteora.ts`): productId = Meteora DLMM 풀 주소. 단위 가치 `2·√(Px·Py)`, 진입 수수료 =
  명목의 절반 × base fee, carry = 24시간 수수료 연율. TVL $1,000 미만 풀은 쓰지 않는다.
- `loop`(`src/rails/loop/kaminoLend.ts`): productId = 주식 민트. USDC를 빌려주는 Kamino 마켓 중 max LTV가 가장 높은
  곳을 쓴다. 레버리지는 max LTV의 80% 이내(0.05 단위)로 낮추고 1.1배 미만이면 거절, USDC 대출 여력이 모자라도 거절.
  carry = `L·supplyApy − (L−1)·borrowApy`. 손실 하한은 넣은 돈 + 수수료.
- `buildTx`는 던진다(연습 전용). paper 체결에 경고가 붙고 `/v1/baskets/approve`는 `409 practice_only`.
- 공개 라우트 `GET /v1/lp/pools?mint=`, `GET /v1/loop/markets?mint=`. Kamino 마켓 목록은 부팅 때 미리 읽는다(`warm`).
- 실거래로 열려면: Meteora DLMM 포지션 생성·청산 tx, Kamino 대출 루프 tx(플래시론 또는 반복), 청산 위험 감시,
  라이브 포지션 읽기를 붙이고 라우트 허용 프로그램에 두 프로그램을 추가해야 한다.

### Prediction: Jupiter Prediction (베타)

- `https://api.jup.ag/prediction/v1`. 흐름: `GET /events` → `POST /orders`(서명 전 tx) → 서명 → `POST /execute` →
  키퍼 체결(주문 상태 폴링) → `GET /positions` → 매도 또는 `POST /positions/{id}/claim`.
- 포지션은 SPL 토큰이 아니라 Jupiter 프로그램의 position 계정이다(이전·담보 불가).
- 수수료: 체결 시에만, 50¢ 근처에서 가장 큼, 1센트 단위 올림, claim 수수료 없음. 주문 응답의 `estimatedTotalFeeUsd` 사용.
  가격 단위는 micro USD(`750000` = $0.75 = 75%). 최소 주문 $5.
- 통합자 수수료: 문서상 지원 없음.

### 상품 카탈로그 (결정 2026-11-28, Solana로 재구성 2026-12-02)

- 목적: 에이전트가 레그를 고를 때, 그리고 파인튜닝 데이터를 만들 때 "우리가 파는 것 중에서 고르기"의 메뉴. 가격은
  넣지 않는다(견적은 항상 실시간).
- Postgres `catalog_products`·`catalog_markets`(migration 8). migration 9부터 상품 행의 키는 **(rail, venue, product)** —
  같은 perp이 여러 베뉴에 있으면 베뉴마다 한 행. 빠진 베뉴의 행은 지웠고 `jupiter-swap` 행은 `spot`으로 옮겼다.
- 소스: `jupiter`(검증 토큰 + `/tokens/v2/stocks/24h` 주식 토큰. Backpack 발행 주식은 Backpack `/api/v1/assets` 목록에
  있는 mint만), `phoenix`, `pacifica`, `jupiter-lend`, `kamino`(`KAMINO_VAULTS`), `jupiter-prediction`(시장).
- 하루 1번(`CATALOG_SYNC_HOURS`) + 필요할 때(`POST /v1/catalog/sync`, `catalog:sync`). Postgres advisory lock으로 한 번에 하나만.
- 행은 지우지 않고 안 보이면 closed → `snapshot(at)`으로 그 시점 메뉴 재현. 소스 하나가 실패하거나 기존 행의 절반 미만만
  돌아오면 그 소스는 sweep하지 않는다(일부만 읽고 나머지를 닫지 않게).
- 메뉴 `GET /v1/catalog/listed` = `{ ticker, assetClass, kinds[] }`. `kinds`는 그 티커를 거래하는 방법(`perp`, `spot`,
  `earn`). spot 크립토는 유동성 $1M, 주식 토큰은 $250k 이상만 메뉴에 들어간다(PreStocks는 예외).

## 서명과 정책

- **서버는 유저 대신 서명할 키를 갖지 않는다**(결정 2026-12-09). 실거래 주문과 전부 청산은 유저가 브라우저에서 자기
  Privy 지갑으로 서명한다. 서버 서명자(Privy key quorum + 정책) 방식은 그 키 하나로 정책을 바꾸거나, 허용된 Jupiter
  스왑의 받는 계좌를 바꿔 돈을 빼 갈 수 있어서 버렸다. Hyperliquid처럼 "거래만 되는 위임"이 Solana에는 체인 차원에서 없다.
- 흐름: `/v1/baskets/execute`·`/v1/positions/close`가 실행을 시작하고 서명 세션(`src/signers/browser.ts`)을 돌려준다.
  레일이 `signBase64`/`signMessage`를 부르면 요청이 세션에 쌓이고, 웹(`apps/web/src/lib/signing.ts`)이 가져가 서명해
  `POST /v1/signing/:id`로 돌려준다. 2분 안에 답이 없거나 거절하면 그 주문만 실패한다. 세션은 메모리에 있으므로 API는
  인스턴스 하나로 돈다. 레일 코드는 서명자 인터페이스만 보므로 바뀌지 않았다.
- 서명된 tx는 요청한 메시지와 바이트 단위로 같을 때만 받는다(브라우저는 서명만 더할 수 있다).
- 허용 프로그램은 `src/signers/programs.ts`의 `SOLANA_BASE_PROGRAMS`. 베뉴를 추가하면 여기에 넣는다.
- 메시지는 Pacifica 주문 타입만: 허용 타입은 `src/signers/messageGuard.ts`의 `PACIFICA_ALLOWED_TYPES`(시장가 주문).
- 서명 전 서버 검사: tx는 `src/signers/solanaGuard.ts`(수수료 지불자 = 유저 지갑, 허용 프로그램만, 위 DENY 목록과 같은
  최상위 instruction 거부), 메시지는 `messageGuard.ts`(정규 Pacifica 메시지 + 허용 타입). 브라우저 서명자
  (`BrowserSolanaSigner`)와 로컬 dev 서명자(`GuardedSolanaSigner`, `src/signers/guarded.ts`) 둘 다 같은 검사를 거친다.

## 인프라 결정

| 용도 | 선택 | 메모 |
| --- | --- | --- |
| 지갑 | Privy (Solana 임베디드) | 499 MAU까지 무료 |
| 솔라나 RPC | Helius 메인넷 (무료: 월 1M 크레딧, 10 RPS, sendTx 1/s) | 데브넷 안 씀. 잔고 조회 캐시할 것 |
| Jupiter | `api.jup.ag` + `x-api-key` | 무료 등급 1 RPS |

## 현재 설정 상태

- [x] Jupiter API 키 발급. 서울 로컬에서 `GET /prediction/v1/events` 200 (한국 IP 조회 가능)
- [x] `POST /prediction/v1/orders` 한국 IP → **차단** (`400 unsupported_region`). 조회는 됨. 로컬 페이퍼는 오더북 추정으로 동작
- [x] Privy 앱, App ID/Secret. 로그인 Google(자체 OAuth 자격증명은 출시 전 등록), Web2 우선
- [x] 지갑 연결(Phantom·Solflare·Backpack) 또는 Google·이메일 로그인. 지갑이 없는 유저만 Privy 지갑 자동 생성(`createOnLogin: "users-without-wallets"`). 연결한 지갑이 있으면 그 지갑으로 거래(`pickSolanaWallet`, 결정 2026-12-09)
- [ ] Privy 대시보드에서 Solana 지갑 로그인 켜기
- [x] Privy 테스트 계정 2개("new user", "current user") — 자격증명은 팀 비밀 관리 도구에. 저장소에 넣지 말 것
- [x] Helius 메인넷 키
- [x] 개발용 Solana 지갑 → `keys/dev-sol.json` (gitignore)
- [ ] Privy 이메일 로그인 켜기 (테스트 계정은 이메일/SMS 로그인이 켜져 있어야 동작)
- [ ] Jupiter referral 계정 + referralTokenAccount

## 로컬 도구

solana-cli, surfpool, jq. Privy는 공식 CLI가 없어서 쓰지 않는다(npm에 있는 건 서드파티).

## 환경 변수 (값은 절대 커밋하지 않는다)

키 목록은 `.env.example`, 기본값과 설명은 `src/config/env.ts`. 실제 값은 `.env`에 둔다.

- Privy: `PRIVY_APP_ID`, `PRIVY_APP_SECRET`, `PRIVY_EXTRA_SOLANA_PROGRAMS`(서명 전 허용 프로그램 추가)
- 베뉴: `JUPITER_API_KEY`, `JUPITER_REFERRAL_ACCOUNT`, `HELIUS_RPC_URL`, `KAMINO_VAULTS`, `QUOTE_MINT_USDC`
- 라우터: `SPONSORED_VENUES`(콤마 구분 베뉴 ID), `MAX_SPONSOR_PREMIUM_BPS`(0~500, 기본 0)
- 실행: `EXECUTION_MODE`(paper|live), `ALLOW_LIVE_TRADING`(최종 스위치), `AUTH_MODE`(privy|dev, 프로덕션은 dev 거부)
- 로컬 개발: `DEV_SOL_ADDRESS`, `DEV_SOL_KEYPAIR_PATH`
- 카탈로그·DB: `CATALOG_SYNC_HOURS`, `CATALOG_SYNC_TOKEN`, `DATABASE_URL`, `CORS_ORIGINS`

## 테스트 전략

| 단계 | 언제 | 비용 |
| --- | --- | --- |
| 단위 테스트 + 페이퍼 엔진: 실제 메인넷 시세 + 가상 체결 | 매일, CI | 0 |
| 로컬 라이브: `AUTH_MODE=dev` + dev 키 + `scripts/smoke.ts` | 주문·서명 로직 변경 시 | 회당 몇 센트 |
| Privy 테스트 유저 E2E (웹 앱에서 바스켓 → 지갑 서명 → 청산) | 릴리스 전 | 회당 몇 센트 |

- 로컬 라이브: `AUTH_MODE=dev EXECUTION_MODE=live ALLOW_LIVE_TRADING=true`로 서버를 띄우면 `DEV_SOL_KEYPAIR_PATH`의 키가
  `GuardedSolanaSigner`로 감싸져 서명한다(Privy와 같은 가드). `scripts/smoke.ts <rail> <productId> <usd> [--close]`가
  견적 → 승인 → 실행 → 전체 청산을 로컬 서버에 돌리고 USDC 증감을 찍는다.
- 페이퍼 체결가: perp는 오더북을 수량만큼 따라 내려가며 계산, Jupiter는 `/order` 예상 수량, Raydium은 compute 응답,
  earn은 예치액 ÷ 지분 가격(받을 지분 수), 예측시장은 `POST /orders` 응답(안 되면 오더북 추정).
- 라이브 체결 상태 `unknown` = 전송 후 결과 미확인(타임아웃 등). **재시도 전에 반드시 대사**(서명 조회). 4xx만 `rejected`.
- 견적 규약: `expectedPrice`는 **수수료 제외** 가격, `feeUsd`는 별도. `price·size + fee ≈ notional`. Jupiter swap
  `outAmount`는 수수료 차감 후라서 역산한다(PnL 이중 차감 방지).
- 페이퍼 모드에서 buildTx가 실패하면(빈 지갑, 지역 차단, isolated 전용 마켓) 견적으로 가상 체결하고 `warning`을 남긴다.
  라이브 모드는 실패 그대로 반환.
- 예측시장 오더북 배열은 **bid, 오름차순(마지막이 최우선)**. YES 매수 = NO bid에 1−bid로 체결. 실측 확인.
- 예측시장 추정 수수료 = ceilCent(0.07·C·P·(1−P)) (문서 예시 100계약@$0.25→$1.32 재현).
- Surfpool: Helius 메인넷 URL로 lazy fork. `surfpool start --rpc-url $HELIUS_RPC_URL --no-tui --port 8899`,
  `surfnet_setAccount`(lamports) / `surfnet_setTokenAccount`(mint, amount) 동작. 예측시장 체결은 오프체인 키퍼, Pacifica
  매칭은 오프체인이라 재현 불가.

## 라이브 검증 (2026-12-03, dev 지갑, 서울)

| 베뉴 | 결과 |
| --- | --- |
| Jupiter | $2 JUP 왕복, −$0.0044 |
| Raydium | $2 JUP 왕복, −$0.0043 |
| Phoenix | 트레이더 등록 + 0.13 SOL 롱, 0.11 SOL 숏 각각 열고 청산 |
| Pacifica | 0.16 SOL 롱 열고 청산 |
| Jupiter Lend | $5 예치·상환 |
| Kamino | $5 예치·출금, −$0.001 |
| Privy 테스트 유저 | 웹 앱 지갑 화면에서 위임 → $5 바스켓(JUP + Kamino) → 전체 청산, 6 USDC 중 5.987 회수 |
| Jupiter Prediction | 한국에서 매수 지역 차단 → 로컬은 페이퍼만 |

## Gotchas

- **우선순위 수수료 없는 tx는 안 착지했다(2026-12-03).** 우리가 컴파일하는 모든 tx에 compute limit 400k + 100k µlamports
  priority를 앞에 붙인다(`compileUnsigned`, `src/lib/solanaTx.ts`, ≈ 0.00004 SOL).
- **Kamino가 미리 만들어 준 tx는 그대로 못 쓴다.** 우선순위 수수료가 없어 안 착지했고, 전량 출금 tx는 비워진 지분 계정을
  최상위 `CloseAccount`로 닫아서 정책에 걸린다. → 디컴파일해서 새 blockhash + priority fee로 다시 만들고, 전량 출금에서는
  그 `CloseAccount`를 뺀다.
- **Jupiter `/order` tx에 최상위 `CloseAccount`가 있으면**(SOL 언랩 등) 정책에 걸린다 → `/swap/v2/build`
  (`wrapAndUnwrapSol=false`)로 같은 Metis 라우트를 직접 만들어 우리 RPC로 보낸다. 매수와 청산 둘 다.
- **Jupiter 무료 등급(1 RPS)은 몰리면 429나 400 "Failed to get quotes"를 낸다(실측 2026-12-03).** GET은 멱등이라 두 번까지
  백오프 재시도한다(`src/rails/jupiter/client.ts`). POST(execute)는 재시도하지 않는다.
- **테이크는 계정에 저장한다(결정 2026-12-06).** 전에는 대화와 제안이 브라우저에만 있어서, 다른 기기에서는 같은 계정인데도
  포지션만 보이고 테이크는 없었다. `user_takes`(`src/api/takeStore.ts`, `GET/POST /v1/takes`)가 웹앱의 테이크 JSON을 그대로
  보관한다. 백엔드는 `data`를 읽지 않는다. 충돌은 `updatedAt`이 늦은 쪽이 테이크 단위로 이긴다. 삭제는 행을 지우지 않고
  `deleted`로 남겨 다른 기기도 지우게 한다. 사용자 문장이 들어 있으므로 이 테이블은 베뉴·광고 쪽 어디에도 내보내지 않는다.
- **마크 가격은 포지션마다 REST로 부르지 않는다(결정 2026-12-06).** Phoenix 오더북 API는 한 IP에서 연속 18번쯤이면 429를
  낸다(`retry-after: 2`, 실측). 그래서 서버는 Phoenix WebSocket `allMids` 구독 하나로 전 종목 mid를 메모리에 둔다
  (`src/rails/perp/phoenixMids.ts`, 약 5초마다 전체 푸시). 스트림이 20초 넘게 조용하면 오더북으로 돌아간다. CLI는 스트림을
  켜지 않는다. Jupiter 가격은 같은 순간에 요청된 mint를 한 번의 `/price/v3` 호출로 묶는다(`src/rails/spot/jupiter.ts`).
  `GET /v1/paper/pnl`은 모든 유저가 같이 쓰는 `MarkCache`(`src/engine/paper/markCache.ts`, 2초)를 거치고, 베뉴가 실패하면
  10분 안의 마지막 가격을 `markAt`(읽은 시각, ms)과 함께 돌려준다. 승인·실행 견적은 이 캐시를 쓰지 않는다.
- `tokens/v2/tag?query=stocks`는 이제 **빈 배열**을 돌려준다. 주식 토큰은 `/tokens/v2/stocks/24h`로 받는다.
- Jupiter Tokens 검색 "TSLAx"는 같은 이름의 가짜 pump 토큰 5개 이상을 돌려준다. `TokenRegistry`가 `isVerified === true`를
  강제하고, `assertAssetClassMatchesTags`가 레그의 assetClass와 토큰 태그를 대조한다: equity = `stocks` +
  (`xstocks`|`ondo`|`backpack`), private = `prestocks`, crypto = stocks/rwa 태그 없음. 프리IPO 토큰을 equity/crypto로 라벨해
  비중 상한을 피하는 것도 막는다. 카탈로그는 Backpack 주식 mint를 Backpack 자체 목록과 한 번 더 대조한다.
- Jupiter referral 파라미터는 이제 JupiterZ를 끄지 않는다. 통합자 수수료는 referral 계정 + 수수료 받을 **토큰마다
  referralTokenAccount**가 필요하고, 없으면 에러 없이 수수료만 빠진 채 실행된다(응답 fee 필드로 확인). 50~255bp,
  Jupiter가 20% 가져감.
- Jupiter `/swap/v2/order`는 **실제 메인넷 잔고**를 보고 tx를 만든다(빈 지갑이면 `errorCode`+빈 `transaction`, 견적가는
  정상). Surfpool cheatcode 잔고로는 tx가 안 나온다.
- Jupiter는 owner의 **USDC ATA** 잔고만 본다(비-ATA 계정의 USDC는 0으로 취급) → 유저 USDC는 ATA에 있어야 함.
- Jupiter 예측시장: 주문 시 USDC→JupUSD로 바꿔 넣고, **매도 대금은 JupUSD로 들어온다** → 전체 청산이 최대 60초
  기다렸다가 JupUSD를 USDC로 바꾼다. 주문 상태 값은 문서의 `partiallyfilled`가 아니라 `partially_filled`. 예측시장 tx는
  Jupiter가 공동 서명자로 미리 서명해 오고 유저 서명만 추가하면 됨(Privy signTransaction이 기존 서명 유지 — 실측).
- Jupiter 예측시장 `/positions`는 매도·정산된 포지션도 contracts 0으로 계속 돌려준다 → `size>0 && !claimed`만.
  `/execute` 응답은 `"Success"`만 성공, `"Failed"`만 rejected, 그 외 모양은 unknown(베타 API).
- **Kalshi는 legacy (2026-11-28 실측)**: Jupiter가 2026-07부터 Kalshi 신규 매수를 막았다(`400 kalshi_buys_disabled`).
  매도·정산은 된다. 일부 Kalshi 이벤트가 `isActive: true`로 남아 열린 시장처럼 보인다. 매수 지역 차단은 US·KR·AU
  (`unsupported_region`, 매수 경로만).
- Phoenix는 isolated 전용 마켓이 있다(GOLD, SILVER, COPPER, WTI). 우리 주문은 cross 계정만 다룬다 → 페이퍼만.
- Phoenix·Pacifica 청산은 증거금을 지갑으로 돌려주지 않는다(위 "출금은 서버가 서명하지 않는다"). 유저가 "다 뺐는데 USDC가
  모자라다"고 하면 `collateral` 행부터 확인.
- Pacifica는 온체인 입금을 인덱싱한 뒤에 증거금으로 잡는다 → 입금 후 최대 30초 잔고를 폴링하고 주문한다.
- 승인은 바스켓 단위: 견적 실패 레그가 있으면 승인 거부(409 basket_partial), 실행 시 한 레그라도 재견적에서 드리프트/실패면
  전체 미제출.
- `@privy-io/node`는 `@solana/kit`을 optional peer로 요구 → `.npmrc legacy-peer-deps=true`. 그래서 vitest의 `vite`를 직접
  devDependency로 둔다.
- Privy SDK 실제 시그니처: `verifyAccessToken(token)` → `{ user_id }`, solana `signTransaction` → `{ signed_transaction }`
  (문서와 다름).
- Privy 자동 지갑 생성은 Privy 기본 모달 로그인에서만 동작. 커스텀 로그인 UI면 로그인 직후 지갑 생성 함수를 직접 호출.
- `mcp.privy.com`은 이름만 같은 다른 회사(이커머스 마케팅). 연결하지 말 것.
- PreStocks 주의: 유동성 작음, 프리미엄 괴리, 기업이 승인하지 않은 경우 있음(Anthropic은 미승인 지분 이전을 무효로 공지).
  비상장 레그는 비중 상한(개당 10%, 합계 20%)과 경고 표시 필수.

## 아직 안 된 것

- Phoenix·Pacifica 증거금 출금(유저가 베뉴 앱에서 직접). isolated 전용 perp 라이브 주문.
- Jupiter Prediction 라이브 매수 검증(비KR 서버 필요).
- Pacifica 주문은 Privy 서명 경로로는 아직 실거래 확인 안 함(로컬 dev 키로만 확인).
- Solana perp 베뉴의 AdFi Decision Record 바인딩(Agentic-AdFi에서 형식부터).
- Jupiter referral 계정, Pacifica builder code.
- LP(Meteora)·루프(Kamino Lend) 실거래. 지금은 연습 자금 전용.

## 참고 링크

- Jupiter 개발 문서 색인: https://developers.jup.ag/docs/llms.txt
- Jupiter Prediction API 가이드: https://developers.jup.ag/docs/guides/how-to-build-a-prediction-market-app-on-solana
- Jupiter Swap V2 order/execute: https://developers.jup.ag/docs/swap/order-and-execute
- Privy 문서 색인: https://docs.privy.io/llms.txt
- Privy Solana 브라우저 서명: `@privy-io/react-auth/solana`의 `useSignTransaction`, `useSignMessage`
- Surfpool (Chainstack 가이드): https://docs.chainstack.com/docs/solana-surfpool
- 베뉴 리서치: [`docs/research/solana-venues/`](../../docs/research/solana-venues/)
