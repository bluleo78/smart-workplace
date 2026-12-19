# workplace-agent-antigravity

Works 가 띄우는 AI Pod 의 Antigravity 작업 공간 이미지다(WP-2914, 템플릿 `antigravity`). Gemini 구독으로 도는 Antigravity CLI(`agy`)를 실행기로 쓴다. runner(`apps/workplace-agent-runner`)가 Pod 를 만들면, 이 이미지의 엔트리포인트가 agy(Gemini 구독 로그인)·플러그인·저장소·work-loop 칸을 사람 손 없이 띄우고 지킨다. Pod 와 무엇을 주고받는지는 [agent-pod-contract.md](../../docs/integrations/agent-pod-contract.md)에 있다. 모양은 Codex 이미지([workplace-agent-codex](../workplace-agent-codex))를 따르고, 공용 함수(`bin/lib.sh`)와 작업 화면(`bin/agent-screen`)은 Claude Code 이미지([workplace-agent-claude-code](../workplace-agent-claude-code))의 파일을 그대로 COPY 해 쓴다.

## 들어 있는 것

- 베이스 `mcr.microsoft.com/playwright:v1.60.0-noble`. 도구 블록은 Codex 이미지와 글자까지 같다(tmux, git, gh, glab, jq, tini, OpenJDK 21, docker CLI·compose v2, pnpm(corepack), Noto CJK 글꼴, lsof·iproute2 등 포트·프로세스 확인 도구, playwright-cli 와 그 chromium·headless 기본 설정, Claude Code CLI). 한쪽을 바꾸면 다른 쪽도 함께 바꾼다.
- Antigravity CLI `agy` 고정 버전(`ARG AGY_VERSION`·`AGY_BUILD`·`AGY_SHA512`, 지금 1.5.32). npm 패키지가 아니라 구글이 올리는 tarball 이라, 받은 파일의 sha512 를 확인한 뒤 `/opt/antigravity` 에 풀고 `/usr/local/bin/agy`(와 `antigravity`)로 건다. 빌드 때 `agy --version` 이 `AGY_VERSION` 과 같은지 본다. `AGY_CLI_DISABLE_AUTO_UPDATE=true` 로 자동 업데이트는 끈다.
- genia-works 플러그인: 빌드할 때 저장소의 `plugins/genia-works` 중 Antigravity 구동기가 쓰는 것(`package.json`·`.claude-plugin`·`antigravity`·`genia`·`hooks`·`scripts`·`skills`)만 `/opt/genia/plugin/genia-works` 에 넣는다. Pod 가 뜰 때 마켓플레이스에서 따로 받지 않는다 — 이미지와 플러그인이 같은 릴리스로 함께 빌드된다(카탈로그 paths 가 `plugins/genia-works/` 를 본다).
- 개발 절차 플러그인(WP-1336): Claude Code CLI(실행하지 않고 받는 데만 쓴다)로 Claude 이미지의 [plugins.lock](../workplace-agent-claude-code/plugins.lock)을 `genia-works` 만 빼고 받은 뒤, (1) `skills/` 가 있는 플러그인(superpowers·frontend-design)의 그 폴더를 `~/.agents/skills/<플러그인 이름>` 으로 링크하고, (2) 받은 플러그인 폴더를 `agy plugin install <폴더>` 로 agy 에도 설치한다(`~/.gemini/config/plugins/<이름>/`). 빌드는 `agy plugin list` 에 superpowers·frontend-design·code-review·feature-dev·code-simplifier 가 모두 있고 genia-works 는 없는지 확인한다 — code-review 는 lock 의 id(`code-review-anthropics`)와 플러그인 매니페스트 이름이 다를 수 있어 `code-review` 로 시작하는 이름이면 통과한다. code-simplifier 는 에이전트 형식이라 Gen:iA Code 이미지가 스킬로 옮긴 것(`../workplace-agent-genia-code/skills/code-simplifier`)도 `~/.agents/skills` 에 COPY 한다.
- `/opt/genia/bin/`: `entrypoint`·`lib-antigravity.sh`(이 앱), `lib.sh`·`agent-screen`(Claude Code 이미지).
- 사용자 `agent`(UID/GID 1001). jdtls·TS 언어 서버는 넣지 않는다.

## 엔트리포인트 (`bin/entrypoint`, 함수는 `lib.sh` + `bin/lib-antigravity.sh`)

