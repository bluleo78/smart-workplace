# CLAUDE.md (workplace-agent-runner)

루트 [CLAUDE.md](../../CLAUDE.md) 와 함께 본다. 본 문서는 agent-runner 단독 사항만 다룬다.

## 이 앱의 목적

실행 위치(쿠버네티스 네임스페이스 하나)에 설치하는 **runner**(WP-1251). Works 의 runner API
([agent-runner-api.md](../../docs/integrations/agent-runner-api.md))에서 「이 위치에 떠 있어야 할 AI」를 받아
AI 마다 Pod·Secret·ConfigMap(pvc 방식이면 PVC 도)을 맞추고, 본 상태를 60초마다 보고한다. 리소스 모양(이름·라벨·마운트·env·dind)은
[agent-pod-contract.md](../../docs/integrations/agent-pod-contract.md) 하나로 작업 공간 이미지(WP-1252)와 맞물린다 — 바꾸면 두 쪽을 함께 바꾼다.

## 절대 규칙

- **runner 라벨(`app.kubernetes.io/managed-by=genia-agent-runner`)이 없거나 `genia.works/location` 이 내 위치가 아닌 리소스는 만지지 않는다.**
  나열은 라벨 셀렉터로, 위치는 `ownedByLocation` 으로 거른다(한 네임스페이스에 runner 가 둘이어도 서로 지우지 않게). 같은 이름의 남의 리소스가
  있으면 만들지 않고 FAILED 로 알린다. 네임스페이스 범위 API 만 쓴다.
- **`POST …/agent-key` 는 곧 키 교체(generation+1 → Pod 재생성)다.** 받은 `keyId`·`rotateAfter` 를 원문과 같은 apply 로
  Secret 어노테이션에 적고, 그것과 desired 의 `version` 을 비교해 다를 때만 부른다(`secretFetches`). runner 재시작만으로는 부르지 않는다.
- **키·토큰 원문은 로그·오류 메시지에 남기지 않는다.** k8s 오류는 `ClusterError`(`k8s/cluster.ts` 의 `wrap`)로 — 종류·이름·HTTP 상태·
  Status.reason 과 서버 message 첫 줄(200자)만 담고, Secret 은 서버 message 도 뺀다. 응답 본문 원문은 쓰지 않는다.
- runner 토큰은 파일(`RUNNER_TOKEN_FILE`)에서만 읽는다.

## 구조

| 파일 | 하는 일 |
|---|---|
| `src/config.ts` | env → `RunnerConfig`(잘못된 값이면 시작 실패) |
| `src/works/client.ts` | runner API 모양·`WorksClient`·fetch 구현 |
| `src/works/events.ts` | 변경 스트림(SSE) — `agent-runtime.changed` 만 조정 트리거, 헤더 30초·무데이터 90초 제한, 1→30초 백오프, 401 은 1분 |
| `src/k8s/manifest.ts` | 계약대로 Pod·PVC·ConfigMap·Secret 을 만드는 순수 함수 |
| `src/k8s/cluster.ts` | `ClusterApi`·`@kubernetes/client-node` 구현(server-side apply, fieldManager `genia-agent-runner`) |
| `src/plan.ts` | `ownedByLocation`·`collectActual`·`emptyActual`·`podFinished`·`planReconcile`·`checkImages`(순수) |
| `src/secrets.ts` | `secretFetches` — 언제 원문(agent-key·claude·login·repos)을 다시 받을지(순수) |
| `src/leftover.ts` | 떠난 AI 의 노드 작업 폴더 정리(WP-2358) — 기록 ConfigMap `agent-<id>-leftover`·정리 Pod `agent-sweep-<id>` 를 만들고 읽고, 「언제 무엇을 할지」(`planLeftovers`)를 정한다(순수). 클러스터 호출은 reconciler 가 한다 |
| `src/observe.ts` | `toObserved` — Pod → phase, metrics 수량 해석(순수) |
| `src/reconciler.ts` | 조정 한 회차(AI 별 동시 4명, STOPPED 는 회차 끝에 200명씩 모아 보냄)·관찰 보고·`ReconcileLoop`(트리거 합치기, `retry` — 일시 오류 5초·지우는 중 기다림 15초·거절 30초, 주기 조회)·`ClusterCheck`(클러스터 다시 보기, WP-1501) |
| `src/screen.ts`·`src/works/screenSocket.ts`·`src/k8s/exec.ts` | 작업 화면 보기(WP-1277) — SSE `agent-runtime.screen` 을 받으면 Works 로 화면 소켓(`…/runner/screen/{sessionId}`)을 열고 AI Pod 에 exec 로 `agent-screen` 을 붙여 바이트를 잇는다. 보기 전용이면 입력 바이트를 버리고, 입력 허용으로 바뀌면 `--input` 으로 다시 붙는다. 입력은 `SCREEN_ALLOW_INPUT=true`(차트 `screen.allowInput`, 기본 꺼짐)일 때만 받는다 — 셸 권한과 같다. 한 runner 에 동시 10개 |
| `src/main.ts` | 배선·`/healthz`(`HEALTH_PORT`, 기본 8080, 마지막 조정 성공 10분 안이면 200) |

