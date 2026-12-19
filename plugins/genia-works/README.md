# genia-works — Claude Code 플러그인

Claude Code 에 genia-works MCP 서버를 연결하고, **세션마다 접속 신원**(내 토큰 또는 AI 사용자 키)을 고르게 해 주는 플러그인입니다. 이슈를 맡아 일하면서 진행 상황을 이슈에 보고하는 스킬과, AI 에게 할당된 이슈를 자동으로 하나씩 처리하는 스킬도 함께 들어 있습니다.

- 설치 한 번으로 연결됩니다. `claude mcp add …` 명령을 복사해 붙일 필요가 없습니다.
- 같은 컴퓨터에서 세션마다 신원을 따로 고릅니다. 한 세션에서 바꿔도 다른 세션은 영향을 받지 않습니다.
- 토큰과 키는 대화창에 붙이지 않습니다. 대화 기록과 모델 입력에 남지 않게 하려는 것입니다.

## 설치

Claude Code 안에서 두 줄을 실행합니다. 목록 주소는 접속하는 웹 주소 기준입니다(운영: `https://genia-works.iacloud.kr`).

```
/plugin marketplace add https://genia-works.iacloud.kr/claude/marketplace.json
/plugin install genia-works@genia-works
```

- 설치할 때 **내 API 토큰**(설정 › API 토큰에서 발급한 `swp_…`)을 물으면 붙여 넣습니다.
- 묻지 않았거나 나중에 바꾸려면 `/plugin configure genia-works@genia-works` 를 실행합니다(또는 `/plugin` › genia-works › 설정).
- 토큰은 민감 항목이라 Claude Code 가 운영체제 보안 저장소에 둡니다. 설정 파일에 평문으로 남지 않습니다.
- `claude plugin install … --config token=…` 처럼 명령줄에 토큰을 적지 마세요. 셸 기록에 남습니다.
- `/mcp` 에서 `plugin:genia-works:genia-works` 가 연결됐는지 확인합니다.

### 설정 항목

| 항목 | 기본값 | 설명 |
|---|---|---|
| 서버 주소 (`server_url`) | `https://genia-works.iacloud.kr/mcp` | 로컬 개발이나 다른 배포에서만 바꿉니다(기본 주소가 아닌 서버의 웹 화면은 이 설정을 바꾸라고 안내합니다). 범위를 좁힌 주소(예: `/mcp/readonly`)도 쓸 수 있습니다 |
| 내 API 토큰 (`token`) | 없음 | 기본 신원입니다. 민감 항목입니다 |

### 바뀌는 점

- **도구 이름**: 플러그인이 연결한 도구는 `mcp__plugin_genia-works_genia-works__<도구>` 로 보입니다(예: `mcp__plugin_genia-works_genia-works__list_issues`). 허용 목록(`permissions.allow`)이나 스킬·명령에 `mcp__genia-works__…` 가 적혀 있으면 새 이름으로 고치세요.
- **예전 수동 등록 자동 정리**: 예전에 `claude mcp add` 로 같은 주소를 `genia-works` 로 등록해 두었으면, 그 등록이 플러그인 연결을 가립니다. 세션이 시작될 때 플러그인이 이를 찾아 정리합니다.
  - 헤더에 AI 키(`Bearer ak_…`)를 담은 등록은 **지우지 않습니다**. 지우면 그 프로젝트의 신원이 내 계정으로 바뀌고 키도 잃기 때문입니다. 「AI 키로 연결돼 있어 그대로 둡니다」라고 알리니, 그 키를 `/genia-works:login` 으로 등록한 뒤 안내된 `claude mcp remove` 로 직접 지우세요.
  - 비대화형(`claude -p`·SDK) 세션에서는 알림이 보이지 않으므로 정리하지 않습니다.
  - 대상은 **주소가 정확히 같은 등록**뿐입니다. 출처(scheme·호스트·포트)와 경로가 같아야 하고, 끝의 `/` 하나만 무시합니다. `/mcp/readonly` 처럼 경로가 다르면 다른 서버로 보고 건드리지 않습니다.
  - 범위는 사용자 범위와 이 프로젝트의 로컬 범위입니다. 프로젝트 `.mcp.json` 은 커밋되는 파일이라 고치지 않고 경고만 보여 줍니다.
  - 플러그인 설정에 내 토큰이 있어야 합니다. 없으면 지우지 않고 「설정에 내 토큰을 넣으면 정리합니다」라고 알립니다.
  - 먼저 그 토큰으로 서버에 접속해 봅니다. 통과해야 지웁니다. 통과하지 못하면 기존 등록을 그대로 둡니다.
  - 지운 뒤에는 플러그인 연결로 도구를 하나 불러 확인합니다.
    - 확인에 성공하면 정리를 마쳤다고 알립니다.
    - 플러그인 연결은 됐는데 도구 호출이 실패하면, 지운 등록을 같은 설정으로 되살립니다.
    - 이 세션이 아직 플러그인 서버에 붙지 못했으면, 등록은 지운 채로 두고 다시 시작하라고 알립니다. 같은 주소의 수동 등록으로 시작한 세션은 대개 이 경우입니다. 다음 시작부터 플러그인 연결을 씁니다.
  - 이미 떠 있는 다른 세션은 기존 연결을 그대로 쓰다가, 다시 시작하면 바뀝니다.

## 신원 고르기

### 명령

| 명령 | 하는 일 |
|---|---|
| `/genia-works:login` | 로그인 화면을 엽니다. 등록된 AI 중에서 고르기, 새 AI 추가, 등록된 AI 관리(키 바꾸기·삭제)를 합니다. 등록된 AI 가 없으면 바로 「새 AI 추가」로 갑니다 |
| `/genia-works:as <이름>` | 화면 없이 바로 바꿉니다. `me` 를 주면 내 토큰으로 돌아갑니다. 이름 없이 실행하면 현재 신원과 등록된 이름을 보여 줍니다(키 값은 보여 주지 않습니다) |
| `/genia-works:logout` | **이 세션만** 내 토큰으로 되돌립니다(`/genia-works:as me` 와 같음). `GENIA_WORKS_AS` 로 띄운 세션이어도 내 토큰으로 갑니다. 등록한 키는 지우지 않습니다 |

- 바꾸면 이 세션의 genia-works 연결만 다시 붙습니다. 대화와 맥락은 그대로이고, 이후 genia-works 호출의 신원만 바뀝니다.
- `/clear` 를 해도 고른 신원은 유지됩니다. 세션을 끝내면(`/exit` 등) 선택이 지워집니다.
- 프롬프트 아래 상태 줄은 AI 신원을 쓰는 세션에서만 보입니다. 이때 `<이름>` 이 보이고, 그 이름의 키가 없으면 「<이름> 키가 없습니다 — /genia-works:login」이 보입니다. 앞의 플러그인 이름 genia-works 는 Claude Code 가 붙입니다. 내 토큰·`GENIA_WORKS_TOKEN` 으로 접속하면 상태 줄이 없습니다. 지금 신원과 「내 토큰 없음」 같은 설정 안내는 인자 없는 `/genia-works:as` 로 확인합니다.

### 띄울 때 고르기

```
GENIA_WORKS_AS=ai-dev claude
```

세션 안에서 고르기 전까지 이 세션은 `ai-dev` 로 접속합니다. 키는 미리 `/genia-works:login` 이나 터미널 명령으로 등록해 둡니다.

### 우선순위

가까운 것이 이깁니다.

1. 세션 안 선택(`/genia-works:login`, `/genia-works:as`)
2. `GENIA_WORKS_AS=<이름>`
3. 내 토큰 — `GENIA_WORKS_TOKEN` 환경변수가 있으면 그 값, 없으면 플러그인 설정의 `token`

- 「내 토큰으로 돌아가기」(`/genia-works:logout`, `/genia-works:as me`, 로그인 화면의 「내 토큰」)는 「내 토큰」을 세션 안 선택(1번)으로 고르는 것이라 `GENIA_WORKS_AS` 보다 먼저 적용돼 3번으로 갑니다. 로그인 화면의 이 버튼은 `GENIA_WORKS_TOKEN` 이 있으면 「내 토큰 (환경변수 GENIA_WORKS_TOKEN)」으로 보입니다. 그래서 **`GENIA_WORKS_TOKEN` 을 주고 띄운 세션이면 그 환경변수 값으로** 돌아갑니다.
- **고른 이름의 키가 없으면 접속이 실패합니다.** 키가 없거나 형식이 깨진 이름을 고르면 서버가 거절하는 값으로 접속합니다. 그래서 `/mcp` 에 실패로 보이고, 상태 줄에 「<이름> 키가 없습니다 — /genia-works:login」이 뜹니다. 조용히 내 토큰으로 바뀌지는 않습니다. AI 로 일한다고 믿었는데 기록이 내 이름으로 남는 일을 막기 위해서입니다.
  - 다른 세션이 쓰던 AI 키를 관리 화면에서 지우면, 그 세션도 다음에 다시 연결할 때 실패로 보입니다.
- `me` 는 「내 토큰」을 뜻하는 예약 이름입니다. AI 이름으로 쓸 수 없습니다.

### 새 AI 추가

1. 관리자 › 에이전트에서 외부 실행 AI 의 키(`ak_…`)를 발급받습니다.
2. `/genia-works:login` › 「새 AI 추가」에서 키를 붙여 넣고, 이름에 그 AI 의 아이디를 적습니다.
3. 저장하기 전에 플러그인이 그 키로 서버에 접속해 봅니다. 거절되면 저장하지 않습니다. 같은 이름이 있으면 바꿀지 한 번 더 묻습니다.
4. 저장한 뒤 「바꾸기」를 누르면 이 세션이 그 AI 로 접속합니다.

키 칸은 입력을 ● 로 가립니다. 다만 가림은 흉내입니다. 친 글자는 한 화면 갱신 동안 평문으로 그려진 뒤 ● 로 바뀝니다. 붙여 넣으면 **붙여 넣은 키 전체**가 그렇게 그려집니다. 대화 기록·명령 기록·디버그 로그에는 남지 않지만, 화면 녹화에는 잡힐 수 있습니다. 화면을 녹화하거나 공유 중이면 아래 터미널 명령을 쓰세요.

### 터미널로 키 넣기

로그인 화면 아래에 실제 경로가 들어간 명령이 보입니다.

```
"<플러그인 경로>/scripts/gw-set-key" ai-dev
```

