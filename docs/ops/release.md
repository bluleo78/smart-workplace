# 릴리스·운영 반영 절차

Gen:iA Works 운영(prod, kubecontext `iacloud-prod-public`, namespace `smart-workplace`) 반영 방법. 설계 배경은 WP-436.

```
① 준비 (/release prepare, 사람 확인)   노트 커밋 → main 머지·push → vX.Y.Z 태그 push
② 빌드 (GitLab CI, 태그에서만)          verify-tag → build-images → checklist → GitLab Release (+ trivy)
③ 반영 (사람, 로컬)                     node deploy/release/release.mjs deploy X.Y.Z
④ 되돌리기·상태                         release.mjs rollback / status
```

- 버전: `v` + semver. 깨지는 변경 → major, 기능 → minor, 수정 → patch(사람이 확정). 태그는 옮기지 않는다 — 잘못 나갔으면 다음 patch.
- 이미지: `docker.io/iacloudops/genia-works-<앱>` (private). 릴리스마다 바뀐 앱만 새로 빌드하고 나머지는 이전 이미지를 승계한다. 운영은 태그가 아니라 **digest** 로 참조한다.
- 릴리스 매니페스트(앱별 repository·digest·원 빌드 버전): GitLab 패키지 `release-manifest/<버전>/release-manifest.json`.
- 노트: `releases/<버전>.md` — web 빌드에 들어가 앱 사용자 메뉴 「새 소식」으로 보인다(반영과 함께 나가고 롤백하면 함께 되돌아간다).
- `release.mjs` 의 kube context: 노트북에서는 `--context` 기본이 `iacloud-prod-public`(명시), 배포 담당 AI 의 Pod 안(`KUBERNETES_SERVICE_HOST` 있음)에서는 `--context` 를 안 주면 `--kube-context`·`--context` 를 모두 빼고 서비스 계정으로 붙는다(WP-2263). Pod 안에서도 `--context` 를 주면 그 값을 쓴다. Pod 안에 kubeconfig(`KUBECONFIG`·`~/.kube/config`)가 있으면 그 current-context 로 붙을 수 있어, `KUBERNETES_SERVICE_PORT` 가 없으면 서비스 계정 설정을 쓸 수 없어 `--context` 없이는 거부한다. Pod 안에서는 붙는 API 서버(`https://<KUBERNETES_SERVICE_HOST>:<KUBERNETES_SERVICE_PORT>`)를 로그에 찍는다.
- 이 문서는 Works 자신의 반영이다. Works 위에서 개발하는 **다른 앱**(예: factory-board)을 배포 담당 AI 로 운영에 내는 연결은 [앱 배포 자동화 연결](deploy-automation.md)(WP-2145).

## ① 준비

Claude 세션에서 `/release prepare` — 범위 수집·버전 제안(`deploy/release/prepare.mjs plan`), 이슈 본문으로 노트 초안, 사람 확정, `releases/<버전>.md` 커밋·머지·push, 마지막 확인 뒤 태그 push. 절차는 `.claude/skills/release/SKILL.md`, 노트 형식·문장은 `docs/ops/release-notes.md`(릴리스 노트 작성 가이드)가 정본이다.

노트만 바뀐 push 와 태그 push 는 pre-push 회귀를 건너뛴다(`scripts/husky/pre-push.sh`). 코드 머지는 워크트리에서 머지 전에 `pnpm test:full` 을 통과시켜 두면, 같은 트리의 main push 에서 회귀를 다시 돌지 않는다.

### WP 버전 연동 (WP-1005)

태그를 push 한 뒤 `/release` 스킬이 genia-works MCP 로 WP 프로젝트에 버전 `vX.Y.Z` 를 만들고(`create_project_meta kind: version`, 이미 있으면 생략) 이번 노트에 담은 이슈의 수정 버전(`update_issue fixVersions`)에 붙인다. 운영 반영 뒤 이슈를 완료할 때 `update_project_meta kind: version status: RELEASED` 로 출시 처리한다. 잘못 출시했으면 `status: UNRELEASED`(자동 롤백 없음). 버전 만들기·출시는 WP 프로젝트 OWNER 권한이라 OWNER 세션에서 한다. 개인 토큰·환경변수(`GENIA_WORKS_*`)는 쓰지 않는다.

## ② 빌드 — GitLab CI (`.gitlab-ci.yml`)

`vX.Y.Z` 태그 push 에서만 돈다(main push 에는 파이프라인 없음 — pre-push 가 이미 회귀를 돌렸다).