## 동작 요점

- desired 에 있고 Pod 없음 → 만든다(applyNow 무관). generation 이 다르면 `applyNow=true` 일 때만 Pod 를 지우고 다음 회차에 다시 만든다(PVC·Secret 유지).
- Pod phase 가 `Succeeded`·`Failed`(노드 재시작 뒤 Completed·Error — 맨 Pod 라 아무도 다시 띄우지 않음)면 generation·applyNow 와 무관하게 지우고 다시 만든다(WP-1501). phase 만 본다 — 컨테이너 재시작은 kubelet 몫, `Unknown` 은 제외.
  계속 끝나면 간격을 늘린다(`FINISH_BACKOFF_MS` — 첫 번째 바로, 이후 30초·1분·2분·5분). 기다리는 동안은 재시도 없이 두고 `ClusterCheck` 가 간격 뒤 깨운다. 지우기 전 `status.reason`·`message` 를 로그에 남기고 지운 때부터 6시간 동안(`finishNotices`, 컨테이너 재시작 알림이 있으면 `재시작 알림 / 끝난 Pod 알림` 으로 함께 싣는다. 단 FAILED(runner 실패·CrashLoopBackOff 등)로 보고할 때는 싣지 않는다) 관찰 보고 message 로 싣는다.
  연속 `FINISH_FAIL_AFTER`(3)번부터는 FAILED(끝난 사유)로 보고한다. Ready 로 `FINISH_STABLE_MS`(10분) 떠 있거나 generation 이 바뀌면 횟수를 지운다. 기록은 `failures` 와 따로 둔 메모리 맵(`finishLoops`)이라 runner 재시작 시 0 부터.
- 조정은 시작·변경 스트림·재시도·desired 의 `pollIntervalSeconds`(300초)마다 돈다. 그와 따로 `ClusterCheck` 가 `CLUSTER_CHECK_SECONDS`(기본 30초)마다 마지막 desired 로
  Pod 목록만(`listManagedPods`) 보고 `planReconcile` 에 「Pod 없음(create)·Pod 끝남(recreate)·디스크 예산 recreate(WP-2359)」 할 일이 있으면 조정을 깨운다(WP-1501). Works 는 부르지 않는다 — 조정은 늘 desired 를 새로 받는 회차가 해서
  오래된 desired 로 키를 다시 받는(=교체) 일이 없다. Works 쪽이 바뀌어야 낫는 실패(허용 밖 이미지·이름 충돌·모델 연결 종류 — `blocked`)인 AI·간격을 기다리는 끝난 Pod·지우는 중인 Pod·generation 차이는 깨우지 않는다(클러스터가 Pod·PVC·ConfigMap 만들기를 거절한 `rejected` AI 도 깨우지 않는다 — 재시도는 30초 'later' 가 한다. Secret 거절 같은 그 밖의 실패는 깨운다). Pod watch 대신 이것을 고른 까닭은
  기존 `listManaged`·`ReconcileLoop` 를 그대로 쓰고 watch 의 재연결·410 Gone·디바운스를 다루지 않아도 되기 때문.