키를 붙여 넣고 Enter 를 누릅니다. 화면에 보이지 않고(`stty -echo`) 셸 기록에도 남지 않습니다. 넣은 뒤 `/genia-works:as ai-dev` 로 바꿉니다.

이 명령은 서버 확인 없이 형식(`ak_` + 영문·숫자·`_-`)만 검사하고 저장합니다. 틀린 키면 바꿨을 때 `/mcp` 에 실패로 보입니다.

## 이슈 작업 보고 스킬

`/genia-works:work-on <이슈 키>`(예: `/genia-works:work-on WP-377`)로 부릅니다. 「WP-377 작업해」처럼 말해도 Claude 가 이 스킬을 씁니다.

- 시작할 때 이슈를 읽고 `report_agent_work` 로 「작업 중」을 보고합니다. 이슈가 할 일이면 서버가 진행 중으로 바꿉니다.
- 일하는 동안 단계·한 줄 메모를 갱신하고, 사용자에게 물을 때는 「답변 필요」로 바꾼 뒤 이슈 챗에서 답을 읽습니다.
- 담당자 없는 하위 이슈가 있으면 함께 맡을지 묻습니다.
- 끝낼 때는 아래 마무리 스킬 절차를 따릅니다.

보고는 그 이슈의 담당자만 할 수 있습니다. AI 신원으로 접속한 세션이면 그 AI 이름으로 보고됩니다.

## 이슈 작업 마무리 스킬

`/genia-works:work-done <이슈 키> [검토|완료|취소|실패|반려]`(예: `/genia-works:work-done WP-377 검토`)로 부릅니다. 「WP-377 마무리해」처럼 말해도 됩니다. work-on 으로 일하다 끝낼 때도 이 절차를 씁니다.

- 커밋·머지 커밋, 바뀐 범위, 테스트 결과, 스스로 정한 것, 남은 일을 모아 요약합니다.
- 끝낼 방식을 주지 않으면 요약을 보여 주고 묻습니다. 답이 안 온 질문이나 열린 하위 이슈가 있으면 함께 알립니다.
- 검토 대기는 「검토 대기」로, 완료는 요약을 남긴 뒤 이슈를 DONE 으로(그때 작업도 완료로 닫힙니다), 취소·반려·실패는 작업만 끝내고 이슈는 열어 둡니다. 요약은 이슈 챗에 남습니다.
- 그 세션이 이슈를 하려고 만든 워크트리·브랜치·로컬 스택·임시 파일을 정리합니다. 지우기 전에 무엇을 지우고 남길지 보여 주고, 아직 main 에 없거나 커밋 안 된 것은 묻습니다.

## 운영 배포 스킬 (deploy)

배포 담당 AI 가 「운영 배포」 워크플로우의 노드에서 `/genia-works:deploy <배포 이슈 키> prepare|apply` 로 씁니다(WP-2143).

- 앱마다 다른 값(네임스페이스·Deployment·이미지·CI 잡·배포 명령·상태 주소)은 저장소의 `.genia/deploy.yaml` 에 둡니다. 형식은 [`skills/deploy/config.md`](skills/deploy/config.md) 입니다.
- **준비**(`prepare`): 클러스터는 읽기만 합니다. 지금 운영 태그와 낼 커밋을 비교하고, 이미지 빌드 잡 성공을 확인하고(`gw-repo ci-job`), 사이 커밋·이슈·매니페스트 변경을 정리해 `ready`·`nothing`·`blocked` 로 넘깁니다.
- **반영**(`apply`): 사람이 승인한 바로 다음 노드에서만, 준비가 낸 태그 그대로 배포 명령을 부릅니다. rollout·상태 주소를 확인하고 포함 이슈에 「운영 반영(태그)」 댓글을 남깁니다(`deployed`). 실패하면 `rollout undo` 로 되돌린 뒤 `failed` 로 승인자에게 돌려보냅니다.
- 클러스터 권한은 runner 허용 목록(WP-2135)이 배포 담당 AI 의 Pod 에만 꽂는 ServiceAccount 토큰뿐입니다(`deploy/helm-deploy-target` 차트가 만든 권한). 다른 AI 의 work-loop 은 여전히 운영 배포를 하지 않습니다.

## 자동으로 이슈 처리하기 (work-loop)

AI 에게 이슈를 할당해 두면, 그 AI 가 자기 이슈를 하나씩 가져와 사람 손 없이 처리합니다. 구현 → 리뷰 → 커밋 하나로 합치기 → 브랜치 라이브 검증 → PR(GitHub)·MR(GitLab) 까지 마치고, AI 팀장(검토자)이 PR 을 리뷰·머지하면 「검토 대기」로 올립니다. main 직접 push·태그·배포는 하지 않고(「운영 배포」 워크플로우의 배포 담당 AI 가 노드가 시킨 일은 예외 — 위 「운영 배포 스킬」 절), 이슈 완료(DONE) 처리는 본문이 시킨 경우에만 합니다. 사람이 검토 대기 이슈를 보고 정합니다.

- **개발 AI**: 이슈 브랜치(`feat/wp-123`·`fix/wp-123`)를 origin 에 push(pre-push 게이트)하고 PR 을 만든 뒤, 검토자를 담당자에 더하고 이슈 챗에 검토를 부탁합니다. 기다리는 동안은 「대기 중」(검토자 차례 — 사람에게 알림 없음)입니다.
- **AI 팀장**: 같은 work-loop 로 돕니다. 담당이 된 이슈에 남이 만든 PR 이 있으면 리뷰하고, 고칠 것이 있으면 이슈 챗에 남겨 돌려보냅니다. main 이 앞서 있기만 한 것은 문제 삼지 않고, main 과 충돌하거나 마이그레이션 번호가 겹치면 개발 AI 에게 돌려보내지 않고 검토자가 직접 풀어 머지 커밋을 만듭니다(rebase 를 요청하지 않습니다). 통과하면 저장소 호스트(GitHub·GitLab)에서 머지합니다. 팀장은 PR 브랜치에 push 하지 않습니다. 다시 받은 PR 은 지난 리뷰 뒤 달라진 것만 봅니다.
- 머지를 막지 않는 지적은 머지한 뒤 같은 이슈 챗에 `[리뷰 후속]` 으로 남깁니다. 개발 AI 가 같은 이슈 키로 `-2` 브랜치의 새 PR 로 한 번 고치고, 새 이슈는 이 이슈 범위 밖일 때만 만듭니다. 리뷰 후속이 머지된 뒤 검토 대기로 올립니다.
- AI 끼리는 이슈 챗 글로 서로 깨웁니다. 머지되면 팀장과 개발 AI 가 각자 「검토 대기」로 올립니다. gitlab push 는 사람이 합니다.
- 검토자는 워크플로우 `roles` 의 lead 역할로 정합니다 — 켜진 워크플로우 중 하나라도 lead 역할에 이 AI 의 username 이 있으면 검토자입니다. lead 역할이 비어 있으면 개발 AI 가 PR 링크와 함께 바로 검토 대기로 올리고 사람이 PR 을 머지합니다.
- **반영 안내 보충**: 출시 뒤 반영 보고(바뀐 것·확인 위치·사용 가이드·캡처)가 모자라면 이슈 관리자·검토자가 새 이슈를 만들지 않고 그 끝난 이슈의 이슈 챗에 `[반영 안내 보충]` 으로 시작하는 글로 AI 를 멘션합니다(이슈 관리자는 AI 팀장에게 보내고, 옛 요청에 답이 없으면 팀장에게 한 번 다시 요청합니다. 이행 기간에는 댓글로 온 요청도 받습니다). 멘션받은 AI 는 끝난 이슈라도 그 글을 집어, 구현 없이 main(또는 운영 검증 테넌트)에서 모자란 항목만 확인해 캡처를 붙인 이슈 챗 글로 남깁니다(끝난 이슈라 작업 보고는 만들지 않습니다). 평소 개발 AI 의 검토 대기 보고 맨 앞에 사용 가이드·캡처를 두어 이런 요청이 드물게 합니다(WP-1705).
- 사람에게 물을 때는 고를 수 있는 답(2~4개, 추천이 첫 번째)을 `options` 로도 보냅니다. 이슈 챗 질문 아래 칩으로 보여 사람이 눌러 바로 답할 수 있습니다.

저장소 폴더에 터미널을 하나 따로 열고 AI 신원으로 띄운 뒤 반복을 걸어 둡니다.

```
GENIA_WORKS_AS=<AI 이름> GENIA_WORKS_UNATTENDED=1 claude --permission-mode bypassPermissions
/loop /genia-works:work-loop <프로젝트 키>
```

