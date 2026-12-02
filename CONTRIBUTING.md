# 함께 일하는 방법

기획 문서와 주간 회의록은 [Agentic-AdFi 저장소](https://github.com/soarewee/Agentic-AdFi)에 있다. 이 저장소에는 Monktrader 앱의 코드만 둔다.

## 작업 방식

- `main`에 바로 커밋한다. 평소 작업에는 브랜치와 PR을 쓰지 않는다.
- 시작하기 전과 `git push` 전에 `git pull --rebase`를 한다. `main`에 강제 푸시는 하지 않는다.
- 커밋은 수정한 횟수가 아니라 하려던 일 하나에 하나다. 같은 자리에서 이어 고친 것은 푸시 전에 그 커밋에 합친다.
- 다른 사람이 쓰는 부분을 크게 바꾸는 작업(백엔드 요청·응답 형식, 에이전트 API)은 `wip/<이름>-<주제>` 브랜치에서 하고 주간 회의에서 합친다.
- `.env`, API 키, Privy 토큰, 개인 키는 커밋하지 않는다.

## 커밋 메시지

```
<type>(<scope>): <subject>

Why: 무엇이 부족했고 왜 바꿨는지 (필수)
Notes: 생각, 고려한 대안, 취향에 따른 판단 (선택)
Open: 주간 회의에서 이야기하고 싶은 질문 (선택, 여러 개면 줄마다 Open:)
```

```
feat(agent): pick prediction markets from the listed ones only

Why: 모델이 없는 시장을 지어내서 견적 단계에서 레그가 사라졌다.
Notes: 검색으로 나온 시장 목록을 모델에게 주고 그 안에서만 고르게 했다.
```

| 부분 | 규칙 | 자동 검사 |
| --- | --- | --- |
| 첫 줄 | `type(scope): subject`, 영어, 72자 이하, 마침표 없음 | O |
| `Why:` | 반드시 있음. 한두 문장. 한국어 가능 | O |
| `Notes:`, `Open:` | 선택. 한국어 가능 | X |

에이전트와 함께 작업했으면 맨 끝에 `Co-Authored-By:` 줄을 남겨도 된다. 커밋 작성자는 항상 사람 본인이다.
`pnpm install`을 한 번 하면 커밋 메시지 검사 훅이 걸린다.

### type

`feat` 새 기능, `fix` 버그 수정이나 빠진 것 채우기, `docs` 문서, `refactor` 동작이 같은 구조 변경, `test` 테스트,
`perf` 성능, `build` 빌드와 패키지 설정, `ci` CI, `chore` 그 밖의 잡일, `revert` 되돌리기.

### scope

선택이다. 여러 영역에 걸치면 생략한다.

| scope | 영역 |
| --- | --- |
| `agent` | `apps/agent/` (에이전트와 광고 로직) |
| `backend` | `apps/backend/` (금융 백엔드) |
| `web` | `apps/web/` (웹 앱) |
| `docs` | README와 그 밖의 문서 |
| `deps` | 의존성 버전 |
| `repo` | 루트 설정, 워크스페이스, 훅, 스크립트 |