- 모델 연결 교체: Pod 어노테이션 `genia.works/claude-version`(만들 때 Secret 의 version)이 Secret 의 것과 다르면(없음 ↔ 값 포함) generation·applyNow 와
  무관하게 Pod 를 다시 만든다 — 토큰이 env 로 고정되고 Works 는 재등록에 generation 을 올리지 않기 때문. 허용 밖 이미지면 지우지 않는다.
  단, 미뤄 둔 generation 이 있으면(Pod generation ≠ desired — 라벨 없음 포함 — 이고 applyNow=false) Secret 만 고치고 Pod 는 그 교체와 함께 쉴 때 간다(WP-1515, 사람의 AI 계정 변경). 로그인 정보·저장소 토큰 교체도 같다.
- 로그인 정보(WP-1296, Gen:iA·ChatGPT): desired 의 `login`(WORKS) 참조 version 이 Secret 어노테이션 `genia.works/login-version` 과 다르면 `GET …/secrets/login` 으로 받아 Secret 키 `login-info`·어노테이션에 적고, 참조가 없거나 version null·404 면 둘 다 지운다(claude 와 같은 규칙, provider 검사 없음 — 서버가 템플릿 계정과 맞을 때만 version 을 싣는다). 못 받으면 옛 값을 두고 AI 키는 적는다. 원문은 로그에 남기지 않는다.
  Pod 는 Secret 에 login version 이 있을 때만 `/run/genia/login-info`(subPath `login-info`)·env `GENIA_LOGIN_VERSION`·Pod 어노테이션 `login-version` 을 넣고, Secret 의 version 이 Pod 의 것과 다르면(없음 ↔ 값 포함) 모델 연결 교체처럼 바로 Pod 를 다시 만든다. `NON_ANTHROPIC_MESSAGE` 실패는 `claude` 참조에만 쓴다.
- 저장소 토큰(WP-1268): desired 의 `repos`(WORKS) 참조 version 이 Secret 어노테이션 `genia.works/repos-version` 과 다르면 `GET …/secrets/repos` 로 받아 Secret 의 `repo-<kind>-<host>` 키를 모두 바꿔 넣고(어노테이션 `repo-hosts` 에 `kind:host` 목록), 참조가 없거나 version null 이면 `repo-*` 키·두 어노테이션을 지운다.
  Pod 는 만들 때 `repo-hosts` 로 볼륨 `repo-tokens`(Secret `agent-<id>`, items `<kind>/<host>`)를 `/run/genia/repo-tokens` 에 마운트하고(호스트 없으면 없음) 어노테이션 `genia.works/repos-version` 을 적는다.
  gh 로그인이 Pod 시작 때 고정되므로 Secret 의 version 이 Pod 의 것과 다르면 모델 연결 교체처럼 Pod 를 다시 만든다. 위치 GitHub Secret(`GITHUB_SECRET_NAME`)은 없어졌다.
- agent-key 는 desired `version` 이 null 이거나 기록과 다를 때, 또는 기록한 rotate-after 가 지났을 때만 받는다. 끄기·위치 이동으로 5분 유예에 든 키는
  Works 가 desired 에서 `version=null` 로 내므로 「수명을 줄였는지」는 Works 한 곳이 정한다(runner 는 desired 의 `rotateAfter` 를 견주지 않는다).
- 관찰 보고의 `failedGeneration`(WP-2019)은 runner 실패 기록(`failures`)이 있을 때 그 실패가 일어난 desired generation(없으면 null) — 옛 Pod 가 떠 있어 `observedGeneration` 이 옛 것이어도 Works 가 새 설정 자체의 실패를 알아보게 한다. 미뤄 둔 generation(떠 있는 Pod ≠ desired·applyNow=false, 끝난·지워지는 중인 Pod 제외 — `isGenerationPending`)의 실패면 종류와 무관하게 null. `observedGeneration` 계산은 그대로.
- 클러스터가 apply·delete 를 거절하면(400·403·422 — 쿼터·PodSecurity·검증) 그 AI 를 FAILED(사유 한 줄)로 보고하고 30초 뒤 다시 본다.
  404·409·429·5xx·네트워크 오류는 일시 오류로 5초 재시도. 지우는 중인 Pod·PVC 가 사라지기만 기다리는 회차는 15초. desired 에서 빠진 AI 의 거절은 로그로만 남긴다(관찰 보고가 STOPPING/STOPPED 라).