| 잡 | 하는 일 |
|---|---|
| verify-tag | 태그 형식, 태그 커밋이 `main`·`hotfix/*` 에 있는지, `releases/<버전>.md` 존재, `marketplace.json` ref(`genia-works--v<버전>`) 태그가 설치 주소(`source.url`)에 있는지, 기준 태그 계산 |
| build-images | 바뀐 앱만 `:sha-<커밋>` 빌드 → 모두 성공하면 `:<버전>` 태그(승계 포함) → digest 검증 → 매니페스트 업로드 |
| checklist | 기준 릴리스 대비 배포 체크리스트 → GitLab Release 본문 |
| gitlab-release | Release 생성(매니페스트·노트 링크) |
| trivy-scan | 취약점·SBOM 기록(실패해도 릴리스를 막지 않는다) |

verify-tag 는 설치 주소(GitHub)로 `git ls-remote` 를 하므로 **github.com 으로 나가는 outbound** 가 필요하다(WP-2138). GitLab 자체 서명 인증서는 러너가 넘기는 CA 로 믿되, `http.sslCAInfo` 가 기본 번들을 대체하는 까닭에 시스템 CA 를 덧붙여 둔다(`.gitlab-ci.yml` `trust-gitlab-ca`) — 덧붙이지 않으면 태그가 제대로 있어도 모든 릴리스가 막힌다. 설치 주소 접속이 길게 멈추지 않도록 `ls-remote` 에 60초 시간 제한이 걸려 있고(`verify-tag.mjs` `LS_REMOTE_TIMEOUT_MS`), 잡 제한 시간도 15분으로 짧게 잡아 두었다(WP-2138 리뷰 후속).

프로젝트 CI/CD 변수(Protected, `v*` 는 Protected tag): `DOCKERHUB_USERNAME`·`DOCKERHUB_TOKEN`(iacloudops push), `DHI_USERNAME`·`DHI_TOKEN`(dhi.io 베이스 pull). 비밀값 백업은 아래 「비밀값 백업·복구」. *(GitLab 설정·첫 파이프라인 검증은 WP-442)*

### 전체 재빌드 (WP-1589)

승계한 앱은 기준 릴리스의 이미지를 그대로 쓰므로, 앱 파일이 바뀌지 않으면 베이스 이미지(`dhi.io/...`)와 OS 패키지(apt)의 보안 갱신이 들어가지 않는다. npm·Gradle 의존성은 lockfile·빌드 파일을 고쳐야 바뀐다. 전체 재빌드로는 바뀌지 않는다. 다음 경우에는 그 릴리스를 승계 없이 전부 새로 빌드한다.

- 한 달에 한 번
- 운영 이미지 검사(trivy)에서 고칠 수 있는 CVE 가 베이스나 시스템 패키지에서 나왔을 때

방법: 주석 태그 메시지에 `rebuild-all` 한 줄을 넣는다. 파이프라인 변수를 쓰지 않으므로 프로젝트 설정과 무관하고, 태그에 기록이 남는다.

```bash
git tag -a vX.Y.Z -m "vX.Y.Z" -m "rebuild-all" <노트 커밋>
# 지난 전체 재빌드 찾기
git tag -l 'v*' --sort=-v:refname --format='%(refname:short) %(contents)' | grep -m1 rebuild-all
```

build-images 가 `--rebuild-all` 로 돌아 캐시 없이(`--pull --no-cache`) 모든 앱을 빌드하고, 사유에 `rebuild-all` 을 붙인다. 매니페스트·체크리스트의 기준 릴리스는 그대로 남는다. 모든 앱의 digest 가 바뀌므로 반영 때 모든 앱이 롤링 재시작된다. 작업 공간 이미지는 반영 뒤 API 가 기동하고 약 2분 뒤 쉬는 AI Pod 부터 바뀌고, 일하는 Pod 는 하던 일을 마치고 쉴 때 바뀐다(WP-1706). 플러그인 버전 비교는 배포가 `AGENT_PLUGIN_VERSION` 을 넣을 때만 하고 비면 이미지 digest 만 비교한다(전달은 WP-1707).

## ③ 반영

```sh
git fetch origin --tags
export CI_API_V4_URL=https://<gitlab>/api/v4 CI_PROJECT_ID=<id> GITLAB_TOKEN=<read_api 토큰>   # 매니페스트 다운로드
node deploy/release/release.mjs deploy 0.9.0
```

