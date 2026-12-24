# CLAUDE.md (workplace-api)

루트 [CLAUDE.md](../../CLAUDE.md) 와 함께 본다. 본 문서는 백엔드 단독 사항만 다룬다.

## 이 앱의 목적

Smart Workplace 의 **모듈러 모놀리스 백엔드**. identity(인증·권한·감사·파일) 코어와 이슈 트래커·이슈 컨텍스트 chat·팀 채팅 messaging 도메인 모듈을 제공한다.

새 도메인 모듈을 추가할 때의 원칙: 같은 프로세스 안에 모듈로 추가하고, 다른 도메인 패키지를 직접 import 하지 않는다 (`global` 만 의존, 도메인 간 통신은 이벤트).

예외(WP-2340): `devlink` 는 **읽기 조회·프로젝트 설정 권한 확인·MR 열림 시 이슈 자동 시작(WP-2343, 이슈 상태 쓰기 — global 포트 `IssueIntegrationStatusPort` 로 한다(WP-2367))** 을 위해 `agentruntime`(AI 저장소 토큰 — `AgentRepoCredentialService`·`AgentRepoCredentialRepository`·`RepoHosts`), `issue`(`IssueService.resolveAccessibleIssueId` 접근 확인·`IssueHistoryRepository`·`IssueHistoryEventType`·`IssueKeys` 이력 기록), `project`(`ProjectMemberRepository`·`MemberResponse` 멤버 AI 판별, `ProjectAccessGuard` 프로젝트 설정 API(WP-2343)의 접근 확인 — 저장소 주소 PATCH 와 같은 권한 규칙을 재사용하고 중복 구현하지 않는다), `user`(`UserKind`)를 직접 import 한다. 이슈 접근 권한·이력 형식·토큰 선택 규칙을 두 군데 복제하지 않으려는 것이다 — 새 import 를 늘리지 말고, 늘어나면 global 포트로 돌린다.

예외(WP-2991): `drive.m365` 는 캘린더와 같이 M365 토큰·계정 처리를 재사용하려고 `mail`(`SharePointTokenService`·`GraphApiClient`·`EmailAccountRepository.GraphAccountRef`·mail 예외)을 직접 import 한다 — import 를 더 늘리지 않는다. 자격증명 복호화 실패(`errors.code`)는 `MailExceptionHandler` 의 `@RestControllerAdvice` 범위를 `drive.m365` 까지 넓혀 메일과 같은 응답으로 나간다(별도 처리기·import 없음).

예외(WP-3036): `issue` 는 반복 일정 계산·공휴일 건너뛰기를 위해 `calendar.service` 의 `RecurrenceExpander`(기존)·`HolidayService`(읽기 전용)·`CompanyHolidayService`(읽기 전용 `between` — `IssueRecurrenceSkipDays`, WP-3037)를 직접 import 한다 — 공휴일 표·회사 휴무일·반복 전개를 두 벌로 두지 않으려는 것이다. import 를 더 늘리지 않는다.

예외(WP-3172): `mail` 은 보낼 때 앱 링크를 공유 범위대로 바꾸려고 `drive.service` 의 `DriveShareLinkService.previewCard`·`DriveSharePreview`·`DriveSharePreviewMeta`·`DriveShareTarget`(모두 읽기 전용)을 직접 import 한다 — 공개 판정과 종류 이름을 두 벌로 두지 않으려는 것이다. import 를 더 늘리지 않는다.

예외(WP-3233): `calendar` 는 회의록 사실 줄(일시·장소·참석)을 주려고 `wiki.recording.minutes` 의 포트 `MeetingFactsSource`·`MeetingFactsSource.Meeting`(읽기 전용)을 직접 import 해 구현한다(`CalendarMeetingFactsSource`) — 노트에 이어진 일정을 고르는 규칙을 wiki 가 calendar 저장소를 읽어 두 벌로 두지 않으려는 것이다. 허용 타입은 `CalendarWikiBoundaryArchTest` 가 지킨다. import 를 더 늘리지 않는다.

## Commands