- `/genia-works:work-loop <프로젝트 키>` 만 부르면 한 번만 돕니다(시험·수동 실행용).
- 한 번 부르면 이슈를 하나씩 멈출 지점(검토 대기·질문·차단됨·대기 중·다음 회차 대기)까지 처리하고, 쉬지 않고 다음 이슈를 고릅니다(동시에 여러 이슈를 처리하지는 않습니다). 할 일이 없으면 끝내고 20~30분 뒤(그보다 이른 다음 회차 시각이 있으면 그 시각)에 다시 확인합니다. 30분 넘게 일했으면 하던 이슈를 마친 뒤 한 번 끝내고 1분쯤 뒤에 이어 갑니다.
- 쉬는 동안에도 알림으로 바로 깨어납니다 — 담당 지정·멘션(이슈 챗·댓글·보고)·내 이슈의 댓글처럼 사람에게 알림이 가는 일이면 다음 확인을 기다리지 않고 곧 확인합니다(알림 SSE 를 `scripts/gw-events` 로 구독, 맡은 프로젝트 것만). 멘션 없는 이슈 챗 글은 알림이 없어 다음 확인 때 봅니다. 일하는 중에 온 알림은 하던 이슈를 마친 뒤 다음 이슈를 고를 때 봅니다. 다만 하위 에이전트를 기다리는 동안에는 길어도 10분마다(Claude Code 는 알림이 올 때마다) 지금 이슈의 새 글을 보고 진행 상황을 답합니다. 읽은 이슈의 알림은 AI 가 읽음으로 바꿉니다. 운영이 아닌 서버에 붙일 때는 `GENIA_WORKS_API_URL`(예: `http://localhost:6060/api/v1`)을 정해 줍니다.
- **대화 비우기 (WP-1714, pane 방식 Claude 칸)**: 쉬는 칸의 대화가 쌓여 토큰이 늘지 않게, 감시 창(`scripts/agent-events`)이 쉬는 칸에 `/clear` 를 넣습니다. 이어 하기는 notes·서버 상태로 하므로 대화를 잃어도 일은 잃지 않습니다.
  - 상태 파일(`<AI 폴더>/state/`, 내용 첫 낱말은 epoch 초): `clear-ok-<키>`(`<초> <idle|timeout|error>` — 스킬이 부르기 끝에 남기는 「비워도 됨」, 백그라운드 작업이 남았거나 멈춤·DRAIN·RESTART 로 끝나면 안 남김) · `human-<키>`·`human-all`(mod 가 사람 프롬프트가 들어올 때 남기는 시각) · `clear-mode`(스위치).
  - 비우는 조건: 칸이 `idle` 이고 표시를 쓴 지 `GW_CLEAR_MIN_AGE_SEC`(기본 20초) 지남 · 사람이 `GW_CLEAR_HUMAN_HOLD_SEC`(기본 7200초) 안에 그 칸에 말을 걸지 않음. 비운 뒤 `/loop` 를 넣기 전 `GW_CLEAR_WAIT_SEC`(기본 15초)까지 화면이 바뀌길 기다립니다.
  - 스위치 `state/clear-mode` = `on`(실제로 비움 — **파일이 없으면 이것**) | `off`(안 비움) | `shadow`(비울 칸을 로그에만 남김). 파일이 있는데 값이 비었거나 이상하면 `shadow` 로 봅니다(쓴 사람의 뜻을 몰라 넣지 않음). 감시 창이 판정 때마다 읽어 다시 띄우지 않고 바꿀 수 있습니다. 기본이 `on` 이라 새로 만든·옮긴 칸은 따로 켤 필요가 없습니다. 한 칸만 조심스럽게 시작하려면 `shadow` 파일을 먼저 쓰고 로그를 확인한 뒤 파일을 지워 `on` 으로 돌립니다.
  - `events.log` 줄: `clear <키> sent`(비움) · `would`(shadow 에서 비웠을 것) · `failed`(넣기 실패) · `skipped-human`(사람이 최근 말을 걸어 건너뜀) · `resume-miss <이슈 키>`(비운 뒤 첫 부르기에서 notes 를 못 찾음). 하루 단위 비교는 저장소 루트의 `scripts/agent-token-usage.mjs`.
- **빈 주기 판정 (WP-2330, pane 방식 Claude 칸)**: 「할 일 없음」으로 끝난 칸은 다음 확인을 `ScheduleWakeup` 대신 감시 창에 넘깁니다(`agent-events handoff`). 감시 창이 그 시각부터 `gw-wake-check` 로 판정해 바뀐 것이 있을 때만 `/loop` 를 넣어, 아무 일 없는 주기에는 모델을 부르지 않습니다. 감시 창이 죽거나 멈추면 스스로 다시 띄우고, 5분마다 새 프로젝트 칸도 모델 없이 띄웁니다. `events.log` 줄: `wakecheck <키> <work|none|unknown> <이유…>` · `sweep revived <dead|stale>` · `revive <결과>`(`no-session` = 사람이 세션을 끈 것이라 되살리지 않음) · `poke <키> wakecheck-none`(판정이 「없음」이라 깨우지 않음) · `newproj <키> <started|failed …>`.
- 명확하지 않은 것(UI/UX·아키텍처·설계·접근 방안)만 이슈 챗으로 묻고, 답을 기다리는 동안 다음 이슈로 넘어갑니다. 이슈 챗에 답을 남기면 다음 확인 때 이어서 합니다. 그 밖의 결정은 스스로 내리고 검토 대기 보고에 「내가 정한 것」으로 모읍니다.
- 검토 대기 보고는 요청자에게 그대로 옮겨 쓸 수 있게 씁니다 — 맨 앞에 사용자에게 보이는 변화와 확인할 메뉴 위치, 화면이 바뀌었으면 전·후를 나란히 붙인 캡처, 흐름이 바뀌었으면 단계별 캡처, 화면 변화가 없으면 어떻게 확인했는지를 붙입니다(WP-1659).
- 담당자 없는 하위 이슈가 있으면 맡을지 먼저 묻고, 맡은 하위를 하나씩 처리합니다. 하위가 모두 검토 대기가 되면 부모를 검토 대기로 올립니다.
- 멈추게 하려면 그 이슈의 이슈 챗에 멈추라고(또는 그만두라고) 남깁니다. AI 가 다음 확인 때 읽고 작업을 「일시 중지」로 바꿉니다. work-loop 는 작업을 끝냄(취소·반려·실패)으로 닫지 않습니다 — 할 수 없거나 실패한 일은 「차단됨」으로 이유와 함께 남깁니다.
- 이슈의 워크트리·로컬 브랜치·작업 메모는 머지 뒤에도 남겨 두었다가(배포 뒤 추가 요청에 이어 하게), 이슈가 완료(DONE)·취소(CANCELED)가 되면 다음 확인 때 지웁니다(`scripts/worktree-sweep` — 원격 브랜치는 남깁니다). AI 폴더 저장소(`<AI 폴더>/repos/<키>`)에서는 notes 없는 이슈 워크트리·`<키>-<접미사>` 워크트리·깨끗하고 원격에 올라간 채 24시간 넘게 안 쓴 임시 detached 워크트리도 정리 후보로 보며, 기준 브랜치 `green` 은 목록에 내지도 지우지도 않습니다. 기차(통합 브랜치)의 워크트리는 머지되면 바로 지웁니다. 백그라운드 작업이 돌고 있으면 끝날 때까지 기다리고(끄지 않습니다), 올리지 않은 커밋·커밋 안 한 변경·잠금이 있으면 지우지 않고 이유를 이슈 챗에 남깁니다(같은 이유는 한 번만).
- 백그라운드 작업(`scripts/bg-job start`)의 명령은 테스트 잠금 `scripts/gw-test-lock` 아래서 돕니다. 같은 AI 폴더(`GENIA_WORKS_AGENT_DIR`)의 무거운 테스트·게이트가 겹쳐 돌지 않고 줄을 서며, 기다리는 동안에도 상태는 `running` 이고 로그에 대기 줄이 남습니다. AI 폴더가 없으면 저장소(git common dir)별, git 밖이면 `$HOME/.genia-works-test-gate.lock` 을 쓰고, HOME 이 비었거나 없거나 쓸 수 없으면 `${TMPDIR:-/tmp}/.genia-works-test-gate-<사용자 id>.lock` 을 씁니다(저장소의 `scripts/husky/test-lock.sh` 도 같은 규칙). `flock` 이 없으면(macOS 기본) perl 로 잡습니다 (WP-2414).
- AI 신원 세션(`GENIA_WORKS_AS` 또는 `GENIA_WORKS_AGENT_DIR` 이 있는 세션)에서 Bash 로 친 무거운 테스트(`pnpm test`·`gradlew test` 등)는 훅(`tool.call`)이 자동으로 `scripts/gw-test-lock <셸> -c '<명령>'` 으로 감쌉니다. 사람 세션은 감싸지 않습니다(권한 규칙이 감싼 명령을 보게 되므로). 셸은 bash 가 있으면 bash, 없으면 sh 입니다. 앞쪽 `cd <폴더> &&` 는 감싸기 밖에 두어 다음 Bash 호출에도 그 폴더가 이어지지만, 감싼 명령 안의 `export`·`cd`(뒤쪽 `&& cd x` 등)는 다음 호출에 남지 않고, zsh 의 alias·함수도 감싼 셸 안에서는 쓸 수 없습니다. 감쌀 때 잠금 대기도 시간 제한에 들어가므로 Bash 도구의 `timeout` 을 최대(600000ms)로 올립니다(백그라운드 실행은 그대로). 백그라운드 `&` 가 어디든 있는 명령(`pnpm test | tee log &` 등)과 heredoc·here-string(`<<`)이 든 명령은 감싸지 않습니다(긴 테스트는 `scripts/bg-job start` 를 쓰세요). 테스트 아닌 단계가 섞인 명령(`pnpm test && git push`·`pnpm lint; pnpm test` 등)도 감싸지 않습니다 — 감싸면 그 단계가 감싼 명령의 따옴표 안에 숨어 설정의 deny 규칙에 걸리지 않기 때문입니다. `cd <폴더>`, 테스트 출력을 파이프로 받는 필터(`| tail`·`| tee log` 등 — `sed`·`awk` 제외), 맨 앞 `set …`, `echo`·`true`·`:`, `VAR=값`(`PATH`·`GIT_*`·`LD_*`·`DYLD_*` 제외), 제어문(`for … in`·`do`·`done`·`then`·`else`·`fi`), 안쪽 명령도 이 규칙에 맞는 `run-locked.sh`·`gw-test-lock` 조각만 함께 있을 때 감쌉니다. 이런 곁 조각에 출력 리다이렉션(`>`·`>>`, `tee` 와 `>/dev/null`·`2>&1` 제외)이나 명령 치환(`$( )`·백틱)·`$'…'` 가 있어도 감싸지 않습니다. 저장소는 `.genia/test-lock.json` 의 `heavyTestPatterns`(정규식 문자열 배열)로 패턴을 더할 수 있습니다 — 세션에 한 번 읽고, 512자가 넘는 명령 조각에는 맞추지 않습니다. 패턴은 `^` 로 고정하고 중첩 반복 없이 단순하게 쓰세요(정규식 폭주 방지) (WP-2415).
- start-agent 로 띄운 칸은 확인할 때마다 저장소 폴더를 origin 의 최신으로 앞당깁니다(`scripts/agent-project sync`). 그래서 main 에 넣은 스크립트·문서 변경이 다시 띄우지 않아도 돌고 있는 AI 에게 닿습니다. 저장소 폴더에 바뀐 파일이 있거나 origin 과 갈라졌으면 건드리지 않습니다. `agent-project repo`·`sync`·`agent-sweep` 은 저장소의 `.git/info/exclude` 에 로컬 설계 폴더 `docs/superpowers/`·`.superpowers/` 를 넣어(이미 있으면 더하지 않음, 실패해도 진행) 그 폴더의 새 파일은 정리 판정의 `dirty` 로 세지 않습니다. 이미 추적 중인 파일을 고친 것은 `dirty` 입니다 (WP-2707).
- Works 가 띄운 AI 는 Pod 가 뜰 때 모든 저장소(칸이 없는 프로젝트 포함)의 끝난 이슈 워크트리를 서버의 이슈 상태로 정리하고(`scripts/agent-sweep`), 안 쓰는 Playwright 브라우저를 지웁니다. 24시간 넘은 힙 덤프(`.work-loop/state/`·`build/heapdumps/` 아래의 `*.hprof`, `java_pid*.hprof`)도 지웁니다(WP-3080). start-agent 는 띄울 때 이 컴퓨터의 Playwright 브라우저 폴더에서 깨진 설치 기록·옛 표시를 치웁니다(`scripts/browser-prune --host`) (WP-1683).
  - 떠난 저장소는 시작할 때 소속 프로젝트 목록(`gw-agent-projects --member` — 실제 멤버인 프로젝트, 저장소 연결과 상관없음)에 없는 저장소로 가립니다. 연결 저장소만 끊었고 소속은 그대로인 프로젝트는 떠난 저장소가 아니라 이슈 상태를 확인하고, 폴더도 지우지 않습니다. 이런 저장소는 이슈 상태를 묻지 않고 지울 수 있는 워크트리를 지웁니다(이미 못 보는 이슈라 물어도 답이 없습니다). 그 뒤 남긴 이슈·워크트리·커밋 안 한 변경·올리지 않은 커밋(분리된 HEAD 포함)·stash 가 없고 칸이 돌지 않으며 칸을 띄우는 중도 아니면 `repos/<키>` 폴더째 지웁니다(MAIN 의 git 무시 파일도 함께 지워지며, 다시 맡으면 새로 받습니다). 하나라도 남았거나 `worktree-sweep list 실패`·원격 확인 실패면 폴더를 둡니다. `--assigned 목록 조회 실패`(옛 서버·서버 불통)면 떠난 저장소를 가리지 못하니 지금처럼 이슈 상태로만 정리하고 폴더도 둡니다. 목록이 비어 있으면 서버 착오일 수 있어 떠난 저장소를 가리지 않습니다(WP-2706).