`deploy` 가 하는 일:
- 반영 전: 필수 Secret 존재·인계 상태 확인, 운영 릴리스 대비 체크리스트 출력 → ⚠(새 앱·Helm 에 없는 새 환경변수·마이그레이션·Helm 변경)가 있으면 확인 질문(`--yes` 로 생략).
- 태그 지점의 차트(`git archive v0.9.0 deploy/helm`)로 `helm upgrade --install --server-side=true --force-conflicts --wait --timeout 15m`(`--force-conflicts` 는 server-side apply 에서만 쓸 수 있어 `--server-side=true` 를 함께 준다). `--atomic` 은 쓰지 않는다(자동 롤백이 마이그레이션 뒤 스키마와 어긋날 수 있어 사람이 판단).
- 운영 리소스를 kubectl 로 직접 고치지 말고 차트를 고친다. 고쳐도 다음 반영 때 차트 값으로 덮인다(`--force-conflicts` — 차트가 정한 필드는 kubectl 이 가져간 소유도 helm 이 되찾는다. `rollback` 도 같다(단 `--force` 로 전환 이전 리비전으로 갈 때는 붙이지 않는다). 차트에 없는 필드를 kubectl 로 더했으면 그대로 남으니 차트에 옮기거나 kubectl 로 지운다, WP-2953).
- 반영 뒤: 앱 파드 이미지 digest = 매니페스트, api `/actuator/info`·web/admin `/version.json` 버전 = 원 빌드 버전. 어긋나면 종료 코드 1 + 다음 행동 안내.
  - 차트 값으로 켜고 끄는 앱(카탈로그 `optional: true` — 지금은 `stt`)은 살아 있는 파드가 하나도 없으면 꺼진 것으로 보고 건너뛴다(`status` 의 일치 열은 `-`). 파드가 있는데 준비되지 않았거나 digest 가 다르면 다른 앱처럼 실패다. 켰는데 파드가 아예 만들어지지 않은 경우도 「꺼짐」으로 보이므로, 켠 릴리스는 `status` 가 「일치」인지 확인한다.

체크리스트에서 볼 것:
- **새 앱** — 차트에 Deployment·Service·NetworkPolicy 가 있는지(converter 처럼 빠진 채 나가지 않게).
- **새 환경변수** — 기본값이 없으면 `smart-workplace-secrets` 나 차트 env 에 먼저 넣는다(Secret 은 아래 절차로 바꾸고 해당 앱 재기동).
- **마이그레이션** — 롤백해도 스키마는 되돌아가지 않는다. 이전 앱과 호환되지 않는 변경이면 롤백 계획을 먼저 세운다.

### WP-2230 릴리스 롤링 주의

WP-2230 릴리스를 반영하는 동안에는 모든 API 파드가 새 버전이 될 때까지 워크플로우 게시를 미룬다. 옛 파드는 역할의 구성원(members)을 게시본 모델 JSON 에서 읽는데, 새 파드는 그 값을 비워 둔 채 게시하므로(담당은 workflow_assignment 표로 옮겨짐) 그 사이에 게시하면 옛 파드에서 역할 담당이 비어 보인다.

## ④ 되돌리기·상태

```sh
node deploy/release/release.mjs status      # 리비전·릴리스·앱별 digest 일치
node deploy/release/release.mjs rollback    # 마지막 정상 리비전으로(확인 질문)
```

- 반영이 실패해 새 리비전이 `failed` 로 남았으면 `rollback` 은 그 직전 정상(`deployed`) 리비전을 다시 적용한다. 새 리비전이 안 생긴 실패(렌더 오류 등)는 운영이 그대로이니 롤백하지 않는다 — `deploy` 출력이 어느 쪽인지 알려 준다.
- 전환 이전 리비전(values 에 `release.version` 이 없는, `:latest` 시대)으로는 되돌리지 않는다(`--force` 없이는 거부). 이유는 `deploy/helm/README.md`.
- 롤백한 뒤 다시 `rollback` 하면 방금 되돌린 새 릴리스로 앞으로 간다(Helm 기본 동작) — 출력의 ⚠ 를 확인한다.

## 빌드가 실패한 태그

태그 파이프라인이 실패하면(이미지 `:<버전>`·매니페스트·Release 가 없음) 태그는 지우거나 옮기지 않고 **버린 릴리스**로 적은 뒤 다음 patch 로 다시 낸다(WP-454).

1. 원인을 고친다(예: v0.9.1 — db 빌드 이미지의 apt 의존성 충돌 → 빌드 이미지 digest 갱신).
2. `deploy/release/abandoned-releases.json` 에 `"<버전>": "<날짜·사유>"` 를 더한다. 이 파일에 적힌 버전은 verify-tag·build-images·`prepare plan` 이 기준에서 빼고(그 위에서 승계할 digest 가 없다), 다시 태그할 수 없으며, plan 은 그 번호를 제안하지 않는다.
3. 노트 `releases/<버린 버전>.md` 는 다음 버전 이름으로 옮긴다(나가지 않은 버전이 「새 소식」에 남지 않게).
4. `/release prepare` 로 다음 버전을 낸다.

실패한 태그의 파이프라인은 다시 돌리지 않는다(그 커밋에는 이 목록이 없어 막히지 않는다). verify-tag 는 버린 버전의 노트(`releases/<버린 버전>.md`)가 남은 태그도 거부한다.

이 기록 없이 다음 태그를 찍으면 기준이 실패한 태그가 되고, 그 매니페스트가 없어 build-images 가 멈춘다.

## 핫픽스