```bash
# 실행
./gradlew bootRun --args='--spring.profiles.active=local'   # 로컬 서버 (port 6060)
./gradlew build                                              # 빌드 (테스트 포함)
./gradlew build -x test                                      # 테스트 제외 빌드

# 테스트
./gradlew test                                                            # 전체
./gradlew test --tests "com.workplace.auth.service.AuthServiceTest"       # 단일 클래스
./gradlew test --tests "*.AuthServiceTest.login_success"                  # 단일 메서드
./gradlew test --tests "com.workplace.auth.*"                             # 패키지 와일드카드
./gradlew test jacocoTestReport                                           # + 커버리지
./gradlew archTest                                                        # ArchUnit 검사만(com.workplace.architecture, 별도 JVM — WP-2994)
./gradlew archTest --tests "*JacksonArchTest"                             # ArchUnit 단일 클래스(test --tests 로는 0건 통과)

# jOOQ codegen (Docker 데몬 필요, 로컬 DB 불필요 — Testcontainers)
./gradlew generateJooq                                       # → src/main/generated/
```

테스트는 Testcontainers 로 격리 DB 자동 기동(Docker 데몬만 필요). `bootRun` 은 dev DB(5434) 필요 → `pnpm db:up`.

Gradle 데몬 힙은 `gradle.properties` 가 정하며 낮추지 않는다(낮추면 `compileTestJava` 가 GC thrashing 으로 멈춘다, WP-3269). `GRADLE_USER_HOME`(기본 `~/.gradle`)의 `gradle.properties` 에 `org.gradle.jvmargs` 가 있으면 그 값이 저장소 값을 덮으므로 두지 않는다.

## Architecture

패키지 베이스: `com.workplace`. Feature-sliced 모듈 구조, 각 모듈은 `controller/` → `service/` → `repository/` + `dto/`, `exception/`.

### Modules

기능 위치를 찾을 때는 `src/main/java/com/workplace/<모듈>` 부터 검색한다. 이름을 바꾸거나 시그니처·이벤트·포트를 고칠 때는 api 전체에서 사용처를 확인한다.

