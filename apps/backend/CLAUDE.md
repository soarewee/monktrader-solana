# CLAUDE.md — Monktrader 금융 백엔드 (`apps/backend`)

이 파일은 Claude Code가 `apps/backend`에서 작업할 때 읽는 컨텍스트다. 저장소 전체 규칙(커밋 형식, 브랜치)은
루트 [`AGENTS.md`](../../AGENTS.md)와 [`CONTRIBUTING.md`](../../CONTRIBUTING.md)를 따른다. 제품 결정은 Agentic-AdFi 저장소에서 한다.
결정된 사항과 근거만 적는다. 바뀌면 이 파일부터 고친다.

## 제품 한 줄

유저가 자연어 한 줄("일론 머스크에 불리시", "AI 버블 꺼진다")을 입력하면, LLM이 테마를 리서치해
주식·비상장·원자재·밈코인·예측시장을 섞은 **롱숏 바스켓**을 만들고 실제로 실행하는 금융 에이전트.
수익은 유저 구독이 아니라 실행 베뉴가 낸다(스태틱 광고, 오더플로우 옥션, builder fee).

- 타깃: 크립토 네이티브 글로벌 트레이더. 한국·미국 유저는 타깃이 아니다.
- 1단계는 크립토 레일만 쓴다. 브로커 API(Alpaca 등)는 2단계.

## 팀과 이 저장소의 범위

| 역할 | 담당 |
| --- | --- |
| 프론트엔드 | 채팅 UI, 바스켓 카드, 승인·견적 화면, 공유·포크 |
| 에이전트 엔지니어 | 인텐트 파서, 리서치 하네스, 엔티티 그래프, 평가 세트 |
| **금융 백엔드 (`apps/backend`)** | 레일 연결, 실행 라우터, 지갑, 자금 이동, 모니터링, 페이퍼 엔진 |
| 베뉴/광고 | 상품 카탈로그, 유동성 필터, 광고 슬롯·옥션 메커니즘, builder code |
| 그로스 | 데모 테이크, 콘텐츠, 대회, 테마 검수 |

## 아키텍처 원칙 (지키지 않으면 PR 반려)

1. **LLM은 서명 권한이 없다.** LLM은 바스켓(구조화 데이터)만 만든다. 트랜잭션 생성·검증·서명은
   결정적(deterministic) 실행 엔진이 한다. 프롬프트 주입·환각으로 이상한 주문이 나와도 엔진 검증과
   Privy 정책에서 막혀야 한다.
2. **레일마다 어댑터 하나.** 모든 레일은 같은 인터페이스를 구현한다:
   `quote(leg) → buildTx(leg) → (paper | sign+send) → status → positions`.
   데이터 소스(공개 API ↔ Alchemy 등)도 어댑터 뒤에 둔다.
3. **페이퍼 모드와 실거래는 같은 코드 경로.** 실제 메인넷 시세로 견적·트랜잭션 생성까지 동일하게
   돌고, 마지막 "서명·전송"만 가상 체결로 바뀐다. 이 엔진이 곧 유저용 연습 모드다.
4. **종목 ID·mint 주소를 하드코딩하지 않는다.** 항상 조회하거나 상품 카탈로그에서 가져온다.
5. **외부 베타 API는 어댑터로 감싼다.** Jupiter Prediction API는 베타라 응답이 바뀔 수 있다.

## 첫 주에 합의할 스키마 (다른 팀과의 계약)

- 의도 스키마 (에이전트 엔지니어 소유): 방향, 테마, 기간, 금액, 리스크
- 바스켓 레그 스키마 (에이전트 엔지니어 + 베뉴/광고): 엔티티, 상품 ID, 베뉴/레일, 롱/숏, 비중, 근거 출처
- 견적 스키마 (금융 백엔드 소유): 예상 체결가, 수수료, 슬리피지, sponsored 여부, 레일

## 실행 레일

1단계 = **Hyperliquid + Jupiter 두 개**. 둘이 겹치지 않아서 둘 다 필요하다.
Hyperliquid = 롱숏 코어(모든 퍼프), Jupiter = 익조틱 롱테일(현물·비상장·예측시장).

| 자산군 | Hyperliquid | Jupiter |
| --- | --- | --- |
| 숏·레버리지 | 가능 | 불가 (예측시장 No만) |
| 크립토 | 주요 코인 퍼프·현물 | 솔라나 토큰·밈코인 |
| 주식 | trade.xyz 퍼프 (미국 대형주, 지수, 한국·일본·중국 일부) + EntropyIO `io:` (소형주, 텐센트·샤오미) + Paragon `para:` (중소형주) | xStocks·Ondo 현물 (미국 + 영국·EU) |
| 비상장 | IPOP (상장 임박 몇 주만), EntropyIO `io:ANTH`·`io:OAI` | PreStocks SPV 토큰 |
| 원자재 | 원유·금·은 퍼프 | 없음 |
| 예측시장 | HIP-4 outcome | Polymarket (Prediction API, 예비 경로) + Jupiter Forecast. Kalshi는 legacy(매도·정산만) |
| 컴퓨트 | 없음 | 없음 (Kalshi H100 계약은 매수 불가. 2단계에 Injective/AX 검토) |