운영 릴리스에 급한 수정만 얹을 때: `hotfix/<새 버전>` 브랜치를 운영 태그에서 만들어 수정 → 노트 → 태그(스킬 4절). CI 는 `hotfix/*` 의 태그도 받는다. 노트 파일은 main 에도 cherry-pick 한다.

## 비밀값 백업·복구

클러스터 Secret 은 Helm 밖에 있다(목록·생성 명령은 `deploy/helm/README.md`). 원본은 GitLab CI 의 file 타입 Protected 변수에 둔다.

| Secret | GitLab 변수 |
|---|---|
| `smart-workplace-secrets` | `HELM_APP_SECRETS_ENV` (KEY=VALUE 줄) |
| `dockerhub-pull` | `DOCKERHUB_USERNAME`·`DOCKERHUB_TOKEN` |
| `genia-works-internal-tls` | `TLS_INTERNAL_CRT`·`TLS_INTERNAL_KEY` |

복구: 변수 값을 파일로 받아 README 의 `kubectl create secret …` 를 실행한다. 값을 바꿨으면 GitLab 변수도 함께 고친다(둘이 어긋나면 복구 때 옛 값이 살아난다). `ENCRYPTION_MASTER_KEY` 는 절대 새로 만들지 않는다.

## 첫 전환 기록 (v0.8.0 → v0.9.0, WP-445, 2026-10-17 완료)

전환 전 운영은 `~/k8s/smart-workplace` 차트 + ghcr `:latest` 이미지(Helm 리비전 13)였다. 한 일:

1. 기준 릴리스 시드: `v0.8.0` = a5d66d059(전환 전 운영 이미지를 빌드한 커밋, converter 만 76c64fc5c 빌드). 운영 파드의 imageID 9개를 `seed-baseline.mjs --upload` 로 Docker Hub `:0.8.0` 에 재빌드 없이 복사.
2. `/release prepare` 로 v0.9.0 노트·태그 → GitLab 빌드(8개 빌드, db 승계).
3. 전환 전 확인: 리비전 13 매니페스트 ↔ 이 차트 렌더 비교(차이는 이미지 주소·pull 정책·pull secret·Secret 제외뿐 — selector·volumeClaimTemplates·env 동일), `dockerhub-pull` 생성 뒤 모든 v0.9.0 digest 를 각 앱 노드에서 임시 파드로 받아 봄(미리 받아 두기도 겸함).
4. 임시 namespace 리허설(Helm 4.2): Secret 인계 뒤 Secret 없는 차트 upgrade 에도 Secret 이 남음, Certificate·PVC 가 있어도 `--wait` 정상.
5. Secret 인계 → `release.mjs deploy 0.9.0 --current 0.8.0` → 리비전 14, 약 1분. db 가 처음으로 이미지가 바뀌어 한 번 재시작했고, 그 사이 api 새 파드가 DB 연결 실패로 3번 재시작한 뒤 정상 기동했다(이후 db 가 바뀌지 않는 릴리스에서는 재시작 없음).

**전환 자체를 되돌려야 할 때(비상, v0.9.0 이 운영일 때만)**: `node deploy/release/release.mjs rollback --force` — 리비전 14 → 13(전환 전)으로 간다(확인 질문·경고·15분 대기 포함, 맨 `helm rollback` 은 쓰지 않는다). 리허설에서 이 rollback 이 인계한 Secret 을 다시 Helm 소유로 가져가며(keep 주석은 남음) 정상 동작함을 확인했다. 알아 둘 것:
- Secret 값이 **리비전 13 의 차트 값으로 덮인다** — 10-17 이후 `smart-workplace-secrets` 값을 바꿨다면(WP-447 등) 옛 값으로 돌아가므로 rollback 뒤 새 값을 다시 넣는다.
- db 이미지가 ghcr 로 돌아가 db 가 한 번 재시작한다(전환 때처럼 DB 잠깐 중단, api 재시작 몇 번).
- 다시 전환하려면 README 「Secret 인계」를 다시 실행하고 `release.mjs deploy 0.9.0 --current 0.8.0`(리비전 13 계열에는 release.version 이 없다).
- **v0.9.0 다음 릴리스가 반영되면 이 경로는 금지**다 — 그 사이 마이그레이션이 생기면 옛 api 가 새 스키마에서 돈다. 그때부터는 새 체계 릴리스끼리만 `release.mjs rollback`.
- 옛 `~/k8s` 차트로 `helm upgrade` 하는 것은 인계한 Secret 의 소유권 오류로 실패한다.

옛 배포 경로(`scripts/deploy.sh`·`scripts/update.sh`·`docker-compose.prod.yml`)는 전환 뒤 지웠다. ghcr 의 옛 이미지 패키지는 비상 rollback(리비전 13 이 참조) 때문에 다음 릴리스가 안정될 때까지 둔다.