- 클러스터 권한(WP-2135): `AGENT_SERVICE_ACCOUNTS`(Helm `agent.serviceAccounts`, `{AI 사용자 id: ServiceAccount}`)에 든 AI 만 `serviceAccountName` 을 붙이고, `automountServiceAccountToken: false` 는 둔 채 투영 토큰을 agent 컨테이너에만 `/var/run/secrets/kubernetes.io/serviceaccount` 로 꽂는다(dind 등 사이드카에는 없음 — 같은 노드의 특권 dind 가 노드 디스크로 읽는 것까지는 막지 못한다, 노드 격리는 위치·노드로). Pod 어노테이션 `genia.works/service-account` 가 설정과 다르면 미뤄 둔 generation 과 무관하게 바로 Pod 를 다시 만든다(권한 회수가 늦지 않게). ServiceAccount·RBAC 는 만들지 않는다.
- 모든 컨테이너에 requests 를 둔다(네임스페이스 쿼터 승인) — agent 는 템플릿 값(없으면 limit, 그것도 없으면 cpu 1·memory 2Gi), dind 는 `DIND_RESOURCES`,
  그 밖의 사이드카는 cpu 100m·memory 128Mi. 계약 문서 「자원」.
- 디스크 요청(WP-2359, `AGENT_DISK_REQUEST_ENABLED`·`AGENT_DISK_REQUEST_WORK`): agent(hostPath 만)·dind(`DIND_STORAGE_LIMIT`)에 ephemeral-storage requests(limits 없음)를 둬 노드 배치를 예약하고, 노드에 고정되지 않은 새 Pod 는 topologySpreadConstraints(maxSkew 1·hostname·ScheduleAnyway)로 퍼뜨린다. 안전 밸브: 고정된 Pod 가 `PodScheduled=False` 의 `Insufficient` 사유가 `ephemeral-storage` 뿐이고(사유 끝 마침표는 떼고 견줌) `Too many pods` 가 없는 Pending 이고 어노테이션 `genia.works/disk-request: skipped` 가 없으면 `REASON_DISK_BUDGET` 으로 지우고(판정은 plan.ts `needsDiskSkip` 하나 — 기능이 켜졌거나, 꺼졌어도 Pod 가 request 를 가졌을 때. skipped 표시는 설정과 무관하게 적는다), reconciler 가 메모리 맵(AI id → generation)에 기억해 requests 없이 다시 만든다(어노테이션 skipped, 관찰 보고 `디스크 예약 없이 띄움 — 노드 <이름> 디스크 예산 초과`). skipped Pod 는 같은 사유로 다시 만들지 않고 다음 generation 변경 때 requests 와 함께 재시도한다. runner 재시작 시 맵이 사라져 Pending 을 한 번 더 겪고 다시 건너뛴다.
- desired 에서 빠짐 → Pod·PVC·Secret 삭제. ConfigMap 은 Pod 가 사라지고 STOPPED 보고가 받아들여진 뒤 마지막에 지운다 — 남아 있으면
  「아직 STOPPED 못 보냄」 표시라 runner 가 재시작해도 STOPPED 를 보낸다. 이미 deletionTimestamp 가 있는 리소스엔 삭제를 다시 내지 않고,
  ConfigMap 이 지워졌는데 PVC 만 Terminating 이면 STOPPED 도 다시 보내지 않는다.