1. 필수 파일·env 를 확인하고 `/work` 아래 폴더를 만든다(lib.sh). 가상 화면(Xvfb)을 띄우고(`start_display`) 위치의 추가 CA 가 있으면 시스템 CA 와 합친다(`setup_ca`).
2. `use_plugin`: 이미지에 굳힌 플러그인(`antigravity/driver.mjs` 가 있어야 한다)을 쓰고 플러그인 공용 함수(`gw-lib.sh`)를 읽는다. 부팅 때 `agy --version` 을 한 번 불러 버전을 로그에 남긴다.
3. `antigravity_env`: agy 가 스스로 쓰는 로그인·대화 기록 폴더 `~/.gemini/antigravity-cli` 를 `$AI_DIR/antigravity/cli`(영속, 700)로 잇는다 — 로그인·이어 받을 대화가 Pod 를 다시 만들어도 남는다. 이미지가 굳힌 `~/.gemini/config`(플러그인)는 건드리지 않는다. config 의 `model` 이 모델 id 꼴이면 `GENIA_WORKS_MODEL` 로 내보낸다(구동기가 `--model` 로 넘긴다) — 비었거나 꼴이 이상하면 내보내지 않고 agy 기본 모델.
4. `write_antigravity_agents_md`: `~/.gemini/AGENTS.md`(전역 지시)를 매번 새로 쓴다 — 세션을 시작하면 먼저 `~/.agents/skills/superpowers/using-superpowers/SKILL.md` 를 읽고 따르라는 짧은 지시다(agy 는 superpowers 의 세션 시작 hook 을 돌리지 않는다). 스킬이 없으면 경고하고 파일을 지운다.
5. `seed_login`: 로그인 정보(`/run/genia/login-info` — Gemini 구독 로그인 토큰 파일 내용)를 `~/.gemini/antigravity-cli/antigravity-oauth-token-unified`(600, 곧 `$AI_DIR/antigravity/cli/` 아래 보관본)에 심는다. 표식 `$AI_DIR/state/login-version` 이 `GENIA_LOGIN_VERSION` 과 다를 때만 복사한다 — agy 가 스스로 갱신해 다시 쓴 토큰을 옛 Secret 값으로 덮지 않는다. 토큰이 있으면 같은 이름 뒤에 `-session` 을 붙인 표식 파일(빈 600 파일)을 함께 둔다 — agy 가 이 표식으로 구독 로그인을 인식한다. 토큰을 새로 심은 부팅에서는 표식을 빈 파일로 다시 만들고, 같은 버전이면 agy 가 쓴 표식을 지킨다. 마운트가 없으면 보관본·표식을 지운다. agy 1.5.32 는 첫 기동 때 토큰을 `antigravity-oauth-token` 으로 옮기고 `-unified`·`-session` 을 지운다 — 엔트리포인트는 두 이름 모두 로그인으로 보고, 같은 버전이면 옮긴 토큰을 다시 심지 않고 그 옆에 남은 옛 `-unified`·`-session` 을 지우며(다음 Pod 에서 agy 가 다시 이전하며 갱신된 토큰을 옛 값으로 덮지 않게), 연결을 끊으면 옮긴 토큰도 지우고, 새로 연결하면 새 토큰이 `-unified` 에 놓인 뒤에 지운다(놓지 못하면 살아 있던 로그인을 남기고 「이전 계정으로 돈다」는 경고를 남긴 뒤 다음 부팅에 다시 심는다). 옮긴 이름이 `-unified` 를 가리키는 링크면 옮긴 토큰으로 보지 않는다. `agy --version`(부팅 때 버전 확인)은 토큰을 옮기지 않는다(agy 1.5.32 로 확인).
6. AI 키·git·저장소 자격 증명·dind 를 준비한다(lib.sh). 그다음 `agent-home set cli antigravity` 로 실행기를 antigravity 로 적는다. 칸 명령은 플러그인 `agent-project` 의 antigravity 분기(`gw-antigravity-loop "<키>"` → `antigravity/driver.mjs` 가 agy 로 work-loop 를 부른다)다.
7. 감독(60초마다 `tick`): `can_launch`(토큰 보관본이 있고 `agy login --status` 가 시간 제한 안에 종료 0)일 때만 `report_models`(첫 회는 칸을 띄우기 전) 다음 lib.sh 의 `supervise_once`. 아니면 칸도 알림 감시 창도 띄우지 않고 사유(`pane_blocked_reason`)를 알린다. `agy login --status` 는 한 회차에 한 번만 부르고, 한 번 확인된 뒤에는 칸의 agy 가 도는 동안 묻지 않으며 잇달아 3번(`AGY_STATUS_FAILS_LIMIT`) 실패해야 막는다(일시적 지연으로 칸 살피기를 건너뛰거나 관리 화면에 「막힘」이 깜빡이지 않게). SIGTERM 정리는 Claude Code 이미지와 같다.