### Hyperliquid

- 주문·조회는 **공식 API로 직접**: `https://api.hyperliquid.xyz` (`/info`, `/exchange`).
  테스트넷: `https://api.hyperliquid-testnet.xyz`. API 키 없음.
- HIP-3 마켓은 dex 이름공간으로 접근한다: `xyz:NVDA`, `xyz:GOLD` 등. trade.xyz는 별도 API가 없다.
- 허용 HIP-3 dex = `HL_ALLOWED_DEXES`(기본 `xyz,io,para`). 결정(2026-11-22): 슬리피지보다 유저가 원하는 포트폴리오 충족이 우선 → 비상장·소형주가 있는 EntropyIO(`io`, 증거금 USDC) 추가. 각 dex는 운영사가 오라클·거래중단 권한을 가지므로 dex 추가는 카탈로그/사람 결정. `io`는 메인넷 페이퍼 견적 확인(TCNT·XIAOMI·ANTH·OAI), **라이브 체결은 미검증**(unified 증거금이 io에도 적용되는지 첫 실거래로 확인).
- dex 재평가(2026-11-28, `perpDexs` 10개): 살아 있는 건 xyz·io·para·mkts뿐. flx·vntl·km·hyna·abcd·cash는 **전 종목 delisted**(거래량 0), 그리고 flx·vntl·km은 USDH, hyna는 USDE, cash는 USDT0 증거금이라 우리 USDC 통합 잔고로 못 쓴다. **Paragon(`para`) 추가**: USDC 증거금, 33종목 중 21개가 xyz/io에 없음(MELI·COHR·CRDO·SMCI·SOFI·CIFR 등 중소형주, TOTAL2·BTCD 같은 크립토 지수, 미국채 2Y/10Y 금리), 하루 $3.7M·OI $13M. 호가 스프레드 9~45bp(TOTAL2만 174bp — 피할 것), $1,000까지 슬리피지 거의 그대로. 메인넷 페이퍼 견적 확인(COHR·MELI·SMCI), 라이브 미검증. `mkts`(Kinetiq)는 BVIV 1종목뿐이라 제외. 에이전트 카탈로그는 `rates` 카테고리를 아직 안 다뤄서 금리 상품은 안 보인다.
- 레이어 구분: **HyperCore**(오더북 거래 엔진, 우리가 주문하는 곳, 공식 API) vs
  **HyperEVM**(EVM 레이어, 체인 ID 메인넷 999 / 테스트넷 998, RPC로 접근, 잔고 확인용).
- 온보딩 서명 2개 (유저 메인 지갑 = Privy EVM 임베디드 지갑으로, 최초 1회):
  1. `approveBuilderFee`: 우리 수수료 상한 승인. **에이전트/API 지갑이 아니라 메인 지갑**으로 서명해야 한다.
  2. API 지갑(agent) 등록: 서버가 만든 키를 거래 전용으로 승인. 출금 불가. 이후 서버가 팝업 없이 주문.
- builder fee 상한: 퍼프 0.1%, 현물·outcome 1%. 주문에 `{"b": 빌더주소, "f": tenths of bp}`.
- 빌더 계정 조건: 퍼프 계정 가치 100 USDC 이상, account abstraction 모드 standard.
  유저당 동시 builder 승인 최대 10개.
- 공개 API 한도: IP당 WebSocket 10개, 유저별 구독은 고유 유저 10명까지.
  → 실유저 10명 넘기 전에 Alchemy HyperCore `builderFills` 스트림으로 전환 검토.

### 예측시장 라우터 (rail `prediction`, 2026-11-28 결정)