- 작업 디스크는 기본 노드 로컬 폴더(`AGENT_WORK_DISK_TYPE=hostPath`) — PVC 를 만들지 않고, Pod 가 처음 배치된 노드를 Secret 어노테이션
  `genia.works/work-node` 에 적어 다시 만드는 Pod 를 그 노드에 고정한다(init 컨테이너 `work-owner` 가 폴더 주인을 1001 로 하고 소유 위치 id 를 `.genia-location` 파일에 적는다). 떠난 AI 의 노드 폴더는 유예 기간(기본 7일) 뒤 정리 Pod 가 지운다 — 유예 안에 돌아오면 남긴다(아래 「떠난 AI 의 노드 폴더 정리」). `pvc` 방식과 유예 0 은 해당 없음(폴더를 늘 남긴다).
  `pvc` 방식에서만 PVC 를 만들고 지우는 중인 PVC 를 기다린다. 예전 PVC 가 남아 있으면 방식과 무관하게 desired 에서 빠질 때 지운다.
- 떠난 AI 의 노드 폴더 정리(WP-2358, `src/leftover.ts`·reconciler `recordLeftover`/`sweepLeftovers`) — `AGENT_WORK_DISK_TYPE=hostPath` 이고 `WORK_SWEEP_GRACE_DAYS` > 0 일 때만 켜진다.
  - **기록**: AI 를 지울 때 Secret 을 지우기 **전에** ConfigMap `agent-<id>-leftover` 를 쓴다(노드는 Secret 의 `work-node` 어노테이션이 거의 유일한 기록이라 Secret 이 지워지면 잃는다. 기록을 못 쓰면 Secret 을 지우지 않고 다음 회차에 다시 한다). 라벨 `managed-by`·`genia.works/location`·`genia.works/leftover=<id>`(일부러 `genia.works/agent` 라벨은 달지 않는다 — `collectActual` 이 떠 있는 AI 의 리소스로 오해해 STOPPED 보고·삭제 판정에 섞인다), 어노테이션 `genia.works/work-node`(노드)·`genia.works/left-at`(떠난 시각 — 유예의 시작점). 이미 있으면 덮어쓰지 않는다. 노드를 끝내 모르면(한 번도 뜬 적 없음) 지울 폴더도 없으니 기록하지 않는다.
  - **위치 표시**: AI Pod 의 `work-owner` 가 뜰 때마다 `<폴더>/.genia-location` 에 위치 id 를 적는다(인자로 넘겨 셸 문자열에 끼우지 않음). 정리 Pod 의 `SWEEP_SCRIPT` 는 AI id·위치 id 를 숫자로 받아(`case` 로 검사, 아니면 exit 2) 표시가 있는데 자기 위치와 다르면 지우지 않고 종료 메시지 `skip` 으로 성공한다 — AI 가 다른 위치로 옮겨 같은 노드·같은 hostPath 의 폴더를 지금 쓰는 경우의 안전망(reconciler 는 `작업 폴더가 다른 위치의 것이라 지우지 않았습니다` 로그 후 Pod·기록만 지우고 알림은 싣지 않는다). **표시가 없으면(이 표시가 생기기 전에 만든 폴더) 지운다.** 위치들이 노드를 나눠 쓰면 위치마다 `AGENT_WORK_HOST_PATH` 를 다르게 두기를 권한다. 스크립트는 `BASE`·`TERMINATION_LOG` env 로 경로를 바꿔 `sh` 로 시험한다(Pod 에는 넣지 않는다).
  - **판정**: 매 회차 AI 조정보다 **먼저**(조정이 Pod 를 만들기 전에 취소가 보이게) 기록마다 `planLeftovers` 순서로 본다 — desired 에 돌아옴 → 취소(기록과 정리 Pod 를 지운다, 폴더는 남김) · 그 AI 의 runner 리소스가 아직 있음 → 기다림 · 정리 Pod 가 지워지는 중 → 기다림 · 정리 Pod 가 있으면 Succeeded=끝(아래)·Failed=끝난 지 10분(`SWEEP_RETRY_MS`)이 지나면 Pod 를 지워 다음 회차에 다시 만든다·도는 중=기다림 · 정리 Pod 가 없으면 `left-at` + 유예가 지났을 때 만든다, 아니면 기다림.
  - **정리 Pod** `agent-sweep-<id>`(라벨 `managed-by`·`location`·`genia.works/sweep=<id>`): `nodeName` 으로 그 노드에 고정, root, `<AGENT_WORK_HOST_PATH>` 를 `/base` 에 hostPath 로 꽂고 `/base/agent-<id>` **만** 지운다(id 는 숫자만 받는다). 이미지는 `WORK_SWEEP_IMAGE`(기본 `busybox:1.37`), `activeDeadlineSeconds` 3600, 지우기 전 `du -sk` 로 잰 해방 용량(KiB)을 종료 메시지(`/dev/termination-log`)에 남기고 폴더가 이미 없으면 0(다시 돌려도 안전). tolerations·`imagePullSecrets` 는 AI Pod 와 같은 설정을 쓴다. 새 RBAC 는 필요 없다(Pod·ConfigMap 권한 그대로).
  - **AI 와의 경합(held)**: desired 에 있는 AI 의 정리 Pod 가 목록에 있었거나 이번 회차에 지웠거나 지우지 못했다면(기록 없는 고아 정리 Pod 포함) 그 AI 는 이번 회차에 조정하지 않고 `soon`(5초)으로 다시 본다 — 정리 Pod 는 지워도 종료 유예 동안 폴더를 비울 수 있어, 완전히 사라진 회차에 AI 를 만든다.
  - **재시도 힌트**: 정리 Pod 가 `Running` 일 때만 `wait`(15초). 시작 전(`Pending`)이거나 정리 Pod 만들기·지우기가 실패하면(거절 포함) 힌트 없이 경고 로그만 남기고 일반 조정 주기(`pollIntervalSeconds`)에 다시 한다 — 풀리지 않는 실패가 조정을 계속 돌리지 않게. 시도 횟수 제한은 없다.
  - **끝**: Succeeded 면 기록→정리 Pod 순으로 지우고(종료 메시지가 `skip` 이면 알림 없이) 로그 `작업 폴더를 지웠습니다`, 관찰 보고에 `작업 폴더를 정리했습니다 — <노드> <크기>` 를 STOPPED 로 6시간 싣는다(메모리에만 — runner 가 다시 뜨면 잃는다). 기록 없는 정리 Pod(취소·삭제가 반쯤 실패한 것)는 돌아온 AI 의 폴더를 지우지 않게 치운다. 노드·시각을 읽을 수 없는 기록은 경고 로그만 남기고 건드리지 않는다.
  - **한계**: 이 기능 전에 떠난 AI 의 폴더는 기록이 없고 노드도 모르므로 정리되지 않는다(관리자가 노드에서 직접 지운다). 고정한 노드가 사라진 경우 등 정리 Pod 가 시작되지 못하면(스케줄·kubelet 수락 전이라 `activeDeadlineSeconds` 가 닿지 않는다) Pending 으로 남은 채 일반 조정 주기마다 다시 살펴볼 뿐 끝나지 않는다 — 관리자가 기록 ConfigMap 과 Pod 를 지운다. 기능을 끄면(`WORK_SWEEP_GRACE_DAYS=0`·pvc) 이미 있는 기록·정리 Pod 는 건드리지 않고 그대로 남는다(알려진 한계) — 끄는 동안 돌아왔다 다시 빠진 AI 의 기록은 옛 `left-at` 이 남아, 다시 켜면 유예가 이미 지났다고 보고 바로 정리될 수 있으니 켜기 전에 오래된 기록 ConfigMap(`genia.works/leftover` 라벨)을 훑는다. 고정한 노드가 죽은 채 정리 Pod 가 만들어진 뒤 AI 가 돌아오면 그 Pod 가 Terminating 에서 끝나지 않아(kubelet 없음) 돌아온 AI 는 정리 Pod 가 사라질 때까지 시작되지 않고 5초마다 다시 살펴본다 — 관리자가 그 Pod 를 강제 삭제한다. 돌아온 AI 가 옛 폴더가 있던 노드와 다른 노드에 뜨면 옛 폴더는 새 AI 가 쓰지 않는데도 그대로 남는다(누수). 정리 이미지는 허용 이미지 목록(`ALLOWED_IMAGE_PREFIXES`)과 무관한 운영자 값이라 클러스터가 받을 수 있어야 한다.