- 다시 하게 하려면 그 이슈의 이슈 챗에 다시 해 달라고 남깁니다. 다음 확인 때 읽고 이어 합니다. 차단됨·답변 필요 이슈도 이슈 챗에 글을 남기면 다음 확인 때 읽고 이어 합니다.
- 회차로 나눠 이어 가라는 이슈 본문의 지시를 따릅니다 — 아래 「반복 업무 맡기기」.
- 사람처럼 이슈를 만들고 담당자를 정합니다 — 일을 나눠 다른 AI·사람에게 맡기거나 찾은 결함을 등록합니다. 담당자를 넣거나 뺄 때는 이유를 그 이슈에 댓글로 남깁니다. 받은 AI 는 자기 work-loop 의 다음 확인 때 이어 받습니다. 맡길 AI 는 관리자가 에이전트 화면에 적은 「설명(역할)」을 보고 고르고, 서버에서 실행하는 내부 AI 는 다른 AI 가 맡겨도 시작하지 않아 맡기지 않습니다.
- 관리자가 에이전트 화면에 적은 그 AI 의 「지시」를 매번 읽고 맡은 이슈에 따릅니다(예: 「기획 이슈는 다른 서비스 사례를 조사해 근거로 붙인다」). 고친 지시는 다음 확인부터 반영되고, 워크플로우 지시(노드 지시·공통 규칙)와 부딪히면 워크플로우 쪽을 따릅니다. 「설명(역할)」은 다른 AI 가 맡길 상대를 고를 때 보는 소개이고, 「지시」는 그 AI 자신만 봅니다.

### 세션 하트비트 (WP-2353·WP-2369)

work-loop 가 하위 에이전트(Agent 도구)로 오래 일해 `report_agent_work` 를 못 보내도 서버가 「반응 없음」으로 멈추지 않게, 플러그인이 일하는 동안 「아직 살아 있다」를 서버에 알립니다(`gw-heartbeat` → `PUT /agent-runtime/me/heartbeat`). AI 키로 접속한 세션이 일하는 중일 때만 보내고, 사람 세션·쉬는 AI 는 보내지 않습니다.

- **언제 보내나**: 도구를 시작할 때(`tool.call`) 마지막 판정 뒤 10분이 지났으면 보냅니다. 도구 하나가 오래 도는 동안에는 `session.start` 가 만든 공용 타이머가 10분마다 보냅니다(`tool.run` 으로 센 「도는 도구」가 있을 때, 마지막으로 시작한 도구 기준 최대 3시간 — 10분 단위로 셉니다). 두 경로의 위상이 달라 도구가 도는 동안 하트비트 간격은 보통 10분, 최악 약 19분입니다 — 서버의 「반응 없음」 기준(1시간)보다 훨씬 짧습니다.
- **한계**: 하트비트는 「세션 프로세스가 살아 있고 도구가 도는 중」일 뿐 일이 진행된다는 신호가 아닙니다. 마지막으로 시작한 도구가 3시간을 넘게 돌면 그 뒤로는 보내지 않아 반응 없음으로 판정될 수 있습니다. 모델 응답만 오래 걸리고 도는 도구가 없는 구간도 보내지 않습니다. 중단(Esc)으로 끝나지 않은 도구는 메인 턴이 끝날 때, 세션이 끝나거나 다시 시작할 때 도는 도구에서 빼고 공용 타이머도 거둡니다(하위 에이전트가 부른 도구는 메인 턴이 끝나도 남겨 셉니다).
- **라이브 확인(사람이 함, 미완)**: 하위 에이전트의 도구 호출이 mod 의 `tool.call` 로 오는지는 엔진 API 문서(`AgentLoop`: 「subagent's loop's tool.call events carry agentId」)가 근거이고, 실제 세션에서는 아직 확인하지 못했습니다(무인 환경이라 중첩 `claude -p` 가 로그인돼 있지 않고, 서버가 `heartbeat_at` 을 API 로 내지 않아 DB 접근이 필요하며, 70분 넘게 걸리기 때문). 사람이 아래로 확인합니다.
  1. work-loop AI 로 워크플로우 노드에서 하위 에이전트(Agent 도구)로 70분 넘게 `report_agent_work` 없이 일하게 합니다.
  2. 서버 DB 에서 `SELECT heartbeat_at FROM agent_work WHERE issue_id = … AND worker_id = … AND ended_at IS NULL` 을 10분 간격으로 보아 갱신되는지 봅니다. `issue_id`·`worker_id` 는 이슈 키·AI 이름이 아니라 숫자 id(이슈 id, AI 의 user id)이고, `ended_at IS NULL` 은 열린(진행 중) 행만 고릅니다. 동시에 그 이슈의 워크플로우 실행(이슈의 워크플로우 실행 화면 또는 `get_issue_workflow` 의 실행 status)이 「조치 필요」(`SUSPENDED`)로 바뀌지 않는지 봅니다 — `UNRESPONSIVE` 는 `agent_work` 상태가 아니라 실행이 멈춘 까닭(`suspendReason.rule`)입니다.
  3. 세션을 끈 뒤에는 `heartbeat_at` 이 더 오르지 않는지 봅니다.
  4. 2단계(갱신되고 반응 없음으로 멈추지 않음)와 3단계(종료 뒤 정지)가 모두 확인되면 work-loop 문서의 「30분마다 보고」를 「큰 단계마다」로 줄입니다(WP-2369 후속). 그 전에는 바꾸지 않습니다.

### 에이전트 서버에서 띄우기 (start-agent)

AI 를 돌릴 컴퓨터(에이전트 서버)에서 에이전트용 폴더(**홈**, 위치는 마음대로)를 하나 만들고, 거기서 Claude 를 띄워 명령 하나로 준비·실행합니다. AI 하나가 여러 프로젝트를 맡아도 프로젝트마다 세션이 따로 돌고, 한 화면에 칸으로 나눠 보입니다.

먼저 웹에서 해 둡니다.
- 관리자 › 에이전트에서 그 AI 의 키(`ak_…`)를 발급합니다.
- 맡길 프로젝트마다 프로젝트 설정 › **연결된 저장소**에 저장소 주소(와 기본 브랜치)를 적고, 그 AI 를 프로젝트 멤버로 넣습니다.

서버에서는 이것만 합니다.

```
mkdir -p ~/agents && cd ~/agents        # 홈 — 저장소 밖이면 어디든
claude                                  # 처음이면 Claude 로그인
/plugin marketplace add https://genia-works.iacloud.kr/claude/marketplace.json
/plugin install genia-works@genia-works
/genia-works:start-agent                # 또는 /genia-works:start-agent <AI 이름> [--restart]
```

start-agent 가 차례로 합니다.
0. **버전 확인** — 설치된 플러그인 버전을 알리고, 서버에 새 버전이 있으면 업데이트 명령을 안내합니다.
1. **AI 고르기** — 이 컴퓨터에 키가 등록된 AI 중 하나를 고릅니다. 키가 없으면 `/genia-works:login` 으로 넣으라고 안내합니다(키는 대화에 붙이지 않습니다). 홈 세션은 내 토큰이어도 되고, 신원을 바꾸지 않습니다.
2. **도구·인증 확인** — git·tmux 가 없거나, 맡을 프로젝트의 저장소 호스트마다 gh(GitHub)·glab(GitLab)이 없거나 로그인이 안 돼 있으면 직접 칠 명령(`! brew install tmux`, `! gh auth login`, `! glab auth login` 등)을 안내합니다. 설치는 하지 않습니다. 다 쳤다고 하면 다시 확인하고 이어 갑니다.
3. **띄우기** — 그 AI 의 키로 맡은 프로젝트(멤버이고 연결된 저장소가 있는 것)를 읽어, 프로젝트마다 `<홈>/<AI 이름>/repos/<프로젝트 키>` 로 clone 하고 tmux 세션 「<AI 이름>」의 한 창을 프로젝트마다 칸으로 나눠 `/loop /genia-works:work-loop <키>` 를 겁니다. 칸은 그 AI 신원과 자동 압축 40%(`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`)로 돕니다.

```
<홈>/
  kodi/agent.conf     ← 그 AI 의 설정(실행기 등)
  kodi/repos/WP/      ← AI 마다, 프로젝트마다 clone 하나
  kodi/repos/HR/
  lead/repos/WP/      ← 같은 저장소도 AI 마다 따로(저장소 하나에는 work-loop 하나)
```

```
tmux attach -t kodi
┌─ WP ──────────────────────┬─ HR ──────────────────────┐
│ (WP 저장소의 Claude)      │ (HR 저장소의 Claude)      │
└───────────────────────────┴───────────────────────────┘
```