| Module | 책임 |
|--------|------|
| `auth` | 가입·로그인·토큰 갱신·로그아웃(JWT)·로그인 실패 횟수 제한(`login_attempts`), SSO(`sso`)·외부 앱 OAuth 연결(`oauth`)·개인 API 토큰, AI 관리 API(AI 등록·삭제·목록 그룹·AI 키·제공자 연결·모델 목록)와 개인·공용 비서 설정·워크스페이스 AI 설정. AI 가 쓰는 모델 계정은 `agentaccount` |
| `user` | 사용자 CRUD·프로필·아바타·비밀번호 변경·역할 할당·활성 전환, 사용자 그룹(조직도), 본인 화면 설정·AI 사용 설정, AI 사용자·AI 목록 그룹의 저장(API 와 AI 삭제 절차는 `auth`) |
| `role` | 역할 CRUD·권한 할당. 시스템 역할(ADMIN/USER) 수정 불가 |
| `permission` | 권한 목록 조회. 코드 형식 `{resource}:{action}` (예: `user:read`) |
| `tenant` | 테넌트·소속(membership) 저장·조회와 테넌트 전원에게 보내는 실시간 이벤트의 수신자 계산. 테넌트 생성·정지·삭제는 `platform`, 워크스페이스 안 구성원 추가·정지는 `user` |
| `platform` | 운영자 콘솔(`/api/platform`) — 운영자 로그인, 테넌트 생성·정지·삭제·영구 삭제·구성원 추가·저장 한도, 전역 사용자 조회 |
| `member` | 구성원 디렉터리 — 지금 테넌트의 구성원 조회 전용(`member:read`). 계정 관리는 `user` |
| `audit` | 행위 감사 로그 (JSONB 메타) |
| `file` | 업로드 파일의 메타·바이너리 저장(디스크/오브젝트 스토리지)·임시 업로드·썸네일(본문 추출은 `fileai`, 문서 PDF 변환은 `filepreview`) |
| `fileai` | 파일 본문 추출·요약·임베딩, 옛 첨부 추출 백필(도메인이 `ExtractionBackfillSource` 구현), HTML 업로드 파일 보안 점검(노트 안 HTML 은 `wiki`), 첨부를 AI 입력용 텍스트·이미지로 읽기 |
| `filepreview` | 문서(HWP·PPT·DOC 등)를 PDF 로 변환해 보여 주는 미리보기 — 드라이브·첨부·메일 공용 변환 상태 관리 |
| `drive` | 드라이브 — 공간·폴더·파일·버전·휴지통·검색·공유 링크·나눠 올리기·용량 한도, 이슈·챗·메시지에 파일 연결과 백링크, M365 연동(`m365`) |
| `health` | `/api/v1/health`, Actuator 헬스 |
| `global` | SecurityConfig, JwtAuthenticationFilter, GlobalExceptionHandler, `@RequirePermission`, 공통 DTO, EncryptionService(AES-256-GCM) |
| `home` | 홈 대시보드(위젯 배치·내 담당/워치 이슈 활동)·AI 우선순위 항목, 홈 AI 챗(대화 세션·첨부·추천 질문·AI 제안 확인 카드), AI 메모리(개인·공용), 앱 링크 카드 |
| `project` | 프로젝트 CRUD·멤버·권한·custom field |
| `issue` | 이슈 CRUD·상태/우선순위/유형·subtask·의존성·관계(관련·중복·복제·원인, 다른 프로젝트 포함)·외부 링크(Jira 등 URL)·다중 assignee·이벤트 발행 · AI 워크플로우 정의·실행(`workflow`) · 관계 유형 관리(`/admin/issue-relation-types`, `issue_relation_type:manage`) · 관리자·프로젝트 소유자용 가져오기(`/import/issues`·외부 링크 포함, 모두 가져온 뒤 `/import/relations` 관계 일괄, 이관 때 남긴 PARENT_EPIC 외부 링크를 부모로 바꾸는 `/admin/issues/parent-epic-links/convert`, 사용법 docs/integrations/issue-import-api.md) |
| `label` | 라벨 CRUD·이슈 라벨링 |
| `component` | 프로젝트 구성요소 목록 관리와 구성요소별 담당자 자동 지정 설정 |
| `version` | 프로젝트 버전 목록 관리와 출시·출시 취소 |
| `milestone` | 프로젝트 마일스톤 CRUD |
| `cycle` | 프로젝트 사이클 CRUD·완료 처리 |
| `watcher` | 이슈 워처(구독) |
| `view` | Saved View — 필터 조건 저장·공유 |
| `chat` | 이슈 컨텍스트 채팅 — 메시지·@멘션·읽음·수정/삭제·SSE, AI/담당자 양방향 |
| `messaging` | 팀 채팅 — 공개/비공개 채널·CRUD·탐색·멤버 역할(OWNER/ADMIN/MEMBER)·메시지·SSE (Phase 1·2) |
| `devlink` | GitLab 저장소 주기 조회(2분)로 이슈 키가 든 브랜치·커밋·MR 을 이슈에 연결 저장 · 이슈 개발 정보 API (WP-2302) · 프로젝트 개발 연동 설정 API(`/projects/{key}/dev-sync`, WP-2343) |
| `agentaccount` | AI 가 쓰는 모델 계정(키·로그인) — 등록·그룹·AI 에 묶기·사용량 조회·로그인 갱신. AI 별 제공자 연결(provider credential)은 `auth` |
| `agentruntime` | AI 작업 공간(Pod) 띄우기 — 실행 템플릿·위치·켜기/끄기, runner 와 상태 주고받기, 저장소 토큰, 작업 화면 |
| `airun` | AI 호출의 처리 기록(`ai_run`)·호출 시간 상한·AI 처리 용량(슬롯·대기열) 1분 기록과 관리자 「AI 현황」. AI 를 띄우는 일은 `agentruntime` |
| `action` | AI 확인 카드 승인 공용 실행기 — actionType 에 따라 도메인 액션을 호출자 권한으로 실행 |
| `approval` | 전자결재 — 양식·결재선·문서 상신·처리(승인·동의·반대·반려·보류·회수)·첨부 |
| `board` | 게시판 — 게시글·초안·댓글·첨부·필독 확인 |
| `calendar` | 캘린더 — 일정·참석자·반복·리마인더·태그·공휴일·회사 휴무일·외부 캘린더 동기화 |
| `contacts` | 연락처 — 구성원과 외부 연락처를 합친 목록, 외부 연락처 관리·즐겨찾기 |
| `mail` | 메일 — 계정 연결(IMAP·M365)·동기화·읽기·폴더·이동·삭제·작성·발송 대기열·첨부·서명·일정 초대 응답, AI 분류·요약·할 일 제안 |
| `wiki` | 노트 — 공간·페이지·공유·버전 기록·첨부·검색·AI 작성·요약, 녹음 회의록(`recording`), 프로젝트·개인 보고(`report`) |
| `notify` | 알림 인박스·알림 설정·웹 푸시. 도메인 이벤트를 받아 알림을 만든다 |
| `search` | 통합 검색 팔레트 — 드라이브·메시지·메일·AI 대화·게시글 검색 API |
| `help` | 도움말 — 매뉴얼 색인·의미 검색·절 조회·사용 지표 |

