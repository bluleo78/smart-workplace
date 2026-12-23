# 풀테스트와 green 브랜치 — `pnpm test:green`

머지가 쌓인 main 을 한 번에 전체 검사하고, 통과한 커밋으로 `green` 브랜치를 옮기는 절차에서 쓰는 명령과 규칙입니다(WP-2003, 명령을 스크립트로 뗌 — WP-2708). 개발자는 push 게이트 없이(`--no-verify`) 올리고 검토자가 받는 대로 머지하므로 main 은 머지 뒤 깨져 있을 수 있고, 이 풀테스트가 그것을 잡습니다. 개발은 `origin/green` 에서 브랜치를 따고, 릴리스는 green 이 가리키는 커밋에 태그를 찍습니다.

## 명령

green 워크트리(main 의 정한 커밋에 detach 한 작업 폴더, 예: `.claude/worktrees/green`)에서 돌립니다. 띄우기 전에 `git fetch origin` 으로 `origin/green` 을 새로 받습니다.

```sh
pnpm install                                            # 새 워크트리라면 — 전체 설치(--filter 로 일부만 설치하면 노트 협업 E2E 가 대량으로 깨진다)
pnpm --filter @smart-workplace/mcp-tools-shared build   # dist 는 git 무시라 새 워크트리에 없다 — web·mcp·ai-agent 가 이 dist 를 읽는다
pnpm test:green
```

`pnpm test:green` 은 `scripts/husky/green-regression.sh` 를 부르고, 그것이 아래 세 환경변수를 **이미 설정된 값이 없을 때만** 세워 `scripts/husky/full-regression.sh`(`pnpm test:full`)를 실행합니다. 인자는 그대로 넘깁니다. 풀어 쓰면 다음과 같습니다.

```sh
FULL_REGRESSION_BASE=origin/green FULL_REGRESSION_CI_VITEST=1 FULL_REGRESSION_KEEP_GOING=1 pnpm test:full
```

- 이미지 입력 타입 검사 → 패키지 테스트(`mcp-tools-shared` build 뒤 `pnpm test:packages`) → web E2E 전체(preview) → web vitest(e2e 타입 검사 포함) → admin E2E → api gradle 전체를 돌리고(`FULL_REGRESSION_CI_VITEST` 가 없으면 web vitest 가 E2E 앞), `test:full` 은 저장소 전역 락을 잡습니다(다른 게이트가 돌고 있으면 기다림 — 락 파일을 지우거나 그 프로세스를 끝내지 않는다).
- **한 단계가 실패해도 끝까지 돕니다**(`FULL_REGRESSION_KEEP_GOING=1`, WP-3272). 실패는 끝의 「실패한 단계」 줄에 모이고 종료 코드는 첫 실패의 것이며, 실패가 하나라도 있으면 「검증 완료」로 기록하지 않습니다. 첫 실패에서 멈추려면 `FULL_REGRESSION_KEEP_GOING=0 pnpm test:green`. `pnpm test:full`·pre-push 는 첫 실패에서 멈춥니다.
- 락을 기다리는 게이트는 로그에 `[test-lock] 다른 세션이 테스트 게이트 실행 중 — 대기합니다` 만 있고, 잡으면 `[test-lock] 락 획득 — 게이트 실행` 이 찍힙니다.
- 통과하면 그 커밋의 트리를 「검증 완료」로 기록하므로, 커밋한 상태에서 돌려야 합니다. 같은 트리(스쿼시·`--no-ff` 머지 결과가 같을 때)를 push 할 때 pre-push 가 회귀를 다시 돌지 않습니다.
- 병렬·부하에서만 깨지는 테스트는 제외하지 말고 원인을 고칩니다(시간 단언·실시간 데드라인을 없애 결정적으로).
- 나머지 `FULL_REGRESSION_*` 환경변수(`FULL_REGRESSION_SCOPE`·`FULL_REGRESSION_STAGES_FILE`·`FULL_REGRESSION_CI_VITEST_WAIT` 등)는 `scripts/husky/full-regression.sh` 머리 주석에 있습니다.

## 범위는 green 뒤 바뀐 앱만

green 은 이미 전체를 통과한 커밋이라 `origin/green` 과 갈라진 뒤 바뀐 코드 파일로 범위를 고릅니다(`scripts/husky/gate-scope.sh`).