- tmux 는 홈 세션과 따로 돌아, 홈 세션을 닫거나 SSH 를 끊어도 AI 는 계속 돕니다. 들여다볼 때는 `tmux attach -t <AI 이름>` — 칸 위에 프로젝트 키가 보이고, 칸을 클릭해 고르면 거기 친 글이 그 AI 세션에 들어갑니다(직접 묻거나 명령을 칠 수 있습니다). `Ctrl+b z` 로 고른 칸만 크게 보고 같은 키로 돌아오며, 빠질 때는 `Ctrl+b d`. 진행 상황은 웹의 AI 위임 작업·이슈 챗에서도 보입니다.
- claude 가 끝난 칸(반복 만료·오류)은 닫히지 않고 남아 보입니다. 같은 명령을 다시 부르면 그 칸만 다시 띄웁니다.
- 홈은 AI 마다 기억합니다 — 다른 폴더에서 불러도 그 AI 가 처음 뜬 홈을 그대로 씁니다. 옮기려면 `tmux kill-session -t <AI 이름>` 으로 돌던 칸을 끄고 홈 아래 그 AI 폴더를 옮긴 뒤, 새 홈에서 부릅니다.
- 다른 AI 도 띄우려면 `/genia-works:start-agent <다른 AI>` 를 다시 부릅니다. 재부팅 뒤·새 프로젝트를 연결한 뒤에도 같은 명령입니다 — 돌던 칸·저장소 폴더는 건드리지 않고 없는 것만 더 띄웁니다.
- AI 가 중간에 다른 프로젝트에 추가되면(멤버이고 연결된 저장소가 있으면), 돌고 있는 칸이 깨어날 때 알아채고 그 프로젝트를 clone 해 칸을 하나 더 띄웁니다 — 다시 부르지 않아도 됩니다. clone 이 실패하면(git 자격 증명 등) 다음 확인에서 다시 해 봅니다.
- `/loop` 반복은 7일 뒤 끝납니다(Claude Code 제약 — 반복이 스스로 늘릴 방법이 없습니다). 일주일에 한 번 `/genia-works:start-agent <AI 이름> --restart` 로 그 AI 의 칸을 모두 다시 띄웁니다. 하던 일 중간이면 끊기지만, 새 세션의 work-loop 가 다음 확인에서 이어 받습니다. 예전(0.1.22 이하) 구성 — 프로젝트마다 창 — 으로 돌던 AI 도 `--restart` 한 번으로 칸으로 옮깁니다.
- **플러그인 업데이트** — 마켓플레이스는 저절로 새로 받지 않을 수 있습니다. 새 버전이 나오면 홈 세션을 나와 `claude plugin marketplace update genia-works` → `claude plugin update genia-works@genia-works` 를 치고, 홈 세션을 다시 띄워 `--restart` 로 AI 를 다시 띄워야 돌던 AI 도 새 버전으로 돕니다.
- 프로젝트마다 세션이 따로라 저장소마다 다른 `CLAUDE.md` 규칙이 섞이지 않습니다.
- 운영이 아닌 서버에 붙일 때는 홈 세션을 `GENIA_WORKS_API_URL=<API 주소> claude` 로 띄웁니다(프로젝트 읽기·알림 감시가 같은 서버를 봅니다).

### Gen:iA Code(genia)로 돌리기

칸의 실행기를 Claude Code 대신 genia 로 바꿀 수 있습니다 — `/genia-works:start-agent <AI 이름> --cli genia --restart`. 홈 세션(start-agent 를 부르는 곳)은 지금처럼 Claude Code 이고, 칸만 genia 로 뜹니다.

- **준비**: genia 를 설치하고 로그인해 둡니다(`genia` 를 한 번 띄워 모델을 고르면 됩니다). `genia install` 로 따로 설치할 것은 없습니다 — 칸을 띄울 때 이 플러그인 폴더를 `genia -e` 로 함께 싣습니다(이 폴더의 `package.json` 이 genia 패키지 목록입니다 — 스킬·스크립트는 Claude Code 와 한 벌).
- **예전 수동 등록 지우기**: `~/.genia/agent/mcp.json` 에 손으로 적은 `genia-works` 서버(토큰을 환경변수로 넘기던 방식)가 있으면 그 항목이 먼저 쓰여 신원 전환·키 보호가 듣지 않습니다. `genia mcp remove genia-works` 로 지웁니다(칸이 뜰 때 경고로도 알립니다).
- **하는 일**: 확장(`genia/index.ts`)이 genia-works MCP 를 그 칸의 신원으로 연결하고(AI 키는 헤더 스크립트가 연결할 때 읽습니다), `/gw-loop <프로젝트 키>` 로 work-loop 를 반복합니다 — 쉬고 있을 때만 한 번 부르고, 스킬이 마지막 줄에 남긴 `GW-NEXT-CHECK` 시각에 다시 부르며, 알림 감시(`events` 창의 기록)에서 `wake` 줄이 오면 바로 부릅니다(일하는 중이면 끝난 뒤 한 번). 서버 작업 기록의 도구 이름은 `genia` 로 남습니다.
- **하트비트**: Codex·OpenCode·Antigravity·Gen:iA Code 는 구동기·확장이 모델 턴 동안 10분마다 하트비트를 보냅니다(Claude Code 는 도구 호출 hook 이 보냅니다 — WP-2353, WP-2354).
- **키 보호**: 키 저장소 경로·헤더 스크립트에 닿는 도구 호출(bash·read·write·edit·codemode)을 막고, 키 모양이 든 입력은 버립니다. 내 토큰(`GENIA_WORKS_TOKEN`)은 genia 가 뜰 때 받아 두고 환경에서 지워 bash 도구가 물려받지 않습니다. Claude Code 와 같이 다른 이름으로 복사해 실행하는 우회까지 막지는 못합니다.
- **명령**: `/gw-as <AI 이름|me>`(신원 전환 — 연결을 다시 맺습니다)·`/gw-logout`·`/gw-login`(등록된 키와 등록 방법 — 키는 터미널에서 `gw-keys add` 로만 넣습니다). 칸을 직접 띄울 때는 `GENIA_WORKS_AS=<AI 이름> genia -e <이 플러그인 폴더> "/gw-loop <프로젝트 키>"`.

### Codex 로 돌리기

`/genia-works:start-agent <AI 이름> --cli codex --restart` 로 칸의 실행기를 Codex 로 바꿉니다. Codex 에는 세션 안 확장이 없어, 칸에서는 구동기 `scripts/gw-codex-loop` 가 돕니다.

- **준비**: Codex 를 설치하고 로그인해 둡니다(`codex login`). 구동기는 사용자 설정(`~/.codex/config.toml`)을 고치지 않고, 필요한 설정을 부를 때마다 `-c` 로 넘깁니다.
- **하는 일**: 쉬고 있을 때만 `codex exec`(처음)·`codex exec resume <대화>`(그 뒤 — 맥락이 이어집니다)로 work-loop 스킬 파일을 가리켜 한 번 부르고, 마지막 답의 `GW-NEXT-CHECK` 시각에 다시 부릅니다. 알림 감시의 `wake` 줄이 오면 바로 부릅니다(부르는 중이면 끝난 뒤 한 번). 무승인 실행(`--dangerously-bypass-approvals-and-sandbox`)이므로 **이 AI 전용 칸에서만** 씁니다.
- **키**: 칸 신원(`GENIA_WORKS_AS`)의 AI 키를 구동기가 읽어 codex 프로세스의 환경 변수로만 넘깁니다 — 명령줄에 없고, 셸 도구에는 물려주지 않습니다(`shell_environment_policy.exclude`). 키 저장소·헤더 스크립트에 닿는 도구 호출은 PreToolUse hook(`codex/guard.mjs`)이 막습니다. 서버 작업 기록의 도구 이름은 `codex` 로 남습니다.
- **사람이 Codex 에서 쓰기**: 이 폴더는 Codex 플러그인이기도 합니다(`.codex-plugin/plugin.json` — 스킬은 같은 `skills/`). `codex plugin marketplace add https://github.com/bluleo78/smart-workplace.git` → `codex plugin add genia-works@smart-workplace` 로 설치하고, Codex 플러그인 화면의 Gen:iA Works MCP 연결에 토큰을 넣습니다(연결 하나에 신원 하나 — 채팅·셸 명령에 적지 마세요). 저장소 루트의 `.codex/` 는 git 에 올리지 않습니다.

### OpenCode 로 돌리기

`/genia-works:start-agent <AI 이름> --cli opencode --restart` 로 칸의 실행기를 OpenCode 로 바꿉니다. Codex 처럼 칸에서는 구동기 `scripts/gw-opencode-loop` 가 돕니다.

- **준비**: OpenCode 를 설치하고 쓸 모델(공급자·기본 모델)을 OpenCode 설정에 정해 둡니다. 구동기는 사용자 설정 파일을 고치지 않고, MCP·무승인·키 보호 플러그인을 부를 때마다 `OPENCODE_CONFIG_CONTENT` 로 넘깁니다(OpenCode 가 전역 설정과 합칩니다).
- **하는 일**: 쉬고 있을 때만 `opencode run --format json`(처음)·`opencode run --format json -s <세션>`(그 뒤 — 맥락이 이어집니다)으로 work-loop 스킬 파일을 가리켜 한 번 부르고, 마지막 답의 `GW-NEXT-CHECK` 시각에 다시 부릅니다. 알림 감시의 `wake` 줄이 오면 바로 부릅니다(부르는 중이면 끝난 뒤 한 번). 이어 받던 세션이 없어졌으면 다음엔 새 세션으로 부릅니다. 무승인 실행(`"permission": "allow"`)이므로 **이 AI 전용 칸에서만** 씁니다.
- **키**: 칸 신원(`GENIA_WORKS_AS`)의 AI 키를 구동기가 읽어 opencode 프로세스의 환경 변수로만 넘깁니다 — 명령줄·설정 내용에는 없고(`{env:GENIA_WORKS_MCP_TOKEN}` 치환), 셸 도구에서는 키 보호 플러그인(`opencode/guard-plugin.js`)이 그 변수를 비웁니다. 같은 플러그인이 키 저장소·헤더 스크립트에 닿는 도구 호출(bash·read·write·edit·glob·grep·apply_patch)을 막습니다. Codex 와 같이 명령 안에서 경로를 조립해 읽거나(`printf` 로 만든 경로 등), 부모 프로세스 환경을 직접 읽거나, 다른 이름으로 복사해 실행하는 우회까지 막지는 못합니다. 서버 작업 기록의 도구 이름은 `opencode` 로 남습니다.