- PVC 는 없을 때만 만든다. ConfigMap 은 Pod 를 만들 때만 쓴다(config.json 에 generation 이 있어 keep 중인 Pod 를 흔들지 않게).
- 메모리 상태는 마지막 desired·AI 별 실패 사유·연속 끝남 기록·끝난 Pod 알림(`finishNotices`)·디스크 예약 생략 기록(`diskSkips`)·작업 폴더를 지운 알림(`sweepNotices`)뿐 — 나머지 기록은 모두 클러스터에 있다.

## env (Helm 차트 `deploy/helm-agent-runner` 가 넣는다)

`WORKS_URL`, `RUNNER_TOKEN_FILE`, `NAMESPACE`, `ALLOWED_IMAGE_PREFIXES`(쉼표), `AGENT_NODE_SELECTOR`·`AGENT_TOLERATIONS`·`AGENT_HOST_ALIASES`(JSON),
`AGENT_WORK_DISK_TYPE`(hostPath·pvc, 기본 hostPath), `AGENT_WORK_HOST_PATH`(기본 /var/lib/genia-agents), `AGENT_STORAGE_CLASS`(pvc 만), `AGENT_CA_CONFIGMAP`(추가 CA ConfigMap — 키 `ca.crt` 를 AI Pod `/run/genia/ca` 에 꽂는다, WP-1276), `AGENT_DISK_REQUEST_ENABLED`(true·false, runner 기본 false·차트 기본 true — 디스크 requests 켜기, WP-2359), `AGENT_DISK_REQUEST_WORK`(쿠버네티스 수량, 비우면 끔·잘못된 값이면 시작 실패, 차트 기본 10Gi), `DIND_STORAGE_LIMIT`(기본 20Gi, 쿠버네티스 수량), `DIND_GC_THRESHOLD_PERCENT`(기본 70 — 사용량이 상한의 이 비율을 넘으면 AI Pod 의 dind-gc 가 정리, WP-1581), `DIND_RESOURCES`(JSON, 기본 requests 250m/512Mi·limits 2/4Gi),
`AGENT_IMAGE_PULL_SECRETS`(쉼표), `AGENT_SERVICE_ACCOUNTS`(JSON `{"<AI id>":"<ServiceAccount>"}`, 기본 `{}` — 클러스터 권한 허용 목록, WP-2135), `SCREEN_ALLOW_INPUT`(true·false, 기본 false — 작업 화면 입력 허용, WP-1277), `TERMINATION_GRACE_SECONDS`(기본 60), `HEALTH_PORT`(기본 8080 — 차트는 넣지 않는다), `CLUSTER_CHECK_SECONDS`(5~300, 기본 30 — 클러스터 다시 보기 간격, 차트는 넣지 않는다), `WORK_SWEEP_GRACE_DAYS`(0~365, 기본 7 — 떠난 AI 의 노드 작업 폴더를 지우기까지 유예 일수, 0 이면 끔, hostPath 일 때만 차트가 넣는다, WP-2358), `WORK_SWEEP_IMAGE`(기본 busybox:1.37 — 정리 Pod 이미지, 셸·rm·du 필요), `QUOTA_NAME`(선택 — 차트가 `quota.enabled` 일 때 넣는다. 이 ResourceQuota 의 남은 여유(hard − used)와 떠 있는 AI 수·`pods` 상한으로 띄울 수 있는 AI 수를 계산해 관찰 보고 첫 묶음의 `quota` 로 싣는다. 없으면 `capacity: null` 을 보내 화면의 묵은 경고를 지운다; runner 의 Role 에 `resourcequotas` get 권한이 필요하다).

로컬 실행은 `pnpm --filter @smart-workplace/workplace-agent-runner start:local`(KUBECONFIG·env 필요). `dev` 스크립트는 일부러 없다 —
루트 `pnpm dev` 가 클러스터를 만지는 runner 를 띄우지 않게.

## 테스트

`pnpm --filter @smart-workplace/workplace-agent-runner test` — k8s·Works 는 `src/testing/fakes.ts` 의 가짜를 끼워 실제 클러스터 없이 돈다.