Codex 이미지와 다른 점: 로그인 동기화(`sync_login`)·추론 강도 맞추기가 없다. Gemini 구독의 refresh token 은 재사용할 수 있어 서버로 되올릴 필요가 없고, 추론 강도는 모델 이름에 붙어 있다고 보아(예: `…-high` — agy 에 `--effort` 도 있어 WP-2903 에서 확인) 따로 넘기지 않는다. 모델 목록 묻기는 Codex 처럼 칸의 agy 가 쉴 때만 한다 — 두 agy 가 같은 토큰 파일·대화 DB 를 동시에 고치지 않게.

### 모델 목록 보고 (`report_models`)

Pod 가 `agy models` 를 돌려 얻은 모델 목록을 `{"models":[{"id","label","efforts":[]}]}` 로 바꿔 플러그인 `gw-models` 에 표준 입력으로 넘긴다(신원은 이 AI). 언제·실패 처리는 Codex 와 같다 — 로그인이 있는 첫 감독 회차에 칸을 띄우기 전, 그 뒤 6시간(`AGY_MODELS_INTERVAL`)마다, 실패(agy 오류·시간 초과·빈 목록·형식 다름, `gw-models` 가 stderr 로 알린 보고 실패)는 경고 한 줄과 10분(`AGY_MODELS_RETRY`) 뒤 다시 시도, agy 는 60초(`AGY_MODELS_TIMEOUT`) 안에 끝나야 한다. 마지막 성공 시각은 `$AI_DIR/state/models-reported`.

**모델 목록 파서 규칙**(`agy_models_json`): 로그인한 실제 출력을 본 적이 없어 흔한 목록 모양을 받되 모델 id 꼴만 고른다. 색 제어 문자와 줄 앞뒤 공백, 줄 앞 목록 표시(`* `·`- `·`• `·`1. `·`1) `)를 떼고, 첫 낱말(공백이나 `:` 앞까지)에서 `models/` 앞붙이를 뗀다. 그 낱말이 `^[a-z0-9][a-z0-9._-]*$` 이면서 영문 소문자와 `-` 를 포함하고 `..` 이 없으면 모델 id 다 — `loading...`·`no models available`·숫자만의 줄, 대문자로 시작하는 안내·오류 줄(`Fetching available models...`, `Error: …`)은 걸러진다. 나머지(앞의 공백·`-`·`:` 구분자를 뗀 것)가 label 이고 없으면 id 다. 같은 id 는 처음 것만 쓰고, 모델이 하나도 없으면 빈 목록을 보내지 않고 실패로 친다(Works 의 선택지를 지우지 않게). 로그인 출력(`agy models`·`agy login --status` 의 실제 모양)은 WP-2903 에서 확인한다 — 어긋나면 이 규칙과 테스트를 함께 고친다.

## 고정 버전 올리는 법

1. 구글의 매니페스트 `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json` 에서 새 버전의 `version`·빌드 id·tarball URL·sha512 를 읽는다. 받는 주소 꼴은 `https://storage.googleapis.com/antigravity-public/antigravity-cli/${AGY_VERSION}-${AGY_BUILD}/linux-x64/cli_linux_x64.tar.gz`.
2. `Dockerfile` 의 `ARG AGY_VERSION`·`AGY_BUILD`·`AGY_SHA512` 를 함께 바꾼다. tarball 맨 위의 실행 파일 이름(`antigravity`)이 그대로인지 본다.
3. 구동기(`plugins/genia-works/antigravity`)가 agy 에 넘기는 인자·훅, `agy login --status` 의 종료 코드 규칙, `agy models` 출력 규칙(위), 로그인 토큰·표식 파일 이름이 그대로 먹는지 확인한다.

## 실측: `~/.gemini` 아래 생기는 파일