- 베뉴: **Polymarket 직접**(Polygon, 입금 지갑 + 세션 키), **Limitless**(Base, 유저 EOA 서명 + 파트너 API), **Opinion**(검색·비교만 — 약관이 싱가포르·EU·영국·한국 금지). Kalshi는 비수탁 경로 없음(Jupiter 매수 중단, DFlow 휴면, Kalshi API는 대리 거래 금지).
- 고르기: 백엔드가 `GET /v1/prediction/candidates`로 여러 베뉴 후보(실시간 호가·판정 기준·matchKeys)를 주고, **에이전트 LLM이 승인 전에** 시장+베뉴+비중을 고른다. 승인 뒤 라우터는 다시 고르지 않는다.
- 스폰서: `PREDICTION_SPONSORED_VENUES` + `PREDICTION_MAX_SPONSOR_PREMIUM_BPS`(기본 0 = 최선 체결이 먼저). builder 수수료 0bps(Polymarket builder 프로필에서 설정).
- 같은 시장 매칭은 결정적 키만: Limitless가 밝힌 Polymarket 원본 slug(`pm:<slug>`), 정규화 제목(`t:`).
- 서명 경계: Polymarket owner `Batch`(세션 승인·거래 승인)와 Limitless 등록·승인은 **유저가 앱에서** 서명. 서버는 세션 키(출금 불가)로 Polymarket 주문, Privy 정책(Base + 허용 거래소)으로 Limitless `Order`만 서명.
- 자금: Solana 허브 → Polygon/Base를 CCTP로 채우는 계획(`/v1/funding/plan`의 `accounts`). **Polymarket 입금 실행 완료**: `POST /v1/funding/polymarket` — Solana USDC를 CCTP로 소각, 받는 주소 = 유저 본인의 Polymarket Bridge EVM 주소(Polygon, 도메인 7), Circle Forwarding Service가 발행(가스 불필요), Bridge가 pUSD로 입금. 서명 전 검사가 그 (도메인, 주소)만 허용. 실측 2026-11-28: 2.68 USDC 소각 → 14.3초에 Polygon 발행 → 1~2분 뒤 pUSD +2.620395(수수료 $0.06, 정확히 일치). Base(Limitless) 이체 실행은 아직.
- 리전: Polymarket은 싱가포르에서 API 주문도 막아서 서버를 암스테르담으로 옮김. Polymarket geoblock API는 NL을 blocked로 답함(문서상 NL은 웹만 제한) → 첫 직접 주문으로 확인.
- 실거래 켜기 전 필요(사람): Polymarket builder 계정 + 키(`POLYMARKET_BUILDER_*`, `POLYMARKET_SESSION_ENC_KEY`), Limitless 파트너 신청(`account_creation`) + 토큰, Privy 정책 갱신(`LIMITLESS_EXCHANGES`), Base 가스.

### 상품 카탈로그 (2026-11-28 결정)

- 목적: 에이전트가 레그를 고를 때, 그리고 파인튜닝 데이터를 만들 때 "우리가 파는 것 중에서 고르기"의 메뉴. 가격은 넣지 않는다(견적은 항상 실시간).
- Postgres `catalog_products`·`catalog_markets`(migration 8). 하루 1번(`CATALOG_SYNC_HOURS`) + 필요할 때(`POST /v1/catalog/sync`, `npm run catalog:sync`). Postgres advisory lock으로 한 번에 하나만.
- 범위: 지원 가능한 건 전부 — 스포츠·게임 예측시장, HIP-3 `fx`·`rates` 포함. 행은 지우지 않고 안 보이면 closed → `snapshot(at)`으로 그 시점 메뉴 재현.
- 소스 하나가 실패하면 그 소스는 sweep하지 않는다(일부만 읽고 나머지를 닫지 않게). Polymarket은 offset이 이벤트 2,100개에서 막혀서 `/events/keyset`(`after_cursor`)로 돈다.
- 실측(로컬, 2026-11-28): 2분 22초. HL 353, Jupiter 3,690, Polymarket 열린 시장 153,698(그중 11만은 거래량 0, 거래량 $10k 이상·마감 전 5,610), Limitless 247. 테이블 약 223MB. 메뉴 332(주식 128·크립토 186·원자재 9·금리 3·비상장 3·FX 3). 검색 37ms.
- 응답 크기: Polymarket 이벤트 100개당 압축 1.5MB/풀면 16MB → 페이지 단위로 받아 바로 upsert.

### Jupiter

- API 키: `x-api-key` 헤더. 포털: developers.jup.ag/portal.
- 스왑: **Swap V2** (`https://api.jup.ag/swap/v2/order`). Ultra는 유지보수 중단이라 쓰지 않는다.
- 통합자 수수료: referral 계정 + 수수료 받을 **토큰마다 referralTokenAccount** 필요.
  없으면 에러 없이 수수료만 빠진 채 실행된다(응답의 fee 필드로 확인). 50~255bp, Jupiter가 20% 가져감.
- 예측시장: `https://api.jup.ag/prediction/v1` (베타).
  - 흐름: `GET /events` → `POST /orders`(서명 전 tx 반환) → 서명·전송 → 키퍼 체결 → `GET /positions` → `POST /positions/{id}/claim`
  - 포지션은 SPL 토큰이 아니라 Jupiter 프로그램의 position 계정이다(이전·담보 불가).
  - 수수료: 체결 시에만, 50¢ 근처에서 가장 큼, 1센트 단위 올림, claim 수수료 없음. 주문 응답의 `estimatedTotalFeeUsd` 사용.
  - 가격 단위: micro USD (`750000` = $0.75 = 75%).
  - 통합자 수수료: 문서상 지원 없음. Jupiter DevRel에 문의 필요.
  - 응답이 크다(카테고리 하나 ~458KB, closed 마켓 포함) → `status === "open"` 필터 + 캐시.
  - 응답에 Polymarket `clobTokenIds`, `conditionId`가 있어 나중에 Polymarket 직접 연결 시 매핑 가능.