- `apps/workplace-web` 만 바뀜 → 이미지 타입 검사·web vitest·web E2E
- `apps/workplace-admin` 만 바뀜 → 이미지 타입 검사·패키지 테스트·admin E2E
- 두 앱만 바뀜 → gradle 만 건너뜀
- api·`packages/`·`scripts/`·lockfile·루트 설정·`plugins/` 가 하나라도 있거나 판정할 수 없으면 전체
- 문서만 바뀜 → 돌 단계 없이 통과

공유 패키지와 mcp·ai-agent·collab·agent-runner·admin 의 vitest 는 풀테스트의 패키지 테스트 단계(`packages`, WP-3333), PR 의 CI `verify`(WP-3274), main push 의 `package-tests`(아래 「main 커밋별 패키지 테스트 결과」)가 `pnpm test:packages` 로 돕니다. 풀테스트는 낡은 `dist` 가 깨짐을 가리지 않게 `mcp-tools-shared` 를 먼저 빌드하고, 빌드가 실패하면 그 단계를 실패로 끝냅니다. web 만 바뀐 회차에는 돌지 않습니다 — 대상에 web 앱이 없어 결과가 바뀌지 않습니다(의존성 변경까지 본 까닭은 `scripts/husky/stage-record.sh`).

출력 첫 줄 `[full-regression] 범위: …` 에 고른 범위가 찍힙니다. 전체를 강제하려면 `FULL_REGRESSION_SCOPE=full pnpm test:green`.

## main 커밋별 패키지 테스트 결과 (WP-3333)

main 에 push 할 때마다 `.github/workflows/package-tests.yml` 이 `pnpm test:packages` 를 돕니다. 어느 머지가 패키지 테스트를 깨뜨렸는지는 여기서 찾습니다.

- **보는 곳**: GitHub Actions 의 `package-tests` 워크플로우(실행 이름 `package tests <40자 sha>`) 또는 커밋의 검사 표시.
- **남는 단위**: push 한 번에 하나입니다. 여러 커밋을 한 번에 push 하면 맨 끝 커밋에만 남습니다. concurrency 묶음이 없어 다음 push 에 밀려 취소되지 않습니다.
- **웹 vitest·lint 는 커밋마다 남기지 않습니다.** main CI(`ci.yml`)는 한 번에 30분 가까이 걸리고 main push 가 한 묶음이라, 기다리던 실행은 새 push 에 밀려 취소됩니다. 몇 분이면 끝나는 패키지 테스트만 떼었습니다. 대신 보는 곳은 다음과 같습니다.
  - 웹 vitest: 풀테스트가 띄우는 4개로 나눈 실행(아래 절). 특정 커밋은 손으로 띄웁니다(아래 「띄울 권한과 손으로 띄우기」).
  - lint: PR 의 CI `verify` 와, 취소되지 않고 끝난 main CI 실행. 풀테스트에는 lint 단계가 없습니다.

## web vitest 는 GitHub Actions 결과로 대신

풀테스트는 web-vitest 단계(e2e 타입 검사 + vitest 판정)를 **web E2E 가 끝난 뒤**에 돌며 시작 커밋의 GitHub Actions 결과를 봅니다(`scripts/husky/ci-vitest-result.sh`, WP-2418). main push CI `verify` 만 기다리면 E2E 뒤에도 끝나지 않는 일이 있어, 풀테스트가 그 커밋의 web vitest 를 4개로 나눠 도는 실행(`.github/workflows/web-vitest-shards.yml`, 실행 이름 `web vitest <40자 sha>`)을 먼저 띄웁니다(WP-3268).

### 언제 띄우나

`scripts/husky/ci-vitest-dispatch.sh` 를 락을 기다리기 **전에** 부릅니다. 아래가 모두 맞을 때만 부릅니다.

- `FULL_REGRESSION_CI_VITEST=1`(`pnpm test:green` 은 기본)
- 시작할 때 작업 트리가 커밋 그대로
- 이번 회차에 web vitest 를 돎(`web-vitest` 단계가 범위 밖이거나 앞 회차 통과로 건너뛰면 띄우지 않음, web E2E 는 건너뛰어도 띄움)

이 커밋의 나눈 실행이 이미 통과했거나 돌고 있으면 새로 띄우지 않고, main CI 가 이미 통과했으면 띄우지 않습니다(나눈 실행이 실패로 남아 있으면 main CI 가 통과여도 새로 띄웁니다).

### 판정