빌드한 이미지(linux/amd64, agy 1.5.32)에서 로그인 없이 직접 돌려 본 결과다. 로그인한 칸이 돈 뒤 추가로 생기는 것은 WP-2903 의 라이브 검증에서 덧붙인다.

| 경로 | 언제 생기나 | 비고 |
| --- | --- | --- |
| `~/.gemini/config/import_manifest.json` | 이미지 빌드(`agy plugin install`) | 이미지에 이미 있다. |
| `~/.gemini/config/plugins/<플러그인 5개>` | 이미지 빌드 | code-review·code-simplifier·feature-dev·frontend-design·superpowers. genia-works 는 없다(구동기가 따로 쓴다). 이미지 안 실폴더라 링크로 바꾸지 않는다. |
| `~/.gemini/antigravity-cli/` | agy 를 처음 돌릴 때 | 빌드 직후 이미지에는 없다. 엔트리포인트가 이 자리를 `$AI_DIR/antigravity/cli`(영속, 700) 링크로 둔다. |
| `~/.gemini/antigravity-cli/builtin/skills`, `cache/default_project_id.txt`, `cli.log`, `installation_id`, `jetski_state.pbtxt`, `log/`, `crashes/`, `implicit/`, `plugin_data/<플러그인 이름>` | agy 를 한 번 돌린 뒤 | 위 링크 안이라 영속된다. 파일은 644·폴더는 755(`jetski_state.pbtxt` 만 600)이지만 부모(700)가 밖을 막는다. |
| `~/.gemini/antigravity-cli/conversation_summaries.db`(+ `-shm`·`-wal`), `conversations/` | 같은 때 | 대화 기록·요약 DB 가 모두 `antigravity-cli/` 안이다. |
| `~/.gemini/config/config.json`, `projects/default-cli-project.json`, `.migrated` | 같은 때 | 링크 밖(이미지 홈) — Pod 를 다시 만들면 사라지고 다시 생긴다. |
| `~/.gemini/config/mcp_config.json`(600) | 구동기가 회차마다 쓴다(`mcpConfigJson`) | 링크 밖. 회차마다 새로 쓰므로 사라져도 된다. |
| `~/.config/antigravity/plugin-secrets.json` | 플러그인 비밀을 둘 때 | 링크 밖 — Pod 를 다시 만들면 사라진다. |

**결론.** 대화 기록·요약 DB 는 모두 `~/.gemini/antigravity-cli/` 안에 있어, 그 폴더만 `$AI_DIR` 로 잇는 것으로 충분하고 추가 링크는 두지 않는다. `~/.gemini/config/*`(`config.json`·`projects`·`.migrated`)와 `~/.config/antigravity/plugin-secrets.json` 은 이미지 홈에 있어 Pod 를 다시 만들면 사라진다.

그 밖에 확인한 것:

- `agy --version` 은 `1.5.32`. `agy plugin list` 는 code-review·code-simplifier·feature-dev·frontend-design·superpowers 를 보이고 genia-works 는 없다.
- 구동기가 `mcpConfigJson` 으로 쓴 `mcp_config.json`(600)을 가짜 MCP 서버에 걸면 `Authorization: Bearer …`·`User-Agent: antigravity/genia-works-<버전>`·`X-On-Behalf-Of-Tenant` 헤더가 도착한다.
- 로그인 없이 `agy -p` 를 돌리면 OAuth 를 60초 기다린 뒤 결과 상태가 `ERROR` 다. 그래서 엔트리포인트는 로그인 확인(`agy login --status`)을 통과하기 전에는 칸을 띄우지 않는다.
- 로그인이 없을 때 `agy login --status` 는 `Error: not signed in; run 'agy login' to sign in` 과 종료 1, `agy models` 는 `Error: Please sign in …` 문구와 종료 1 이다(코드는 0·1 어느 쪽이든 실패로 본다).

## 테스트·빌드

```sh
pnpm --filter @smart-workplace/workplace-agent-antigravity test   # node --test tests/*.test.mjs (tmux 필요)
docker build --platform linux/amd64 -f apps/workplace-agent-antigravity/Dockerfile .   # 컨텍스트는 저장소 루트
```

테스트는 PATH 앞의 가짜 agy(`login --status`·`models`·`--version` 에 답한다)와 가짜 `gw-models` 를 쓰고, 그 밖의 플러그인 스크립트·Antigravity 구동기는 저장소의 진짜 것을 쓴다.