- 상품 카탈로그: xStocks, Ondo, PreStocks 토큰은 mint 주소를 발행사 공식 목록과 대조해 저장(가짜 토큰 방지).
- PreStocks 주의: 유동성 작음, 프리미엄 괴리, 기업이 승인하지 않은 경우 있음(Anthropic은 미승인 지분 이전을 무효로 공지). 비상장 레그는 비중 상한과 경고 표시 필수.

### 자금 이동 (Hyperliquid USDC ↔ 솔라나 USDC)

- 솔라나 → HyperCore: Circle CCTP v2 빠른 전송, 약 8초, 0.01% + 포워딩 0.20 USDC + 가스.
- HyperCore → 솔라나: CCTP, 포워딩 0.50 USDC + HyperCore 수수료.
- 우회: Across/deBridge로 Arbitrum → 네이티브 브릿지 (입금 최소 5 USDC, 출금 1 USDC 고정 수수료).
- 새 HyperCore 계정은 첫 출금성 액션에서 활성화 수수료 1 USDC.
- 설계: 바스켓마다 왕복하지 말고 **유저 잔고를 두 레일에 미리 나눠 두고**, 부족한 쪽만 CCTP로 채운다.

## 인프라 결정

| 용도 | 선택 | 메모 |
| --- | --- | --- |
| 지갑 | Privy (EVM + 솔라나 임베디드) | 499 MAU까지 무료 |
| 솔라나 RPC | Helius 메인넷 (무료: 월 1M 크레딧, 10 RPS, sendTx 1/s) | 데브넷 안 씀. 잔고 조회 캐시할 것 |
| EVM RPC | Alchemy (무료: 월 30M CU) | Arbitrum, Hyperliquid(=HyperEVM), Solana(예비), HyperEVM 테스트넷 |
| Hyperliquid 주문 | 공식 API 직접 | **QuickNode Exchange API 쓰지 말 것** — 자기 builder fee를 주입한다 |

## 현재 설정 상태

- [x] Jupiter API 키 발급. 서울 로컬에서 `GET /prediction/v1/events` 200 확인 (한국 IP 조회 가능)
- [x] `POST /prediction/v1/orders` 한국 IP 확인 → **차단** (`400 unsupported_region`, 2026-11-22). 조회(events/markets/orderbook)는 됨. 페이퍼는 오더북 추정으로 동작, 실주문 테스트는 비KR 서버 필요
- [x] Privy 앱 생성, App ID/Secret 발급
- [x] Privy 로그인: Google 켬(자체 OAuth 자격증명은 출시 전 등록), Web2 우선
- [x] Privy 임베디드 지갑 자동 생성: EVM + Solana + 외부 지갑 유저에게도 생성
- [x] Privy 테스트 계정 2개("new user", "current user") — 자격증명은 팀 비밀 관리 도구에. 저장소에 넣지 말 것
- [ ] Privy 이메일 로그인 켜기 (테스트 계정은 이메일/SMS 로그인이 켜져 있어야 동작)
- [ ] Privy 허용 도메인에 로컬 주소 추가 (Next.js 3000 / Vite 5173 중 확정 후)
- [x] Privy 서버 서명 키 + key quorum + 정책 (`scripts/privy-setup.ts`, API로 생성). EVM: HL L1(chainId 1337)만 허용, Solana: 허용 프로그램만. 테스트넷 E2E 통과(`scripts/privy-e2e.ts`). ⚠ 첫 실행 실패로 키를 잃은 미사용 key quorum 1개가 Privy 앱에 남아 있음(삭제해도 됨)
- [x] Helius 메인넷 키 (getHealth 200 확인)
- [x] Alchemy 앱 + 네트워크 (Arbitrum 42161/421614, HyperEVM 999/998, Solana 예비 — chainId 확인)
- [x] 개발용 테스트 지갑(EVM·솔라나 로컬 키) 생성 → `.env.devwallets`, `keys/dev-sol.json` (둘 다 gitignore)
- [x] 메인넷 USDC를 HL에 입금: 7 USDC, 2026-11-22 (Arbitrum tx 0x7f3e1aeb…3bf5)
- [x] HL 테스트넷 faucet 수령 (999 USDC, spot 잔고) + API 지갑 승인(30일, `.env.devwallets`의 `DEV_HL_AGENT_*`)
- [ ] Jupiter referral 계정 + referralTokenAccount
- [x] Privy 스킬 설치 (`.claude/skills/privy`)
- [ ] 빌더 지갑 (출시 직전. 회사 지갑으로 분리, 100 USDC)

## 로컬 도구

solana-cli, surfpool, foundry(`cast`), `@alchemy/cli`, jq. Privy는 공식 CLI가 없어서 쓰지 않는다(npm에 있는 건 서드파티).

## 환경 변수 (값은 절대 커밋하지 않는다)

키 목록은 `.env.example`에 있다. 실제 값은 `.env`(API 키)와 `.env.devwallets`(개발 지갑)에 둔다.