### 데이터 접근: jOOQ (not JPA)

- Repository 는 `DSLContext` 로 type-safe SQL 작성
- 코드젠 결과: `src/main/generated/` (public 스키마)
- 빌드와 codegen 은 분리(`generateSchemaSourceOnCompilation = false`) — 스키마 변경 후 명시적으로 `./gradlew generateJooq`
- Flyway 마이그레이션: 경로·번호·작성 규칙은 아래 「Flyway Rules」
- pgvector(V110, `vector` 타입) 사용 — 코드젠/테스트 이미지는 반드시 `pgvector/pgvector:pg18` 이어야 함

### Auth & Permission

- **JWT**: HS384. Access 30분(응답 body), Refresh 7일(HttpOnly 쿠키)
- **`@RequirePermission("code")`**: 컨트롤러 메서드/클래스에 선언, `PermissionInterceptor` 가 검증. `/api/v1/**` 에서만 동작한다
- **공개 엔드포인트**: 로그인 없이 열리는 경로와 메서드는 `global/config/SecurityConfig.java` 의 `permitAll()` 이 정한다. 아래는 묶음별 대표일 뿐이니 전체는 거기서 확인한다. `/api/v1/**` 는 거기서 따로 열지 않으면 인증이 필요하다
  - 로그인 전에 부르는 것: `/api/v1/auth/{signup,signup-available,login,refresh}`, `GET /api/v1/auth/sso/{status,start,callback}`(WP-48), `POST /api/v1/oauth/{register,token}`, 운영자 콘솔 `/api/platform/auth/{login,refresh}`
  - 주소에 든 토큰·해시가 곧 권한인 것: `/api/v1/public/` 아래의 공개 링크(드라이브·노트 공유, 캘린더 구독 등 — 접두사째 연 것이 아니라 링크 종류마다 따로 연다), 프로필 아바타 이미지 `GET /api/v1/avatars/**`
  - 다른 방법으로 인증하는 것(컨트롤러·WebSocket 핸드셰이크가 직접 검증): AI 처리 기록 수신 `POST /api/v1/internal/ai-runs`, AI 작업 화면 WebSocket `GET /api/v1/admin/agent-screen`·`GET /api/v1/internal/agent-screen/**`
  - 상태 확인: `GET /api/v1/health`
  - `/api/v1`·`/api/platform` 밖의 경로 전부(`anyRequest().permitAll()`): `/internal/**`(컨트롤러가 내부 토큰을 직접 검증), `/actuator/{health,info}`, `/.well-known/oauth-authorization-server` 등. `SecurityConfig` 에 하나씩 나오지 않으니 컨트롤러 매핑·actuator 설정에서 찾고, 새로 만들면 `@RequirePermission` 이 동작하지 않으니 컨트롤러가 인증을 직접 검사한다
- **SSO(WP-48)**: 전역 멀티테넌트 Entra 앱(`SSO_M365_*`). 세션에 `amr=sso` → SSO 켜진(`tenant.sso_enabled`) 워크스페이스만. 설계: `docs/superpowers/specs/2026-09-29-m365-sso-login-design.md`
- **`Authentication.getPrincipal()`**: `Long userId`

### Encryption

`EncryptionService` (global/security): AES/GCM/NoPadding, 12바이트 IV, 256비트 키. 출력 `Base64(iv:ciphertext)`. 민감 설정 암호화에 사용. local/test 프로파일은 하드코딩된 개발용 키.