### Antigravity 로 돌리기

`/genia-works:start-agent <AI 이름> --cli antigravity --restart` 로 칸의 실행기를 Google Antigravity CLI(`agy`)로 바꿉니다. Codex·OpenCode 처럼 칸에서는 구동기 `scripts/gw-antigravity-loop` 가 돕니다.

- **준비**: Works 가 띄우는 AI 의 작업 공간 이미지(WP-2914)가 `agy` 를 설치하고 Gemini 구독 로그인을 심습니다. 사람의 컴퓨터에서는 `agy` 를 설치하고 `agy login` 으로 로그인해 둡니다.
- **하는 일**: 쉬고 있을 때만 `agy --output-format stream-json --dangerously-skip-permissions [--conversation <대화>] -p <work-loop 지시>` 로 한 번 부릅니다. 처음 부르면 시작 이벤트(init)의 `conversation_id` 를 받아 두었다가 그 뒤로는 `--conversation` 으로 이어 불러 맥락이 이어집니다. 마지막 답(result)의 `GW-NEXT-CHECK` 시각에 다시 부르고, 알림 감시의 `wake` 줄이 오면 바로 부릅니다(부르는 중이면 끝난 뒤 한 번). 무승인 실행(`--dangerously-skip-permissions`)이므로 **이 AI 전용 칸에서만** 씁니다.
- **키**: agy 는 헤더의 `${VAR}` 를 치환하지 않아, 칸 신원(`GENIA_WORKS_AS`)의 AI 키를 구동기가 회차마다 `~/.gemini/config/mcp_config.json`(권한 600, 원자적으로 씀)에 값으로 적습니다. 그래서 키는 agy 프로세스의 환경 변수·명령줄에 없습니다. 그보다 먼저 `~/.gemini/config/hooks.json` 에 PreToolUse hook(`antigravity/guard.mjs`)을 등록하고(이게 실패하면 키를 쓰지 않습니다), 구동기가 끝나면(신호·정상 종료·잡지 못한 예외 모두) mcp_config.json 에서 키가 든 항목을 뺍니다(같은 HOME 에서 같은 AI 의 다른 프로젝트 칸이 아직 돌면 그대로 둡니다). 강제 종료(SIGKILL)로 남은 항목은 다음 구동기가 시작할 때 다른 칸이 없으면 지웁니다. 두 파일은 우리 항목(`genia-works` 서버·`gw-guard` 묶음)만 바꾸고 사람이 둔 다른 MCP 서버·hook 은 그대로 둡니다. 있는 파일이 JSON 으로 읽히지 않으면 덮어쓰지 않고 로그만 남깁니다(hooks.json 이 그러면 키도 쓰지 않습니다). 가드는 도구 인자의 모든 문자열 값(배열·중첩 포함 — `run_command` 의 명령과 도는 폴더도. 파일 본문·글 내용 인자는 빼고)을 보고(인자가 JSON 글로 와도 풀어서 봅니다), 이 hook 이 키 저장소·헤더 스크립트·`~/.gemini` 아래 전부와 폴더 자체(로그인 토큰이 든 `antigravity-cli`·키가 든 `config` 포함, 단 스킬 파일이 있는 `config/plugins/` 는 제외)·Pod 에서 그 `antigravity-cli` 가 가리키는 실제 폴더 `…/antigravity/cli`(`$AI_DIR/antigravity/cli`, WP-3082 — `antigravity/` 뒤를 중괄호로 쪼갠 글, 따옴표·`\` 로 이름을 쪼갠 `antigrav"ity"/c"li"`·`c\li` 포함 — 비밀 경로는 셸이 지우는 따옴표·`\`·줄 잇기를 뺀 글로도 보고 `$'…'` 안의 `\xHH`·`\NNN` 도 풉니다. `antigravity/` 바로 뒤의 `{`·`$`·백틱도 막습니다)·경로 없이 쓴 키 파일 이름 `mcp_config.json`·`antigravity-oauth-token`(구독 로그인 토큰 파일 이름 — 앞부분 `antigravity-oauth` 만 나와도, WP-3082)·홈 폴더나 그 위 폴더를 통째로 주는 명령·경로 인자(`~`·`$HOME`·홈 절대 경로·`/`, `${HOME%/}`·`${HOME:0}` 같은 `${HOME…}` 펼치기, HOME·`printenv`·`getent` 를 품은 명령 치환(`$(printenv HOME)`), 첫 칸을 글롭으로 준 `~/*`·`~/.*`·끝에 `/.` 를 붙인 `~/.`, `~이름`·`~$USER`, 중괄호 펼치기 안의 홈(`{~,/x}`), 홈의 실제 경로(심볼릭 링크를 푼 경로), 인자 없거나 옵션만 준 `cd` — `grep -r … ~`·`find ~ …`, 도는 폴더가 홈인 명령)에 닿는 도구 호출을 막습니다. 홈 폴더 판정은 명령·경로 인자(`CommandLine`·`Cwd`·`command`·`workdir`, 이름이 `…Path`·`…Dir`·`…Directory`·`…File`·`…Folder` 로 끝나는 인자 — `SearchPath`·`DirectoryPath`·`AbsolutePath`·`TargetFile`·`SearchDirectory` 등)에만 합니다 — 노트 편집 글(`newText`)·검색어(`Query`·`query`)·설명(`description`·`reason`·`instructions`) 같은 자유 글의 `/`·`~` 는 홈 판정에서 보지 않습니다(맨 위 인자일 때만 — 경로 인자 아래 객체의 `name`·`query` 는 경로로 봅니다. 키 저장소·`.gemini`·헤더 스크립트 판정은 이 인자들도 봅니다). 따옴표 안의 글자 `cd`(`git commit -m "run cd; then build"`)는 인자 없는 `cd` 로 보지 않되, 글을 다시 셸에 넘기는 명령(`sh -c`·`eval`·`sudo`·`ssh`·`awk`·`perl -e`·`python -c`·`node -e`·`env -S`·`git rebase --exec`·git 별칭 `alias.x='!…'` 등 — 목록은 `genia/loop.js` 의 `SHELL_REENTRY`)이 든 명령, 줄바꿈과 주석 `#`·heredoc `<<` 가 함께 든 명령과 `$`·백틱이 든 겹따옴표(`"$(cd; pwd)"`)는 따옴표 안도 봅니다. `$'…'` 는 bash(ANSI-C 따옴표)와 dash(평범한 홑따옴표) 두 읽기로, 줄 이음(`\⏎`)이 든 명령은 이은 글로도 보아 어느 쪽이든 인자 없는 `cd` 가 보이면 막습니다. agy 의 hook 은 오류가 나면 통과시키므로, 가드는 늘 종료 0 으로 끝내고 거절은 표준 출력의 JSON 으로 알립니다(입력이 온전히 오면 stdin 이 닫히기를 기다리지 않고 바로 판정하고, 3초 안에 오지 않으면 막지 않고 끝냅니다 — 판정에 들어간 뒤에는 끊지 않습니다). `config/plugins/../` 같은 경로 우회, 폴더 이름과 파일 이름을 함께 글롭으로 쓴 글(`~/.gem*/config/mcp_conf*.json`)과 실제 경로를 글롭으로 쓴 글(`antigrav*/cli`·`antigravity/c*` — 저장소의 `plugins/genia-works/antigravity/*` 를 막지 않으려고 둠), 부모 폴더(`…/antigravity`·AI 폴더)를 통째로 훑는 읽기(`grep -r … /work/ai/<AI>`), `cd …/antigravity` 뒤 `cli/…` 처럼 경로를 나눠 쓴 글(토큰 파일 이름이 나오지 않으면 — 대화 기록 읽기·폴더 통째 묶기)까지 막지는 못합니다. 거꾸로 저장소의 `plugins/genia-works/antigravity/` 를 `antigravity/{a,b}.mjs` 처럼 중괄호로 쓴 글은 실제 경로와 가르지 못해 막힙니다(따옴표로 쓴 글은 지운 글이 실제 경로가 아니라 막지 않습니다) — 중괄호 없이 파일마다 따로 부르세요. 홈 폴더 판정은 글자만 보는 최선의 거름망입니다 — 토큰을 확실히 지키려면 `~/.gemini` 를 에이전트가 읽을 수 없는 곳(다른 OS 사용자·Pod 마운트·파일 권한)에 두어야 합니다. 변수에 담아 넘긴 홈(`D=~; grep -r x $D`)·역슬래시를 붙인 `\~`, 사용자 이름을 치환으로 만든 홈(`/Users/$(whoami)`·`~$(id -un)`), 셸이 아닌 프로그램이 환경 변수로 읽는 홈(`python -c "…os.environ['HOME']…"`·`node -e "…process.env.HOME…"`), 이름이 경로 꼴이 아닌 인자에 담긴 경로, 명령 이름 자리의 `cd` 를 따옴표·역슬래시로 쓴 글(`"cd"; grep -r t .`·`\cd`·`c''d`), 겹친 치환의 안쪽 `)` 뒤에 둔 HOME(`"$(echo $(date); printenv HOME)"`), 치환 안에서 경로를 바꿔 만든 홈(`"$(dirname ~/x)"`·`"$(dirname $HOME/x)"`), 비었거나 정해지지 않은 변수만 인자로 준 `cd $NOPE`(셸이 인자 없는 `cd` 로 풀어 홈으로 감), 루트에서 부분 글롭으로 내려가는 `/h*/u` 와 `..` 로 올라가는 경로도 잡지 못합니다 — 다른 실행기와 같이 우회를 완전히 막지는 못합니다. 반대로 명령에 `mcp_config.json`·`antigravity-oauth`(WP-3082) 이름만 나와도 막으므로, 저장소 안의 같은 이름 파일을 찾거나(`grep -rn mcp_config.json`) 그 이름을 커밋 메시지에 적는 명령도 거절됩니다. 홈 폴더 판정도 비슷해서 `ls ~`·`cd ~`·`cd` 만 쓴 명령 같은 무해한 명령, 명령 안에 홀로 쓴 `~`·`/` 단어(예: 커밋 메시지의 `홈(~) 처리`, awk 식 `print 1 / 2`), 홈 바로 아래 첫 칸에 `{` 가 든 경로(`~/${X}`), HOME 이라는 말이 든 명령 치환(`$(echo HOME)`)과 백틱 하나 뒤 어디든 나온 HOME·`printenv`·`getent`(따옴표 글 안의 백틱 포함 — `git commit -m 'fix `foo` when HOME is unset'`, 글자 백틱으로 짝을 어긋나게 해 치환을 숨기지 못하게 짝을 맞추지 않습니다)도 같은 이유로 거절됩니다. (`/` 로 시작하는 정규식·패턴은 첫 칸이 글롭·점 문자뿐인 `/*`·`/.*` 만 거절하므로 `grep -rn "/\*"` 나 `awk '/[A-Z]/'` 는 통과합니다.)
  - **도구 출력 파일(WP-3055)**: agy 가 긴 도구 응답을 돌려 두는 `~/.gemini/<…>/.system_generated/steps/<숫자>/output.txt` 파일 하나는 읽게 둡니다(WP-3055 — 노드 지시를 읽게). 경로를 글롭·중괄호·`..` 로 쓰거나 폴더 목록을 보는 것은 여전히 막습니다. 허용은 경로가 `~/`·`$HOME/`·`${HOME}/` 또는 절대 경로로 시작하고 그 앞뒤가 글 시작·끝이나 공백일 때만 듣습니다(상대 경로, 따옴표 안의 경로, `--file=` 처럼 다른 글자에 붙은 경로는 막힘 — 셸이 가드가 확인한 파일과 다른 파일을 읽을 수 있어서). 판정할 때 그 파일이 실제로 있는 일반 파일(링크 아님)이고 경로에 링크가 없을 때만 듣습니다 — 다만 agy 데이터 폴더 `~/.gemini/antigravity-cli` 는 Pod 에서 영속 폴더로 가는 링크라(agy 의 도구 출력은 그 아래 `brain/<대화 id>/.system_generated/steps/<n>/output.txt`) 그 링크 하나는 받고(링크가 `…/antigravity/cli` 를 가리킬 때만 — 키 저장소·`~/.gemini` 안·다른 폴더를 가리키면 막힘, WP-3082), 링크가 가리키는 실제 폴더 안에서는 링크가 없어야 합니다. 또 읽기 도구(`view_file` 등)이거나 셸 연산자·치환·리다이렉트 없는 읽기 명령 하나(`cat`·`head`·`tail`·`wc`·`nl`·`grep`)일 때만 듣습니다 — 판정 뒤에 셸이 돌므로, 한 명령 안에서 output.txt 를 토큰으로 가는 링크로 바꾼 뒤 읽거나(`ln -sf … && cat …`) 그 파일에 쓰는 명령, 아직 없는 파일을 만드는 명령은 허용 경로라도 막힙니다(`sed` 로 읽는 것도 막힙니다 — `sed -i` 로 쓸 수 있어서).
- **한계**: agy 는 설정 위치를 바꿀 환경 변수가 없어(PoC), 구동기가 회차마다 그 OS 사용자의 `~/.gemini/config/mcp_config.json` 의 `genia-works` 항목을 이 칸의 키로 바꿉니다. 그래서 한 OS 사용자에서는 Antigravity AI 를 하나만 돌릴 수 있고(둘이면 마지막에 쓴 키로 둘 다 일합니다), 그동안 그 HOME 에서 사람이 띄운 agy 도 이 키와 가드를 씁니다. 작업 공간 이미지(Pod 하나에 AI 하나)에서 쓰는 것을 전제로 합니다.

### 반복 업무 맡기기 (본문 지시)

AI 를 담당자로 둔 에픽 본문에 회차의 정의를 적어 두면, work-loop 가 그날 하위를 만들어 처리하고 마감이 지난 하위를 닫으며 이어 갑니다. 정해진 양식은 없고, 아래는 참고용 예시입니다.

```markdown
## 지속 업무 — AI 결함 탐색
- 주기: 평일 09:00 에 그날 하위 이슈를 만든다(이미 있으면 만들지 않는다)
- 하위 제목: 결함 탐색 — {월/일}, 우선순위 HIGH, 마감 그날
- 하위 한 회차: 아직 안 본 기능 영역 하나를 탐색적 테스트한다(최대 60분)
- 찾은 결함은 버그 이슈로 등록한다(라벨 `AI 탐색`, 본문에 발견한 하위 키). 같은 결함이 이미 있으면 등록하지 않는다
- 하위는 그날 할 일을 마치면 결과 요약(본 영역·등록한 버그)을 남기고 닫는다. 마감이 지난 열린 하위도 닫는다
```

- 이슈 닫기는 사람이 만든 이슈의 본문이 시킬 때만, 그 지시로 만든 하위와 그 이슈 자신에 한해 합니다. AI 가 만든 하위의 본문으로는 닫지 않습니다.
- main 직접 push·배포·검증 전 PR·머지 금지 같은 규칙은 본문으로 바꿀 수 없고, 코드를 바꾼 회차는 닫지 않고 검토 대기로 올립니다.
- 처음 지시를 따를 때 「본문을 이렇게 이해했다」를 이슈 챗에 남깁니다. 다르면 본문을 고치거나 이슈 챗으로 알려 주세요. 필요한 것이 본문에서 분명하지 않으면 묻습니다.
- 다음 회차를 기다리는 동안 에픽은 「다음 회차 대기」로 보이고, 그 사이 다른 이슈를 처리합니다. 에픽은 검토 대기로 올리지 않으니, 그만두려면 사람이 닫거나 멈추라고 남깁니다.

### 꼭 알아 둘 것

- **AI 신원 세션에서만 돕니다.** 내 토큰으로 접속한 세션에서 부르면 아무 이슈도 건드리지 않고 `/genia-works:as <AI 이름>` 으로 바꾸라고 안내한 뒤 멈춥니다.
- **`/loop` 제약**: Claude Code 가 열려 있고 쉬는 동안만 돕니다. 반복은 7일 뒤 만료되니 다시 걸어 주세요.
- **권한 모드**: 확인 창에 멈추지 않으려면 `--permission-mode bypassPermissions` 로 띄웁니다. 이 모드는 확인 없이 무엇이든 실행하므로 **이 AI 전용 세션에서만** 쓰세요. 키 파일 보호(키 저장소 경로를 가리키는 도구 호출 막기)는 이 모드에서도 플러그인이 계속 막습니다.
- **무인 표시와 확인 창**: Claude Code 는 이 모드에서도 위험한 `rm` 을 배제하지 못한 Bash 명령(한 줄 셸 함수 정의, `"${3:-{\}}"` 같은 중괄호 기본값, `;` 로 길게 이은 줄 등)에 「Do you want to proceed?」 창을 띄우고, 답할 사람이 없는 칸은 멈춥니다. 그래서 `GENIA_WORKS_AS` 와 무인 표시 `GENIA_WORKS_UNATTENDED=1` 을 함께 넣어 띄운 세션(start-agent·`agent-project`·`work-loop.sh` 는 넣어 줍니다)에서는 플러그인이 어떤 확인 창이든 창 대신 거절하고 사유를 모델에게 돌려줍니다(WP-1398, 백그라운드 하위 에이전트의 창 포함). 셸 안전 확인이면 「명령을 나누거나 스크립트 파일로 실행하라」, 그 밖의 확인(사용자 ask 규칙·보호 경로·다른 플러그인 등)이면 「사람의 확인이 필요하니 우회하지 말고 이슈에 보고하라」입니다. 허용으로 바꾸지는 않습니다. 표시 없이 띄운 세션은 전처럼 창을 띄웁니다.
  - **버전 의존**: 셸 안전 확인과 그 밖의 확인을 가르는 기준(판정에 `rule`·`hook`·`plugin`·`setting` 이 없으면 셸 안전 확인)은 Claude Code 2.1.318 에서 실측한 동작입니다. 업데이트 뒤 셸 명령 거절 사유가 「사람의 확인이 필요해」로 나오면 이 기준이 깨진 것입니다(`hooks/lib.js` 의 WP-1398 주석).
- **superpowers 권장**: [superpowers](https://github.com/obra/superpowers) 플러그인(`/plugin install superpowers@claude-plugins-official`)이 있으면 설계·계획·구현을 그 스킬로 더 꼼꼼하게 합니다. 없어도 기본 절차로 돌고, 첫 실행에 한 번 설치를 안내합니다.
- **검증 방법은 워크플로우와 저장소 문서에서**: 바뀐 범위별 테스트 명령, 격리 로컬 스택을 띄우고 내리는 방법, 건드리면 안 되는 포트 같은 저장소별 사항은 워크플로우 노드 지시·공통 규칙과 저장소의 `CLAUDE.md`·개발 문서에 둡니다. work-loop 가 저장소에 따로 요구하는 설정 파일은 없습니다.
- **`.work-loop/state/` 는 git 무시**: 잠금(`loop.lock`)·작업 메모·검증 스크린샷 같은 실행 상태를 둡니다. `.gitignore` 에 `.work-loop/state/` 를 넣으세요.
- 저장소 폴더 하나에는 work-loop 하나만 돕니다. 같은 폴더에서 실수로 두 번 띄우면 나중 것은 아무것도 하지 않고 끝납니다. AI 여럿이 서로 일을 넘기며 같은 저장소를 다루게 하려면 AI 마다 저장소를 따로 clone 해 그 폴더에서 띄웁니다(다른 PC 여도 됩니다).
- 작업은 이슈마다 워크트리(`.claude/worktrees/<이슈 키>`, 브랜치 `<커밋 타입>/<이슈 키 소문자>`)에서 합니다. main 작업 폴더는 건드리지 않습니다 — 머지는 저장소 호스트(GitHub·GitLab)에서 하고, 사람이 pull 합니다.

### PR 흐름 준비

AI 가 실행되는 서버마다 사람이 한 번 해 둡니다. 준비가 안 돼 있으면 work-loop 는 설치·로그인을 스스로 하지 않고 그 이슈를 「인증 필요」로 멈춰 무엇이 빠졌는지 알립니다 — 준비한 뒤 이슈 챗에 남기면 이어 합니다.

PR·MR 명령은 플러그인 스크립트 `gw-repo` 가 저장소 호스트에 맞춰 부릅니다 — GitHub 은 `gh`, GitLab 은 `glab`(MR). 호스트 종류는 origin 주소로 정하고(이름에 github 가 들어가면 GitHub), 다르면 저장소에서 `git config genia-works.repoKind gitlab` 으로 정합니다.

1. [`gh`](https://cli.github.com/)(GitHub) 또는 [`glab`](https://gitlab.com/gitlab-org/cli)(GitLab)을 설치합니다. glab 은 `glab config set telemetry false` 로 사용 통계를 끕니다 — 켜 두면 gitlab.com 으로 토큰 헤더를 붙여 보냅니다.
2. 토큰을 만듭니다 — GitHub 은 이 저장소의 Contents·Pull requests 쓰기, GitLab 은 `api`·`write_repository`. AI 들이 계정 하나를 같이 써도 됩니다 — 누가 개발했는지는 PR 본문의 `개발: <username>` 줄로 가립니다. 다만 같은 계정이면 GitHub 의 「승인(Approve)」을 남길 수 없어 팀장은 승인 대신 댓글을 남기고 머지하므로, main 브랜치 보호에서 승인을 필수로 걸면 머지가 막힙니다(그때는 계정을 나눕니다).
3. 토큰을 넣어 세션을 띄웁니다: GitHub 은 `GH_TOKEN=<토큰> GENIA_WORKS_AS=<AI 이름> GENIA_WORKS_UNATTENDED=1 claude --permission-mode bypassPermissions`(`gh auth status` 가 통과하면 됩니다), GitLab 은 `glab auth login --hostname <호스트>` 와 `git config --global credential.https://<호스트>.helper '!glab auth git-credential'`. 저장소 폴더에서 `gw-repo auth-check` 가 통과하면 됩니다. GitLab 은 「변경 요청」을 API 로 남길 수 없어, AI 팀장의 반려는 MR 댓글과 이슈 챗(@멘션)으로 갑니다.
   Works 가 띄우는 AI(관리자 › 에이전트 › 실행)는 이 준비가 필요 없습니다 — AI 상세의 저장소 연결 토큰을 Pod 에 넣어 줍니다.
4. 팀장 AI 의 username 을 워크플로우 `roles` 의 lead 역할에 넣습니다(Works 워크플로우 설정).

## 키 저장 위치

| 경로 | 내용 | 권한 |
|---|---|---|
| `~/.genia-works/keys/<이름>` | AI 키 한 줄. 등록 날짜는 파일 수정 시각 | 파일 600, 폴더 700 |
| `~/.genia-works/sessions/<claude 프로세스 번호>-<시작 시각>` | 그 세션이 고른 이름(또는 `me`) | 파일 600, 폴더 700 |

- 이름은 영문·숫자·`._@-` 만 씁니다. 키는 `ak_` 로 시작하고 영문·숫자·`_-` 로만 이뤄져야 합니다.
- 플러그인 폴더는 버전마다 바뀌므로 키를 홈 폴더에 둡니다. 저장소 밖이라 커밋될 일이 없고, 워크트리에서도 같은 키를 씁니다.
- 끝난 세션의 선택 파일은 다음 접속 때 자동으로 지워집니다.

### 남는 위험

| 위험 | 플러그인이 하는 일 | 남는 것 |
|---|---|---|
| Claude 가 키 파일을 읽어 키가 대화에 들어감 | 도구 호출의 경로·명령 필드(`file_path`, `path`, `notebook_path`, `pattern`, `glob`, `command`)가 `~/.genia-works` 를 가리키면 그 호출을 막습니다. 권한을 묻지 않는 모드에서도 막습니다 | 실수로 새는 것을 줄일 뿐 보장하지 않습니다. `gw-headers`·`gw-session-key` 를 Bash 로 직접 실행하는 명령도 막습니다(새 줄·`then`/`do` 같은 셸 키워드·`xargs`·`$CLAUDE_PLUGIN_ROOT/…` 경로 뒤의 실행 포함, `gw-set-key` 는 키를 출력하지 않아 허용). 다른 필드를 쓰거나 Bash 로 돌려 읽으면(경로를 나눠 적기, 스크립트 안에서 읽기 등) 막지 못합니다 |
| 다른 프로그램이 키 파일을 읽음 | 폴더 700, 파일 600 으로 다른 OS 계정은 읽지 못하게 합니다 | **같은 OS 계정으로 도는 프로그램은 읽을 수 있습니다.** 키체인처럼 앱마다 확인하지 않습니다 |
| 키 입력이 화면에 보임 | 키 칸을 ● 로 가립니다 | 친 글자(붙여 넣으면 키 전체)가 한 화면 갱신 동안 보입니다. 화면 녹화에 잡힐 수 있습니다. 터미널 명령을 쓰면 피할 수 있습니다 |
| 붙여 넣은 키가 Claude 입력창으로 들어감 | 로그인 화면 안에서 화면이 바뀔 때마다 포커스를 새 화면의 첫 칸(새 AI 추가면 키 칸)으로 옮깁니다. 패널이 키보드를 잃은 채 추가 화면이 보이면 「이 패널에 키보드가 없습니다」 경고를 먼저 보입니다 | 「＋ 새 AI 추가」에서 Enter 와 붙여넣기가 거의 동시에(버튼이 눌려 처리되기 전에) 들어오면 키가 입력창으로 갈 수 있습니다. 그 틈은 기계가 바쁠수록 길어집니다. 그때는 Enter 를 누르지 말고 지운(Ctrl+U) 뒤 ctrl+x tab 으로 패널에 와서 다시 붙여 넣으세요 |
| 키가 프롬프트로 보내져 모델·기록에 남음 | 키·토큰 모양(`swp_`·`ak_` 뒤에 영문·숫자 32자 이상, 앞 글자와 상관없이 — `%20ak_…`·`\nak_…` 도 포함)이 든 프롬프트는 보내지 않고 안내만 보입니다. 슬래시 명령 인자도 같습니다. `/genia-works:as`·`login`·`logout` 인자에 키 모양이 있으면 인자를 되풀이하지 않고 「키는 명령에 넣을 수 없습니다」로 거절합니다. 검사가 실패해도 키 모양이면 막습니다. 막힌 입력은 모델·대화 기록·명령 기록(`~/.claude/history.jsonl`, ↑ 로 불러오기)에 남지 않습니다(Claude Code 2.1.300 실측 — 버전에 따라 달라질 수 있습니다). 입력창에는 그대로 남으므로 Ctrl+U 로 지우세요 | `ak_FAKE_ABC123` 처럼 짧은 가짜는 막지 않습니다(문서·테스트용). 이름이 `ak`·`swp` 로 끝나는 식별자 뒤에 영문·숫자 32자 이상이 오면(예: `break_<32자 이상>`) 키로 보고 막습니다(받아들인 오탐). 키를 나눠 적거나 모양을 바꾼 입력, 모델을 부르지 않는 로컬 내장 명령은 막지 못합니다 |
| AI 로 접속한 줄 모르고 일함 | AI 로 접속한 세션은 상태 줄에 그 이름을 늘 보여 줍니다. 키가 없으면 내 토큰으로 바꾸지 않고 실패시킵니다 | — |

## 제한

- **Windows**: 신원을 고르는 스크립트가 POSIX sh 라 돌지 않습니다. 내 토큰(플러그인 설정)과 환경변수 대체 경로만 씁니다. AI 로 접속하려면 띄울 때 키를 환경변수로 줍니다.
  ```
  GENIA_WORKS_TOKEN=<발급한 ak_ 키> claude
  ```
  이 방법은 셸 기록에 키가 남을 수 있습니다. 환경변수를 셸 기록이 남지 않는 방법으로 설정하세요.
- **`claude -p`(비대화형)**: 로그인 화면을 그릴 수 없고, 연결을 다시 붙일 수 없어 신원을 바꿀 수 없습니다. `/genia-works:as <이름>`·`logout` 은 「이 세션에서는 바꿀 수 없습니다」, `login` 은 「대화형 세션에서만 열 수 있습니다」라고 답하고 아무것도 바꾸지 않습니다. 띄울 때 `GENIA_WORKS_AS=<이름>` 이나 `GENIA_WORKS_TOKEN` 으로 정하세요.
- 신원은 연결할 때 정해집니다. 바꾸면 이 세션의 genia-works 연결이 다시 붙습니다. Claude 가 genia-works 도구를 부르는 중에는 바꾸지 마세요.

## 업데이트

자동 업데이트는 기본으로 꺼져 있습니다.

- 새 버전 받기: `/plugin marketplace update genia-works`
- 자동 업데이트 켜기: `/plugin` › Marketplaces › genia-works

## 개발

```
claude --plugin-dir plugins/genia-works   # 설치 없이 이 폴더로 띄우기(사용자 설정을 바꾸지 않음)
pnpm test:plugin                          # 스크립트·순수 함수 테스트(node --test)
claude plugin test plugins/genia-works    # mod 테스트(tests/mod.test.ts)
claude plugin validate plugins/genia-works
```

- `--plugin-dir` 로 띄워도 `/plugin configure` 로 넣은 값은 사용자 설정(`pluginConfigs["genia-works@inline"]`)에 저장됩니다. 로컬 서버로 시험할 때는 폴더를 복사해 `plugin.json` 의 `server_url` 기본값을 바꾸고, 내 토큰은 `GENIA_WORKS_TOKEN` 환경변수로 주면 사용자 설정이 바뀌지 않습니다.
- `scripts/` 의 스크립트는 `bin/` 에 두지 않습니다. `bin/` 은 Bash 도구의 PATH 에 들어가 Claude 가 이름만으로 헤더 스크립트를 실행해 키를 출력할 수 있게 됩니다.
- mod(`hooks/register.js`)는 `$` 를 쓰는 코드를 그 파일 안에만 둡니다. 순수 함수는 `hooks/lib.js` 에 둡니다.

## 릴리스

마켓플레이스 목록 파일(`apps/workplace-web/public/claude/marketplace.json`)은 이 폴더를 릴리스 태그로 가리킵니다. main 에 들어간 변경이 사용자에게 바로 나가지 않게 하려는 것입니다.

1. `.claude-plugin/plugin.json` 의 `version` 을 올립니다.
2. 태그 `genia-works--v<버전>` 을 달고 올립니다.
   태그는 **사람이 올립니다**(work-loop 등 AI 세션은 태그 push 가 금지). 앱 릴리스 게이트(`deploy/release/verify-tag.mjs`)가 ref 가 가리키는 태그가 마켓플레이스 `source.url`(사람들이 설치하는 주소 — GitLab CI 의 `origin` 이 아니라)에 없으면 「먼저 … 태그를 올리세요」로 멈춥니다.
3. 목록 파일의 `ref` 를 그 태그로 바꾸고 웹을 배포합니다.