```
PRIVY_APP_ID=
PRIVY_APP_SECRET=            # 서버 전용
PRIVY_AUTH_KEY_ID=           # 서버 서명용 (나중에)
PRIVY_AUTH_PRIVATE_KEY=      # 서버 전용, 시크릿 매니저 권장 (나중에)
JUPITER_API_KEY=
JUPITER_REFERRAL_ACCOUNT=
HELIUS_RPC_URL=
ALCHEMY_API_KEY=
HL_NETWORK=testnet           # testnet | mainnet — 기본값은 반드시 testnet
DEV_EVM_PRIVATE_KEY=         # .env.devwallets, 소액만
DEV_SOL_PRIVATE_KEY=
```

`.env*`는 `.gitignore`에 포함되어 있어야 한다.

## 테스트 전략

| 단계 | 언제 | 비용 |
| --- | --- | --- |
| 페이퍼 엔진: 실제 메인넷 시세 + 가상 체결 | 매일, CI | 0 |
| Hyperliquid 테스트넷 + Surfpool 메인넷 복제 | 주문·서명 로직 변경 시 | 0 (메인넷 5 USDC 1회) |
| 소액 실거래 스모크 테스트 ($20~50) | 릴리스 전 | 회당 몇 달러 |

- 페이퍼 체결가: HL은 l2Book을 수량만큼 따라 내려가며 계산, Jupiter는 `/order` 예상 수량, 예측시장은 `POST /orders` 응답.
- Surfpool: Helius 메인넷 URL로 lazy fork. 잔고는 cheatcode로 주입. `surfnet_profileTransaction`으로 상태 변경 없이 실행 확인. 오프체인 RFQ(JupiterZ)는 재현 불가.
- 예측시장 체결은 오프체인 키퍼라 시뮬레이션 불가 → 페이퍼 엔진이 담당.
- 라이브 체결 상태 `unknown` = 전송 후 결과 미확인(타임아웃 등). **재시도 전에 반드시 대사**(HL: 주문의 결정적 `cloid`로 `orderStatus`, Jupiter: 서명 조회). 4xx/ApiRequestError만 `rejected`.
- 견적 규약: `expectedPrice`는 **수수료 제외** 가격, `feeUsd`는 별도. `price·size + fee ≈ notional`. Jupiter swap `outAmount`는 수수료 차감 후라서 역산한다(PnL 이중 차감 방지).
- 페이퍼 모드에서 buildTx가 실패하면(빈 지갑, 지역 차단) 견적으로 가상 체결하고 `warning`을 남긴다. 라이브 모드는 실패 그대로 반환.
- 예측시장 오더북 배열은 **bid, 오름차순(마지막이 최우선)**. YES 매수 = NO bid에 1−bid로 체결. 실측 확인.
- 예측시장 추정 수수료 = ceilCent(0.07·C·P·(1−P)) (문서 예시 100계약@$0.25→$1.32 재현). `POST /orders`가 되면 응답의 `estimatedTotalFeeUsd` 사용.

## Gotchas

