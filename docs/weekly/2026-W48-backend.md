# 2026-W48 금융 백엔드 (11/23–11/29, moyed)

위클리 싱크에서 이 문서를 같이 보면 된다. 1번은 발표용(5분), 2~4번은 팀별로 할 일, 5번은 회의에서 정할 것.
엔드포인트 상세는 [`apps/backend/docs/api.md`](../../apps/backend/docs/api.md), 화면 흐름은
[`apps/backend/docs/frontend-guide.md`](../../apps/backend/docs/frontend-guide.md), 결정 근거는
[`apps/backend/CLAUDE.md`](../../apps/backend/CLAUDE.md)에 있다.

## 1. 이번 주에 추가한 것 (발표용)

한 줄 요약: **예측시장을 여러 베뉴로 넓혔고(Polymarket 직접 실거래 확인), 우리가 파는 상품 전체를 DB로 만들었다.**

| 무엇 | 왜 | 상태 |
| --- | --- | --- |
| 백엔드를 모노레포로 이전 (`apps/backend`, PR #1) | 에이전트·웹과 한 저장소에서 계약을 맞추려고 | 완료 |
| **예측시장 라우터** (rail `prediction`, PR #3) | 한 베뉴(Jupiter)에 묶여 있었다. 여러 베뉴 시장을 모아 보여 주고, 같은 시장이면 더 싼 곳으로 보낸다 | 완료 |
| ├ Polymarket 직접 연결 | Jupiter는 Polymarket 공식 수수료의 1.5~9배를 받고(실측) 우리 수수료 수단이 없다. 직접 붙이면 builder 수수료 10bps | **실거래 확인** ($3 매수→청산 2회, 왕복 비용 $0.21) |
| ├ Limitless | 광고 파트너 후보. 유저 본인 지갑으로 체결 | 코드 완료, **파트너 토큰 대기** |
| ├ Opinion | 시장 비교용만 (약관이 싱가포르·EU·영국·한국 금지라 체결 안 함) | 검색만 |
| └ Kalshi | Jupiter가 7월부터 Kalshi 매수를 막음(실측 `kalshi_buys_disabled`). 다른 비수탁 경로 없음 | **제외** (PR #2 되돌림) |
| Polymarket 온보딩 서명을 Hyperliquid 서명과 한 번에 | 유저가 서명 팝업을 여러 번 보지 않게 | 완료 |
| Solana → Polymarket 자동 입금 (CCTP) | 유저 돈은 Solana 한 곳에 두고 필요한 체인으로만 보낸다 | **실거래 확인** (2.68 USDC → 14초 만에 Polygon 도착 → 1~2분 뒤 pUSD) |
| 서버를 싱가포르 → 암스테르담으로 이전 | Polymarket이 싱가포르에서 API 주문을 막는다 | 완료 (네덜란드에서 주문 되는 것 실측) |
| HIP-3 Paragon(`para:`) 추가 | Hyperliquid의 다른 HIP-3 거래소 10곳을 다시 봤더니 살아 있는 USDC 거래소는 이것뿐. trade.xyz에 없는 중소형주 21종목(MELI·COHR·SMCI 등), 미국채 금리 | 페이퍼 견적 확인 |
| **상품 카탈로그 DB** (PR #4) | 에이전트가 레그를 고를 때, 그리고 LLM 파인튜닝 데이터를 만들 때 "우리가 파는 것 중에서 고르기"의 메뉴 | 완료, 서버에서 싱크 중 |

카탈로그 숫자 (서버 첫 싱크, 11/28): Hyperliquid 354 · Jupiter 검증 토큰 3,690 · Polymarket 열린 시장 154,180
(거래량 $10k 이상이면서 마감 전인 시장은 약 5,600) · Limitless 247. 에이전트 메뉴 332종목(주식 128, 크립토 186, 원자재 9,
비상장 3, 그 밖에 FX 3·금리 3은 카탈로그에만). 하루 1번 + 필요할 때 싱크.

## 2. 프론트엔드 팀(혜성, 성우)이 할 일

순서대로. 1~3은 예측시장 실거래에 꼭 필요하고, 4는 선택.

1. **바스켓의 예측시장 레그 모양이 바뀌었다.** 새 레그는 `rail: "prediction"` + `venue: "polymarket" | "limitless"` +
   `productId`(Polymarket = conditionId, Limitless = slug) + `outcome`. 바스켓은 에이전트가 만들어 주니 그대로 넘기면 되고,
   화면에는 `venue`(어느 거래소에서 사는지)를 보여 주자. 예전 `jupiter-prediction`(`POLY-…`)은 예비 경로로만 남아 있다.
   → [frontend-guide](../../apps/backend/docs/frontend-guide.md) 4장
2. **온보딩 화면에 Polymarket 서명 2개를 붙인다.** `GET /v1/onboarding` 응답에 `polymarket` 묶음이 오면, Hyperliquid
   unified 서명을 받을 때 같이 `eth_signTypedData_v4`로 서명해서 `POST /v1/onboarding/polymarket`로 한 번에 보낸다.
   서명은 반드시 **우리 앱 안에서** 유저가 한다(Polymarket 사이트에 갈 필요 없음, 서버는 출금 서명을 절대 안 함).
   → [frontend-guide](../../apps/backend/docs/frontend-guide.md) 6-1장
3. **Polymarket 입금 버튼.** `POST /v1/funding/polymarket {amountUsd}` — 유저의 Solana USDC를 Polymarket 지갑으로 보낸다
   (서버 서명, 1~2분). 수수료 빼고 약 $2.6 미만이면 `409 funding_refused`. 예측시장 레그 승인에서
   `409 onboarding_required`가 오면 온보딩 화면으로 보낸다.
4. (선택) **상품 둘러보기 화면**이 필요하면 `GET /v1/catalog/products?tickers=…&kind=company`,
   `GET /v1/catalog/predictions?q=…&tags=sports`를 쓴다. 로그인 없이 되고 가격은 없다(가격은 견적에서).
5. 서버 주소는 그대로, 위치만 암스테르담. 프론트에서 Jupiter·Polymarket을 **직접 호출하지 말 것**(한국·미국 IP는 막힌다).
6. Limitless 온보딩(`GET/POST /v1/limitless/onboarding`)은 파트너 토큰이 오면 켠다. 지금은 화면만 준비해 둬도 된다.

## 3. 에이전트·LLM 팀(석희)이 할 일

1. **레그 후보는 이제 백엔드 카탈로그에서 온다.** `apps/agent`의 `backendCatalog`가 `/v1/catalog/listed`,
   `/v1/catalog/products`를 읽고, 백엔드가 죽거나 비면 예전처럼 베뉴를 직접 읽는다(이미 연결해서 머지함). 같은 기초자산은
   `entityKey`로 묶여 있고(`xyz:NVDA`·`io:NVDA`·NVDAx·NVDAon → NVDA) 유동성 깊은 순으로 온다.
2. **예측시장은 여러 베뉴에서 고른다.** `GET /v1/prediction/candidates?q=…`가 Polymarket·Limitless 후보를 실시간 호가와 함께
   주고, 같은 질문은 `matchKeys`로 묶인다. 에이전트가 **승인 전에** 시장과 베뉴를 고른다(같은 질문이면 싼 쪽). 승인 뒤에
   백엔드는 다시 고르지 않는다. 스폰서 베뉴는 최선 체결보다 비싸면 견적에서 거절된다(허용 폭 0%).
3. **파인튜닝 데이터는 카탈로그 스냅샷으로 만든다.** `GET /v1/catalog/snapshot?at=<날짜>`가 그 시점에 실제로 팔던 상품·시장을
   준다(운영자 토큰 필요, moyed에게 요청). 원칙: **상품 ID나 개별 시장을 모델 가중치에 외우게 하지 말 것.** 예측시장은
   몇 주면 닫혀서 외운 모델은 없는 상품을 고른다. 모델에는 "후보 목록을 받아서 고르는 법"을 가르치고, 목록은 실행할 때
   카탈로그에서 넣는다. 학습 예시도 "그날의 스냅샷 + 정답 선택" 형태로 만들면 실행할 때와 모양이 같다.
4. 카탈로그에는 HIP-3 **FX(`xyz:EUR` 등)·미국채 금리(`para:10Y` 등)**가 있지만 에이전트 자산군에 없어서 메뉴에서 뺐다.
   쓰려면 에이전트의 `research.ts` 종류와 바스켓 `assetClass`를 늘려야 한다 → 5번에서 결정.
5. AdFi Decision Record에는 예측시장 라우터 레일이 없다. 스폰서 예측시장 레그(Limitless 등)를 기록하려면 Agentic-AdFi 형식을
   먼저 바꾸고 `apps/agent/src/ads/adfi.ts`로 다시 복사해야 한다.

## 4. 사람이 해야 할 일 (moyed 외)

- **Limitless 파트너 토큰**: 신청해 둠, 오면 서버 변수에 넣고 Privy 정책 갱신(승인 필요) 후 Limitless 실거래 켬.
- **Polymarket builder 키 재발급**: 이번 주에 채팅으로 붙여 넣은 적이 있으니 한 번 돌려 두자.
- 출시 전: Hyperliquid builder 지갑(회사 지갑, 100 USDC), Jupiter referral 계정.

## 5. 회의에서 정할 것

1. **Polymarket을 직접 연결로 갈지, Jupiter 경로로 갈지.** 직접: 수수료 낮고 builder 수수료(10bps) 받음, 대신 온보딩 서명 2개 +
   Polygon 입금이 필요. Jupiter: 온보딩이 없고 Solana에서 바로, 대신 비싸고 우리 수수료 없음. 둘 다 코드는 있다.
2. **카탈로그 스키마 확인.** 팀 표상 "상품 카탈로그"는 베뉴/광고 담당이라 계약으로 한 번 봐 주면 좋겠다
   ([api.md의 Product catalog](../../apps/backend/docs/api.md)).
3. **에이전트가 FX·금리 레그를 쓸지.** 쓰면 "달러 약세", "금리 인하" 같은 테이크를 바로 표현할 수 있다.
4. **스포츠·게임 예측시장을 화면에 노출할지.** 카탈로그엔 다 넣었다(Polymarket 시장의 큰 몫). 에이전트·화면에서 거를지는
   제품 결정.
5. Paragon처럼 운영사가 작은 HIP-3 거래소를 늘리는 기준(운영사가 오라클·거래 중단 권한을 가진다).

## 에이전트 쪽 답 (12/3, 석희)

3절과 5절에서 에이전트가 맡은 것에 대한 답이다.

| 항목 | 답 |
| --- | --- |
| 3-1, 3-2 카탈로그와 여러 베뉴 후보 | 쓰고 있다. 바스켓 레그에 `venue`가 빠지던 것(`d89805f`)과, 하루 거래량이 모자라도 호가가 깊은 시장을 버리던 것(`882db79`)을 고쳤다 |
| 3-3 파인튜닝 데이터 | 하지 않는다. 모델은 `deepseek/deepseek-v4.1-flash`를 그대로 쓰기로 했다(석희, 12/3). 상품 ID를 모델에 외우게 하지 않는다는 원칙은 지금 구조가 지킨다 |
| 3-4, 5-3 환율과 금리 레그 | 넣었다. 아래 "환율과 금리 레그" |
| 3-5 결정 기록의 예측시장 레일 | 하지 않는다. 12/2 회의에서 초기 버전에 x300 정산을 넣지 않기로 했다 |
| 5-2 카탈로그 스키마 | 봤다. 아래 "카탈로그 스키마에 대해" |
| 5-4 스포츠 예측시장 | 사용자의 한 줄이 그것에 대한 것일 때만 고른다. "맨유 강등에 베팅"이 Polymarket의 강등 시장을 고르는 것을 확인했다 |

### 환율과 금리 레그

- 바스켓 레그의 `assetClass`에 `fx`와 `rates`를 더했다(백엔드 스키마, 에이전트, 웹 타입). 카탈로그 조회에는 `kind=macro`를 더했다. 환율과 금리 선물만 답하고 현물은 없다.
- **백엔드를 배포해야 켜진다.** 에이전트는 백엔드가 `kind=macro`를 아는지 한 번 물어보고, 모르면(지금 배포된 서버) 환율과 금리를 메뉴에서 뺀다. 옛 서버가 거절할 레그를 바스켓에 넣지 않으려는 것이다. 배포는 moyed가 한다.
- **`xyz:JPY`는 방향이 반대다.** EUR(1.08)과 GBP(1.30)는 그 통화의 달러 값이지만 JPY는 160 근처에서 거래되는 달러/엔이다. "JPY 매수"는 엔 약세에 거는 것이다. 에이전트에 통화별 표(`FX_PAIRS`)를 두어 모델에게 쌍과 방향을 보여 주고, 레그 이름도 "USD/JPY perp"로 낸다. 표에 없는 통화 선물은 메뉴에 올리지 않는다.
- 금리 선물(`para:2Y`, `10Y`, `30Y`)은 수익률 자체가 값이다(10Y가 5.08). 금리 인하를 본다면 숏이라고 모델에게 적어 주었다.
- 실제 모델로는 카탈로그를 베뉴에서 직접 읽어 확인했다. "달러가 유로와 엔에 대해 무너진다"에서 EUR/USD 매수 레그가 나왔다. USD/JPY 숏 레그가 나오는 것은 보지 못했다. 백엔드 견적은 배포 전이라 돌려 보지 못했다.

### 카탈로그 스키마에 대해

쓰는 데 막히는 것은 없다. 에이전트 쪽에서 본 것 다섯 가지다.

1. **통화 선물이 무엇의 값인지가 없다.** 위의 JPY 문제다. 지금은 에이전트의 표로 막았다. 카탈로그 상품에 쌍(`EUR/USD`, `USD/JPY`)을 실을 수 있으면 표를 없앨 수 있다. Hyperliquid 응답에 그 정보가 있는지는 확인하지 않았다.
2. **`/v1/catalog/listed`가 선물만 준다.** 선물이 없고 솔라나 현물만 있는 종목은 메뉴에 오르지 않는다. 솔라나만 쓰는 해커톤 저장소에서는 메뉴가 33종목이다. 현물만 있는 종목도 "매수만 가능"으로 올릴 수 있으면 좋겠다.
3. **금 펀드 토큰(GLDx)의 `assetClass`가 `equity`다.** 스왑 레일이 토큰 태그와 맞춰 보기 때문인 것은 안다. 다만 웹의 자산군 비중에서 금이 주식으로 잡힌다. 무엇에 노출되는지를 따로 실을지 본다.
4. **상품마다 최소 주문 금액이 없다.** 에이전트가 레일별 값을 따로 들고 있다(`VENUE_MIN_USD`). 백엔드 값이 바뀌면 어긋난다.
5. **거래량 이름이 둘이다.** 카탈로그 시장은 `volumeUsd`, 후보는 `volume24hUsd`다. 같은 값이면 이름을 맞추면 좋겠다.

## 아직 안 된 것

- Base(Limitless) 자금 이체 실행, Limitless 포지션 조회·전체 청산
- `io:`·`para:` 라이브 체결 미검증(페이퍼 견적만)
- 카탈로그 공개 엔드포인트에 호출 횟수 제한 없음

## 프론트 연동하면서 본 백엔드 이슈 (12/2, 혜성)

✅ 고침 · ⏳ 아직. 어떻게 고쳤는지는 아래 "고친 기록"에 있다.

1. ✅ **마감일 지난 Polymarket 시장이 후보·견적에 나온다.** `rails/prediction/venues/polymarket.ts`의 검색과 견적이
   `closed`/`active`만 보고 `endDate`는 안 본다. 카탈로그처럼 `endDate ≥ 지금+1시간`으로 거르면 된다. (웹 데모 에이전트는
   24시간 안에 마감하는 시장을 건너뛰는 식으로 피해 가고 있다.)
2. ✅ **`POST /v1/funding/polymarket`이 모든 오류를 `409 funding_refused`로 바꾼다.** burn을 보낸 뒤에 난 오류도 "거절"로
   보여서, 유저가 다시 누르면 두 번 보낼 수 있다. 보낸 뒤 오류는 `pending` + signature로 돌려주자.
3. ✅ **`GET /v1/prediction/candidates`에도 호출 횟수 제한이 없다.** 로그인 없이 열려 있고 호출마다 거래소 여러 곳을 불러서
   서버 IP가 막힐 수 있다. IP별 제한이나 짧은 캐시가 필요하다.
4. ✅ (경미) 후보 `limit`이 거래소마다 `limit×4`로 적용된다. 서버를 재시작하면 sponsored best-execution 정보가 사라진다.
   Limitless를 켜기 전에 보면 된다.
5. ⏳ (제안) `POST /v1/baskets/approve`에도 `/quote`처럼 `totals`가 있으면 좋겠다. 웹은 지금 레그에서 합산한다.


### 고친 기록 (12/2, moyed)

다음에 같은 곳을 고칠 때 보라고 남긴다. 커밋 메시지에 이유가 더 자세히 있다(`git show <커밋>`).
전부 배포 서버(암스테르담)에서 확인했다.

| # | 원인 | 어떻게 고쳤나 | 커밋 | 확인 |
| --- | --- | --- | --- | --- |
| 1 | Gamma는 `endDate`가 지나도 결과가 나올 때까지 시장을 `active`로 둔다. 검색·견적이 `closed`/`active`만 봤다 | `polymarket.ts`: 마감까지 1시간 안 남은 시장을 검색에서 빼고 견적은 거절(카탈로그와 같은 기준). 이미 가진 포지션의 시세 조회(`markPrice`)는 막지 않는다 | `d550bb1` | 후보 84개 중 마감 지난 것 0 |
| 2 | API가 `fundPolymarket`의 모든 예외를 409로 바꿨다. 보낸 뒤(타임아웃, 상태 조회 실패)도 예외였다 | `toPolymarket.ts`: 서명한 tx의 id를 보내기 전에 계산해 둔다. RPC가 브로드캐스트 전에 거절한 경우만 예외(=409, 다시 시도 가능), 그 뒤는 전부 `200 pending` + signature. 웹은 pending이면 다시 보내기 버튼을 숨긴다 | `d550bb1` | 테스트(타임아웃, 상태 조회 실패, 시뮬레이션 실패) |
| 3 | 로그인 없는 공개 API가 호출마다 거래소 API를 여러 번 부른다 | `api/rateLimit.ts`: 같은 검색어는 30초 캐시, IP당 분당 30회(`429 rate_limited` + `Retry-After`). IP는 Railway의 `X-Real-IP`, 없으면 `X-Forwarded-For` 마지막 값(클라이언트가 위조할 수 없는 쪽). 인스턴스 메모리 기준 | `d550bb1` | 31번째 호출 429, 같은 때 다른 IP는 200 |
| 4a | Polymarket 검색이 이벤트 단위라 이벤트 하나에 시장이 수십 개 붙어 온다. `limit×4`로 잘랐다 | `limit` = 거래소당 최대 개수. 이벤트마다 거래량 큰 시장부터 돌아가며 채워서, 이벤트 하나가 자리를 다 차지하지 않게 했다 | `2b66727` | `limit=5` → 21개였던 것이 5개, 서로 다른 이벤트 5개 |
| 4b | 같은 시장 매칭 정보(`seen`)가 메모리에만 있어 재시작하면 빈다. 그때 스폰서 레그를 검사 없이 통과시켰다 | `router.ts`: 매칭 정보가 없고 다른 실행 가능 거래소가 있으면 거절(후보를 다시 검색하면 풀림). 실행 가능한 거래소가 하나뿐이면 비교할 대상이 없어 통과 | `2b66727` | 테스트 |
| 4c | Limitless는 파트너 토큰 없이는 실거래가 안 되는데 후보에 `executable: true`로 나왔다 | **Limitless는 한동안 안 온다고 보고** 파트너 토큰(`LIMITLESS_TOKEN_ID`/`_SECRET`)이 서버에 있을 때만 실행 가능, 없으면 Opinion처럼 검색 전용(후보 기본 응답에서 빠지고 견적 거절). 토큰을 넣으면 코드 수정 없이 켜진다 | `2b66727` | `includeSearchOnly=true`에서만 `limitless, executable: false` |
| W | Wallet 첫 화면 10초 넘게. ① 백엔드: HL 포지션을 dex 11곳(도쿄)에 하나씩 차례로 물었다(암스테르담에서 한 번에 약 250ms). ② 웹: Privy가 지갑을 불러올 때마다 `useAuth()` 값이 새로 만들어져 `[auth]`에 걸린 effect가 다시 돌았다 | ① `hyperliquid/adapter.ts`: dex 11곳을 동시에 조회(dex 목록은 그대로). ② `web/src/lib/auth.tsx`: `getToken`을 고정하고 `walletsReady`를 추가. 지갑에 걸린 불러오기는 지갑 로드가 끝난 뒤 1번, 새 지갑이 생기면 1번 더 | `c64acb5`, PR #5 | `/v1/live/positions` 4초 → 1.0~1.5초. 웹 요청 onboarding 5번→1번, positions 3번→1번 |

**웹에서 같은 패턴을 쓸 때:** 데이터를 불러오는 effect를 `[auth]` 전체에 걸지 말 것. `auth.getToken`(고정)과 실제로
바뀌어야 하는 값(`authenticated`, `walletsReady`, `evmAddress`)에만 건다.

**배포 메모:** `railway up -s api`가 이제 저장소 루트를 올려서 실패한다. `apps/backend`에서
`railway up . --path-as-root -s api --ci`로 배포한다([`deploy.md`](../../apps/backend/docs/deploy.md)).