## Configuration

| Profile | DB | Notes |
|---------|----|-------|
| `local` | `workplace` (localhost:5434) | 개발 |
| `test`  | `workplace_test` (Testcontainers, 랜덤 포트) | 통합 테스트 격리 |

환경변수 (프로덕션 필수): `JWT_SECRET` (Base64 256비트 이상), `ENCRYPTION_MASTER_KEY` (Base64 32바이트), `WORKPLACE_AI_AGENT_TOKEN` (AI Agent 내부 통신 토큰 — 기본값 없음, 미설정 시 기동 실패).

## Testing

- 모든 테스트는 `IntegrationTestBase` 상속 (`@SpringBootTest` + `@ActiveProfiles("test")`)
- Mockito + `spring-security-test` 사용
- JDK 25 호환 JVM args 는 `build.gradle.kts` 에 설정됨
- JaCoCo: `build/reports/jacoco/test/html/index.html`. jOOQ 코드젠/DTO/Exception 제외
- 현재 커버리지: Line ~81% / Class ~97%

## Local DB Access

```bash
# 컨테이너 이름: smart-workplace-db-1 (dev). 테스트는 Testcontainers 가 격리 DB 자동 기동(상시 컨테이너 없음)
# 유저: app / 비번: app

# psql 접속
docker exec -it smart-workplace-db-1 psql -U app -d workplace

# "user" 는 예약어 — 반드시 큰따옴표
docker exec smart-workplace-db-1 psql -U app -d workplace -c 'SELECT * FROM "user";'
```

주의: `pnpm db:reset` 은 모든 데이터를 삭제. 데이터 보존이 필요한 경우 절대 사용 금지.

## Flyway Rules

- 마이그레이션 경로: `src/main/resources/db/migration/V{n}__*.sql`, 번호 순차 증가 — 새 번호는 `git fetch` 뒤 origin/main 과 지금 브랜치의 `V` 파일 중 숫자가 가장 큰 번호 다음
- 적용은 `./gradlew bootRun` 이 자동 수행. 적용 후 `./gradlew generateJooq` 로 코드 재생성
- **롤링 배포 호환(expand/contract)**: 구·신 버전이 공존해도 구 코드가 새 스키마에서 동작해야 한다 — 삭제·rename·NOT NULL·제약 강화는 다음 배포로. 상세는 [코딩 컨벤션 — DB 마이그레이션](../../docs/CODING_CONVENTION.md#db-마이그레이션--롤링-배포-호환expandcontract)
- 머지된 마이그레이션 파일은 수정 금지 (checksum 변경 → 다른 환경 검증 실패). 정정은 V{n+1} 로
- `flyway_schema_history` 직접 INSERT/UPDATE 금지 (가짜 checksum → 부팅 시 validation 실패)
- 시스템 역할(ADMIN/USER/AGENT)에 권한을 부여하는 마이그레이션은 tenant#1 만이 아니라 **모든 테넌트**의 해당 역할(`r.name` + `is_system`)을 대상으로 하고, 신규 테넌트 시드 상수(`TenantProvisioningService` 의 USER/AGENT 목록)도 함께 갱신한다 — 빠뜨리면 신규 테넌트 권한이 약해진다(WP-104). `NewTenantProvisioningTest` 가 tenant#1 과의 집합 일치를 검증
- `flyway clean`, `pnpm db:reset`, `baseline-version` 다운그레이드, `flyway repair`, `--no-verify` 는 사용자 명시 승인 후에만

## Key Conventions

- **한국어 주석 필수**: 클래스·메서드·주요 로직 (Javadoc/인라인). 상세는 루트 [코딩 컨벤션](../../docs/CODING_CONVENTION.md)
- 새 모듈은 기존 구조를 따름: `controller/service/repository + dto/exception`
- `@RequirePermission` 은 메서드/클래스 레벨 모두 지원
- Spotless(Google Java Format 1.34.1) — `./gradlew spotlessApply` 로 자동 포맷

## AI 화면 컨텍스트 (WP-54)

`HomeChatRequest.screenContext`(`home/dto/AiScreenContext.java`, Bean Validation 상한) → `ChatRequest.screenContext` 로 1:1 전달한다. DB 에는 저장하지 않는다.