main 에서 띄운 나눈 실행 중 이 커밋의 가장 최근 것을 먼저 봅니다. 통과는 실행 전체가 `success`(4개 모두 통과하고 돈 파일 수가 전체와 일치)일 때입니다.

| 나눈 실행 | 결과 |
|---|---|
| success | 통과 — vitest 를 다시 돌지 않음 |
| failure | main CI 를 보지 않고 직접 돎 |
| 진행·대기 중 | main CI 가 success 면 통과, 아니면 끝날 때까지 기다림 |
| 그 밖(없음·취소·조회 실패 등) | main CI 결과로만 판정 — success 면 통과, 진행 중이면 기다림, 실패·없음이면 직접 돎 |

main CI 실행이 실패·취소로 끝났어도 그 안의 `web vitest` 단계가 통과했으면 success 로 봅니다 — 뒤의 패키지·scripts 테스트만 깨진 것이라 web vitest 를 다시 돌 까닭이 없습니다(WP-3274).

- 기다림은 최대 10분(`FULL_REGRESSION_CI_VITEST_WAIT` 초, 기본 600, 0 이면 기다리지 않고 한 번만 봄)입니다. 조회에 걸린 시간도 포함합니다.
- 진행 중인 것을 한 번 본 뒤의 나눈 실행 조회 실패는 계속 진행 중으로 봅니다.

### 직접 도는 경우

- 나눈 실행이 failure
- 나눈 실행으로 통과를 얻지 못했고 main CI 도 실패(CI 흔들림일 수 있음)·결과 없음·조회 실패
- 기다린 끝에도 끝나지 않음
- 시작 뒤 HEAD·작업 트리가 바뀜(CI 결과를 쓰지 않음)
- `gh` 가 없음

`gh` 호출마다 30초 제한(`CI_VITEST_GH_TIMEOUT_SECONDS`, `timeout` 명령이 있을 때만)을 두고, 넘으면 조회 실패·띄우기 실패로 봅니다.

### 띄울 권한과 손으로 띄우기

띄우려면 `gh` 토큰에 워크플로우를 실행할 권한이 있어야 합니다. 권한이 없거나 워크플로우 파일이 아직 main 에 없으면 `[ci-vitest] 나눈 실행을 띄우지 못했다 — …` 한 줄을 남기고 풀테스트는 계속합니다(믿을 결과가 없으면 직접 돕니다).

손으로 띄울 때는 40자 sha 를 그대로 줍니다.

```sh
sh scripts/husky/ci-vitest-dispatch.sh "$(git rev-parse HEAD)"
gh workflow run web-vitest-shards.yml --ref main -f sha="$(git rev-parse HEAD)"   # 이미 통과한 커밋도 다시 돌릴 때
gh run list --workflow web-vitest-shards.yml                                      # 확인
```

## 결과·시간 요약 읽기 (WP-3268·WP-3272)

단계가 끝날 때마다 `[full-regression] 단계 시간: <단계> <시간>`(실패면 뒤에 `(실패)`)이 찍히고, 풀테스트가 끝날 때(실패로 끝나도) 한 줄로 모읍니다. 실패가 있으면 그 앞 줄에 실패한 단계를 공백으로 나눠 적습니다.

```
[full-regression] 실패한 단계: web-e2e web-vitest
[full-regression] 결과·시간 요약: 락 대기 <시간> · typecheck 통과 <시간> · packages 통과 <시간> · web-e2e 실패 <시간> · web-vitest 실패 <시간>(그중 CI 대기 <시간>, vitest 직접 <시간>) · admin-e2e 건너뜀 · api-gradle 통과 <시간> · 합계 <시간>
```

- **락 대기**: 전역 테스트 락을 청해 잡을 때까지. **합계**는 락을 청한 때부터라 락 대기를 포함합니다.
- **건너뜀**: 앞 회차에 통과해 돌지 않은 단계는 `<단계> 건너뜀`. 범위 밖 단계는 적지 않습니다.
- **중단**: Ctrl-C 로 끊으면 돌던 단계가 `<단계> 중단` 으로 적히고 뒤 단계는 돌지 않습니다(종료 코드 130).
- **web-vitest**: web e2e 타입 검사와 vitest 판정의 시간입니다. CI 모드에서는 web-e2e 뒤에 적히고, 괄호 안에 CI 를 기다린 시간과 직접 돌았을 때만 `vitest 직접` 시간을 적습니다(둘 다 web-vitest 시간에 포함). e2e 타입 검사가 실패하면 첫 실패에서 멈추는 실행은 괄호가 없고, 끝까지 도는 실행은 vitest 판정까지 해 괄호가 붙습니다.
- **web-e2e**: E2E 와 flaky 기록만 든 시간입니다.