- 이 dev 계정은 HL **unified account** 모드: spot USDC가 그대로 퍼프 증거금. `clearinghouseState`의 accountValue는 0.0으로 보이고 `usdClassTransfer`는 "Action disabled when unified account is active"로 거부된다. 잔고는 `spotClearinghouseState`로 본다. (builder 지갑은 standard 모드여야 함 — 출시 때 별도 계정으로)
- CCTP Solana 소각은 Circle IDL 기준 **18개 계정**(denylist, event_authority, program 포함). Circle 예제의 `.accounts()`만 보면 3개가 빠진다(Anchor가 자동으로 채워 줌).
- HyperCore→Solana: `sendToEvmWithData`의 `destinationRecipient`는 지갑이 아니라 **USDC ATA**. hook으로 ATA 자동 생성. 포워딩 수수료 0.5 USDC가 차감되어 도착.
- Privy 정책은 typed-data 도메인 `name`으로 못 거른다. 그리고 HL 사용자 서명 액션은 `signatureChainId`를 클라이언트가 고를 수 있어서 **chainId 1337만으로는 우회된다**(리뷰 C1). → 메시지 조건으로 primary type `Agent`를 고정. Privy는 types를 **정확히** 비교하는데 HL SDK(viem)는 `EIP712Domain`을 앞에 붙이므로 조건 types에도 넣어야 한다. 실측: chainId 421614/1337 withdraw 모두 policy_violation, 주문은 통과.
- Solana 허용 프로그램(System/Token)만으로는 직접 송금이 가능하다(리뷰 C2) → DENY 규칙(System Transfer/Assign*, Token Transfer/Approve/SetAuthority/CloseAccount) + 서명 전 서버 검사(`assertSolanaTxSafe`). 실측: SOL/SPL 직접 송금 거부, CCTP 소각은 통과.
- 라이브 Jupiter는 Metis 라우트만(`excludeRouters=jupiterz,dflow,okx`) — 다른 라우터 프로그램은 Privy 허용 목록 밖.
- 승인은 바스켓 단위: 견적 실패 레그가 있으면 승인 거부(409 basket_partial), 실행 시 한 레그라도 드리프트/실패면 전체 미제출.
- `@privy-io/node`는 `@solana/kit@5`를 optional peer로 요구 → `.npmrc legacy-peer-deps=true`. 그래서 vitest의 `vite`를 직접 devDependency로 둔다.
- Privy SDK 실제 시그니처: `verifyAccessToken(token)` → `{ user_id }`, solana `signTransaction` → `{ signed_transaction }` (문서와 다름).
- HIP-3 덱(trade.xyz `xyz:`)은 standard 모드 계정에서 **증거금이 메인 덱과 분리**된다. 메인 덱에 USDC가 있어도 xyz 덱은 0 → 주문 실패. `sendAsset`(sourceDex "" → destinationDex "xyz", token `USDC:<spotMeta tokenId>`)로 옮겨야 하고 이건 **메인 지갑 서명**(에이전트/Privy 정책 불가). **결정: 온보딩에서 unified account로 전환**(`userSetAbstraction` unifiedAccount, 사용자 1회 서명, `GET /v1/onboarding`이 서명할 액션을 내려줌). 전환 시 perp USDC가 통합 잔고로 자동 이동. 비통합 계정은 `xyz:` 레그 승인 시 409 onboarding_required. 메인넷 검증: unified 상태에서 송금 없이 xyz:NVDA 0.083@132.2 → 청산 @132.19. 메인넷 검증 2026-11-22: xyz:NVDA $11 롱 0.082@132.59 → 청산 @132.57, 증거금 원복.
- HL BTC 주문 크기는 szDecimals(5)로 **내림** → $10.20는 0.00016 BTC = $9.72로 최소 $10 미달. HL 레그는 최소 $10.4 이상으로 잡을 것(바스켓 승인 단계에서 걸러짐).
- Jupiter 예측시장: 주문 시 USDC→JupUSD로 바꿔 넣고, **매도 대금은 JupUSD로 들어온다**. 주문 상태 값은 문서의 `partiallyfilled`가 아니라 실제로 `partially_filled`. 예측시장 tx는 Jupiter가 공동 서명자(AJoo…)로 미리 서명해 오고 유저 서명만 추가하면 됨(Privy signTransaction이 기존 서명 유지 — 실측).
- HL 테스트넷과 메인넷은 **asset ID가 다르다** (BTC: 메인넷 0, 테스트넷 3). 매번 `meta`/`spotMeta`로 조회.
- HL API 지갑 승인과 서명은 네트워크 간 공유되지 않는다. 메인넷에서 다시 승인.
- Privy 이메일 로그인 지갑은 HL 메인넷/테스트넷 주소가 다를 수 있다 → 테스트넷 스크립트는 로컬 키 지갑 사용.
- Privy 자동 지갑 생성은 Privy 기본 모달 로그인에서만 동작. 커스텀 로그인 UI면 로그인 직후 지갑 생성 함수를 직접 호출.
- Privy 확인 모달은 개발 중 켜 둔다. 나중에 "바스켓 한 번 승인 + 서버 서명"으로 바꿀 때 재검토.
- `mcp.privy.com`은 이름만 같은 다른 회사(이커머스 마케팅). 연결하지 말 것.
- Jupiter xStocks 메인넷 검증(2026-11-22): 라이브 Executor로 $5 TSLAx 매수(metis) 0.01402832@356.07 → 전량 매도 4.988 USDC. 왕복 비용 ≈ $0.012.
- Jupiter Tokens 검색 "TSLAx"는 같은 이름의 가짜 pump 토큰 5개 이상을 돌려준다. `TokenRegistry`가 `isVerified === true`를 강제하고, `assertAssetClassMatchesTags`가 레그의 assetClass와 토큰 태그를 대조한다: equity = `stocks` + (`xstocks`|`ondo`), private = `prestocks`, crypto = stocks/rwa 태그 없음. 프리IPO 토큰을 equity/crypto로 라벨해 비중 상한을 피하는 것도 막는다. Backpack 주식 토큰은 허용 목록 밖. `tokens/v2/tag?query=stocks`는 "Invalid tag" 400.
- Jupiter `/swap/v2/order`는 **실제 메인넷 잔고**를 보고 tx를 만든다(빈 지갑이면 `errorCode`+빈 `transaction`, 견적가는 정상). Surfpool cheatcode 잔고로는 tx가 안 나온다 → Surfpool 실행 테스트는 메인넷 dev 지갑에 소액(USDC 5 + SOL 0.01) 넣거나 Metis `/swap/v1/quote`+`/swap/v1/swap` 사용.
- Surfpool 확인됨: `surfpool start --rpc-url $HELIUS_RPC_URL --no-tui --port 8899`, `surfnet_setAccount`(lamports) / `surfnet_setTokenAccount`(mint, amount) 동작.
- **Kalshi는 legacy (2026-11-28 실측)**: Jupiter가 2026-07부터 Kalshi 신규 매수를 막았다. `POST /prediction/v1/orders` → `400 kalshi_buys_disabled`(지갑·Yes/No·입금 토큰 무관). 매도·정산은 된다. Kalshi 이벤트 일부가 `isActive: true`로 남아 열린 시장처럼 보인다(근거: jup-ag/docs PR #982). 검색은 `provider` 없으면 Polymarket만. 매수 지역 차단은 US·KR·AU(`unsupported_region`, 매수 경로만).
- **Polymarket 직접 실거래 검증 (2026-11-28, 개발 지갑, 암스테르담 서버)**: builder 키로 입금 지갑 생성 → owner 서명 2개(세션·승인, 이 맥에서 개발 키로) → Solana USDC 5를 Polymarket Bridge svm 주소로 → 1~2분 뒤 pUSD 5 → $3 매수 6.93계약 @0.43 체결 → 청산 → 2회 왕복 비용 $0.21(스프레드 포함). 네덜란드에서 API 주문 허용 확인(geoblock API는 blocked라고 답하지만 실제 주문은 됨). 실측으로 고친 것: WALLET-CREATE에 `to`=Deposit Wallet Factory 필수, 최대가·매도 하한은 시장 tick 배수, SDK 응답은 `{ok, orderId, status, makingAmount, takingAmount}`(@polymarket/bindings).
- HL 자체 브릿지 출금(HL→Arbitrum)은 2026-11-28 19:39 KST부터 수 시간 지급이 멈춘 적 있다(우리 7 USDC 대기). 체인 이동은 HL 브릿지 말고 CCTP를 쓴다.
- Jupiter 예측시장 `/positions`는 매도·정산된 포지션도 contracts 0으로 계속 돌려준다 → `positions()`에서 size>0 && !claimed만. Jupiter `/execute` 응답은 `"Success"`만 성공, `"Failed"`만 rejected, 그 외 모양은 unknown(베타 API).
- Jupiter `/order`에 referral 파라미터를 넣으면 JupiterZ 라우팅 일부가 비활성화될 수 있다. 응답 fee 필드로 확인.

## 진행 상황 (2026-11-22)

- 완료: 1 스캐폴딩, 2 HL 어댑터(조회·페이퍼·testnet 주문 코드), 3 Jupiter 스왑, 4 Jupiter 예측시장(조회·페이퍼), 5 페이퍼 엔진(`npm run paper -- <basket.json>`, `npm run paper:pnl`)
- 완료: HL testnet 실주문 왕복 (2026-11-22, API 지갑 서명, BTC $11 롱 체결 → reduce-only 청산, 잔여 포지션 0). 재실행: `HL_NETWORK=testnet ALLOW_LIVE_TRADING=true npx tsx scripts/hl-testnet-smoke.ts`
- 완료(2차): HTTP API(`npm run dev`, 문서 `docs/api.md`), CCTP Solana→HyperCore 소각 빌더(Surfpool 메인넷 포크에서 실제 CCTP v2 프로그램 통과), HyperCore→Solana 출금(테스트넷→devnet 실도착 1.5 USDC), 잔고 배분/리밸런싱 플래너, Privy 서버 서명 + "바스켓 한 번 승인" 라이브 실행(가격 드리프트 1% 가드)
- 완료(3차): 리밸런스 실행기 `POST /v1/funding/rebalance` — Solana→HyperCore는 서버 서명(위임 지갑)+입금 대기, HyperCore→Solana는 사용자 서명 액션 반환. 사용자당 1개 동시 실행. 입금 확인은 **잔고 차이가 아니라 Iris(서명으로 조회, forwardState COMPLETE)** — 잔고는 PnL·동시 거래로 움직인다. Solana tx 착지 확인(blockhash 만료=dropped), 확정 후 미완료 전송이 있으면 10분간 재전송 차단(in_flight). Iris는 Solana base58 서명으로 조회됨(실측), Circle은 maxFee를 사실상 전부 가져간다(feeExecuted=maxFee). 메인넷 검증: 5 USDC → 16.4초 만에 4.7516 입금(수수료 ≈ $0.248, Circle이 maxFee를 거의 다 가져감).
- 완료(4차): Postgres 영속화(원장·승인·리밸런스 락/진행중) + Railway 배포(싱가포르 → 2026-11-28 암스테르담 EU West로 이전: Polymarket은 싱가포르에서 API 신규 주문도 차단). https://api-production-a89525e1.up.railway.app · 문서 `docs/deploy.md`. 서버에서 확인: egress SG, 예측시장 주문 빌드가 지역 차단을 통과(INSUFFICIENT_FUNDS만). 서버엔 dev 개인키 없음, 기본 paper/라이브 off.
- 완료(5차): 데모 프론트 `demo/` → https://demo-production-a6587988.up.railway.app (Privy 로그인 → 프리셋 바스켓 → 견적 → 페이퍼 → 포지션/PnL, 펀딩 플랜, 온보딩). 브라우저로 Privy 테스트 계정 로그인 후 전 과정 확인. 데모로 버그 발견·수정: 싱가포르에선 예측시장 POST /orders가 지역 차단 대신 INSUFFICIENT_FUNDS → 페이퍼 견적은 오더북 추정으로 폴백.
- 완료(6차): 온보딩 플로우(결정: unified + 첫 입금 $10). HL은 입금 전 모든 액션 거부(실측) → 단계: 서명 위임 → Solana 충전 → $10 입금(CCTP, 서버 서명) → unified 서명 1회 → ready. `GET /v1/onboarding`, `POST /v1/onboarding/deposit`, HL 레그 승인은 ready 필요. 데모에서 Privy addSigners 위임 실측 성공(서버가 delegated 인식).
- Polymarket(예측시장) Railway 실측 2026-11-22: POST /orders HTTP 200, 미서명 create_order tx 생성(8.85계약 @0.55, 비용 $4.9965, 수수료 $0.119). ⚠ Jupiter는 owner의 **USDC ATA** 잔고만 본다(비-ATA 계정의 USDC는 0으로 취급) → 유저 USDC는 ATA에 있어야 함.
- ✅ 실제 유저 지갑 라이브 E2E (2026-11-22, current user 테스트 계정, Privy 서버 서명): $17.5 바스켓 → HL BTC 0.00017@60761 filled · Jupiter TSLAx 0.0039@358.62 filled · Polymarket YES 18.25계약@0.298 filled(키퍼) → "Close all"로 전부 청산(예측시장 매도는 비동기 체결, 대금은 JupUSD로 지급 → 두 번째 close-all이 USDC로 환전). 왕복 비용 ≈ $0.32 + SOL 0.003. 서버 다시 paper.
- 대기(사람 승인 필요): 메인넷 스모크 `I_UNDERSTAND_MAINNET=yes HL_NETWORK=mainnet ALLOW_LIVE_TRADING=true npx tsx scripts/mainnet-smoke.ts [--cctp 5]`
- 완료(7차): 예측시장 실주문 submit(`POST /prediction/v1/execute` → orders/status 폴링), 전체 청산 `POST /v1/positions/close`(HL reduce-only, Jupiter 검증 토큰 전부 매도, 예측시장 매도 후 JupUSD→USDC 자동 환전, 레일별 실패 격리, 사용자당 1개 동시 실행), HL 최소 주문 lot 보정(≤10%), `ALLOW_ONBOARDING_DEPOSITS`. 프론트 가이드 `docs/frontend-guide.md`.
- 완료(8차, 2026-11-28): 예측시장 라우터(rail `prediction`) + Polymarket·Limitless·Opinion 조회 클라이언트, 후보 API, 에이전트 연동(LLM이 베뉴까지 고름), 여러 체인 자금 계획, Polymarket 직접 실거래 경로(입금 지갑·세션 키·온보딩 API), Limitless 실거래 경로(파트너 API·Privy 정책), 서버 암스테르담 이전.
- 미구현: Jupiter 스왑 Surfpool 실행, Polygon/Base 자금 이체 실행, Limitless 포지션·전체 청산, 예측시장 실거래 스모크(외부 계정 필요)

## 다음 작업 순서

1. 레포 스캐폴딩: 레일 어댑터 인터페이스, 바스켓 레그·견적 타입
2. Hyperliquid 어댑터: 조회(메인 + xyz 덱스) → 테스트넷 주문 → builder fee·API 지갑 승인 흐름
3. Jupiter 스왑 어댑터: 견적 → Surfpool에서 서명·실행 → 통합자 수수료
4. Jupiter 예측시장 어댑터: 조회 → 주문 tx 생성 → 포지션 조회
5. 페이퍼 엔진: 세 어댑터의 quote를 묶어 가상 체결·손익 추적
6. 자금 라우팅: 두 레일 잔고 배분 + CCTP 리밸런싱
7. Privy 서버 서명 + 정책 → "바스켓 한 번 승인" 흐름
8. 소액 메인넷 스모크 테스트

## 참고 링크

- Hyperliquid builder codes: https://hyperliquid.gitbook.io/hyperliquid-docs/trading/builder-codes
- Hyperliquid 테스트넷 faucet: https://hyperliquid.gitbook.io/hyperliquid-docs/onboarding/testnet-faucet
- Jupiter 개발 문서 색인: https://developers.jup.ag/docs/llms.txt
- Jupiter Prediction API 가이드: https://developers.jup.ag/docs/guides/how-to-build-a-prediction-market-app-on-solana
- Jupiter Swap V2 order/execute: https://developers.jup.ag/docs/swap/order-and-execute
- Privy 문서 색인: https://docs.privy.io/llms.txt
- Privy 서버 서명자: https://docs.privy.io/recipes/wallets/user-and-server-signers
- Privy Hyperliquid builder codes 예제: https://docs.privy.io/recipes/hyperliquid/builder-codes
- Surfpool (Chainstack 가이드): https://docs.chainstack.com/docs/solana-surfpool
- Alchemy HyperCore 스트리밍: https://www.alchemy.com/blog/hypercore-is-live