## 단계별 재개 (WP-2417)

풀테스트가 실패해 고친 뒤 다시 돌리면, 이미 통과한 단계는 입력이 안 바뀌었을 때 건너뜁니다. 끝까지 도는 `test:green` 은 첫 실패 뒤의 단계도 기록하므로 다시 띄울 때 실패한 단계(와 그 뒤 입력이 바뀐 단계)만 돕니다.

- **단계 키**: `typecheck`·`packages`(패키지 테스트)·`web-vitest`(web e2e 타입 검사 + vitest 판정)·`web-e2e`·`admin-e2e`·`api-gradle`
- **web-vitest 와 web-e2e 는 따로 기록**합니다(WP-3272). `web-vitest` 통과는 vitest 가 실제로 통과했을 때(CI 결과 또는 직접 실행)만 남깁니다. vitest 만 실패하면 다시 띄울 때 E2E 는 건너뜁니다. CI 모드에서 첫 실패에서 멈추는 실행(`FULL_REGRESSION_KEEP_GOING=0` 을 준 `test:green`, 또는 `FULL_REGRESSION_CI_VITEST=1` 을 준 `test:full`)은 E2E 가 실패하면 그 회차에 vitest 를 판정하지 않아 기록이 없고, 끝까지 도는 실행(`test:green` 기본)은 E2E 가 실패해도 vitest 를 판정해 그 결과를 기록합니다.
- **기록**: git common dir 의 `workplace-fullregression-stages`(모든 워크트리 공유, 줄 `<pass|fail> <단계> <커밋>`, 최근 500줄 — `FULL_REGRESSION_STAGES_FILE` 로 경로를 바꿈). 작업 트리가 깨끗할 때만 남깁니다.
- **건너뛰는 규칙**: 단계의 마지막 기록이 pass 이고, 그 커밋이 HEAD 의 조상이며, 그 뒤 바뀐 코드 파일이 그 단계 입력에 들지 않을 때. 입력은 이렇게 봅니다 — api 테스트(`apps/workplace-api/src/test/`)는 api-gradle 만의 입력, web 파일은 packages·admin-e2e 와 무관, admin 파일은 web 단계와 무관, web·admin 밖 파일은 api-gradle 입력.
- **그 단계의 마지막 기록이 fail 이면 입력이 안 바뀌어도 돕니다**(다른 워크트리가 뒤에 같은 입력으로 통과해 pass 로 덮었다면 pass 로 봅니다).
- 기록이 없거나 작업 트리가 더러워도 범위 안 단계는 모두 돕니다. `FULL_REGRESSION_SCOPE` 를 주면(어떤 값이든 — pre-push 는 늘 준다) 기록을 보지 않고 그 범위대로 돕니다. 전체를 강제하려면 `full`.
- 락을 기다리는 동안이나 단계 도중 HEAD·작업 트리가 바뀌면 그 단계는 건너뛰지도 기록하지도 않습니다.
- 출력 첫머리 `[full-regression] 범위:` 다음 줄 `[full-regression] 단계: <키>=돔|건너뜀(기준 <커밋>)|범위 밖 …` 로 단계마다 결정을 볼 수 있습니다. green 은 모든 단계가 통과했거나 모든 실패가 불안정으로 확인됐을 때만 옮깁니다(자세한 조건은 `plugins/genia-works/skills/work-loop/fulltest-green.md` 4번 「불안정 먼저」).

## 실패한 테스트만 다시 돌릴 때

불안정 여부를 확인하거나 수정이 먹혔는지 볼 때입니다. 무거운 것은 `scripts/husky/run-locked.sh` 로 감싸 전역 테스트 락 안에서 돌립니다(`-PtestForks` 는 2 넘게 주지 않는다).

| 실패한 곳 | 명령 |
|---|---|
| api | `scripts/husky/run-locked.sh sh -c 'cd apps/workplace-api && ./gradlew test --tests "<클래스>"'` |
| api ArchUnit(`com.workplace.architecture`, archTest 단계) | `cd apps/workplace-api && ./gradlew archTest --tests "<클래스>"` — `test --tests` 로는 이 패키지가 빠지고 archTest 도 건너뛰어 0건으로 통과한다(WP-2994) |
| 패키지 테스트 | `pnpm --filter @smart-workplace/mcp-tools-shared build` 뒤 `pnpm --filter @smart-workplace/<이름> exec vitest run <파일>` |
| web vitest | `cd apps/workplace-web && npx vitest run <파일>` |
| web E2E | `scripts/husky/run-locked.sh sh -c 'cd apps/workplace-web && E2E_SERVER=preview pnpm test:e2e <spec>'` |
| admin E2E | `cd apps/workplace-admin && pnpm test:e2e <spec>` |

## 힙 덤프 (WP-3080)

api 테스트 JVM 이 OOM 으로 죽으면 힙 덤프(`*.hprof`, 각 ~2.5GB)가 남습니다. 디스크를 채우지 않도록 다음 규칙을 따릅니다.

- 위치는 `apps/workplace-api/build/heapdumps` 로 고정입니다. 옛 기본 위치(`apps/workplace-api/java_pid*.hprof`)에 남은 덤프도 같이 셉니다.
- gradle 이 테스트를 시작할 때마다 최신 1개와 최근 1시간 안의 덤프(한 회차에 포크 여럿이 OOM 한 것)만 남기고 지웁니다. 끝에서는 지우지 않아 방금 난 덤프는 모두 남습니다. 남긴 덤프의 JVM 기본 이름 `java_pid<pid>.hprof` 는 `java_pid<pid>-<수정 시각>.hprof` 로 바꿉니다(JVM 은 같은 이름이 있으면 새 덤프를 쓰지 않는다).
- 분석은 그 자리에서 합니다. `.work-loop/state/` 같은 곳으로 옮기지 않습니다. 옮겼다면 분석 뒤 바로 지웁니다.
- 안전망: 플러그인 agent-sweep(Pod 부팅·감독의 디스크 정리)이 24시간 넘은 덤프를 지웁니다 — 대상은 `.work-loop/state/` 아래와 `build/heapdumps/` 아래의 `*.hprof`, 그리고 어디서든 `java_pid*.hprof` 입니다(저장소에 넣어 둔 다른 `.hprof` 는 건드리지 않는다).

## 생성 코드 (jOOQ)

`apps/workplace-api/src/main/generated`(jOOQ)는 손 머지가 충돌하면 다시 만들어 넣습니다. 머지 워크트리에서 다음을 돌립니다(Docker 필요 — 임시 Postgres 에 마이그레이션을 적용해 만든다).

```sh
scripts/husky/run-locked.sh sh -c 'cd apps/workplace-api && ./gradlew generateJooq'
```

## green 의 위치

- green 의 첫 위치는 v0.9.82 릴리스 커밋입니다(WP-2003). 이후 아무도 green 에 커밋하지 않고, 풀테스트를 통과한 main 의 커밋으로 fast-forward 만 합니다(그래서 green 은 늘 main 의 조상).
- **릴리스 태그는 green 이 가리키는 커밋에 찍습니다.**
- 개발 브랜치는 `origin/green` 에서 땁니다.

## 풀테스트 중에는 머지를 멈춘다

**풀테스트를 띄운 뒤 green 을 옮길 때까지(실패해 고치는 동안 포함) PR 을 머지하지 않습니다** — 리뷰·승인만 하고, green 을 옮긴 뒤 승인한 순서대로 머지합니다. 그동안 main 에는 풀테스트 실패의 고침·되돌리기만 들어가, 다시 돌린 풀테스트가 고침만 검사합니다.

## 예상 시간

대략값이며 아래 시간에는 다음이 들어 있지 않습니다. 끝날 시각이 지나도 돌고 있으면 그만큼 늦춰 봅니다.

- 락 대기
- web vitest 를 도는 회차에서 CI 결과가 늦을 때의 CI 대기(최대 10분)
- CI 결과로 통과를 확인하지 못할 때(위 「직접 도는 경우」)의 vitest 직접 실행(15~25분)

`test:green` 은 단계가 실패해도 끝까지 돌기 때문에(WP-3272) 실패한 회차도 이 밖의 시간은 통과한 회차와 같습니다.

| 회차 | 시간 |
|---|---|
| web 만 바뀐 회차 | 15~18분(작업 기한을 잡는 단일 수치는 18분) |
| api·공유 영역이 바뀐 회차(전체) | 35~47분(단일 수치는 42분) |
| 문서만 바뀐 회차 | 돌 단계 없이 통과 |
