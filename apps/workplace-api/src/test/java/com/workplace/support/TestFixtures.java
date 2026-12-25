package com.workplace.support;

import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.TENANT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;

import com.workplace.auth.service.AiAgentCredentialService;
import com.workplace.file.storage.FileStore;
import com.workplace.user.dto.AgentUsernames;
import com.workplace.user.dto.UserKind;
import java.util.Collection;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.impl.DSL;

/**
 * 통합 테스트용 공용 픽스처 헬퍼. 여러 태스크(resolver/service 테스트)가 재사용한다.
 *
 * <p>username/email 유니크는 프로세스 단위 {@link AtomicLong} 카운터로 접미사를 만들어 보장한다 — Date.now 같은 시계 의존 없이
 * 결정적·단조 증가. 카운터는 매 JVM 실행마다 0에서 시작하므로, 이전 실행이 정리하지 못하고 남긴 행(비-@Transactional 테스트가 commit 한 user
 * 등)과 낮은 번호에서 충돌할 수 있다 → INSERT 를 onConflictDoNothing + 재시도로 감싸 잔존 행을 건너뛴다 (테스트 DB 재생성에 의존하지 않는다).
 */
public final class TestFixtures {

  /** 테스트 전반에서 username/email 유니크를 보장하는 프로세스-와이드 카운터. */
  private static final AtomicLong SEQ = new AtomicLong();

  /** 프로젝트 키 접두 뒤에 반드시 남겨야 하는 무작위 자리 수의 최소값. */
  private static final int MIN_RANDOM_KEY_CHARS = 6;

  /** 프로젝트 키 최대 길이(프로젝트 키 규칙 ^[A-Z][A-Z0-9]{1,9}$). */
  private static final int MAX_PROJECT_KEY_LENGTH = 10;

  /** 프로젝트 키 접두 형식 — 대문자로 시작하는 대문자·숫자. */
  private static final Pattern KEY_PREFIX = Pattern.compile("^[A-Z][A-Z0-9]*$");

  /** 프로젝트 키 무작위 자리에 쓰는 글자(36가지). */
  private static final String KEY_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

  /**
   * 웹·채팅에서 복사하며 묻는 보이지 않는 문자(WP-1721) — 소스에 문자 그대로 두면 보이지 않으므로 코드값으로 만든다. NBSP(U+00A0)·좁은
   * NBSP(U+202F)·폭 없는 공백(U+200B)·BOM(U+FEFF).
   */
  public static final String NBSP = String.valueOf((char) 0x00A0);

  public static final String NNBSP = String.valueOf((char) 0x202F);

  public static final String ZWSP = String.valueOf((char) 0x200B);

  public static final String BOM = String.valueOf((char) 0xFEFF);

  private TestFixtures() {}

  /** {@link #uniqueProjectKey(String, int)} 를 최대 길이(10)로 부른다. */
  public static String uniqueProjectKey(String prefix) {
    return uniqueProjectKey(prefix, MAX_PROJECT_KEY_LENGTH);
  }

  /**
   * 접두 + 무작위 대문자·숫자로 length 자리를 채운 테스트용 프로젝트 키를 만든다.
   *
   * <p>접두 + UUID 4자(65,536가지)는 공유 테스트 DB 에 남은 프로젝트와 풀테스트에서 겹쳐 ProjectConflictException 으로 가끔
   * 실패했다(WP-2162). 그래서 가능한 한 길이를 채워 무작위 자리를 늘린다.
   *
   * @throws IllegalArgumentException 접두가 형식에 어긋나거나, 길이가 10 을 넘거나, 무작위 자리가 6 미만일 때
   */
  public static String uniqueProjectKey(String prefix, int length) {
    if (prefix == null || !KEY_PREFIX.matcher(prefix).matches()) {
      throw new IllegalArgumentException("프로젝트 키 접두는 대문자로 시작하는 대문자·숫자여야 한다: " + prefix);
    }
    if (length > MAX_PROJECT_KEY_LENGTH || length - prefix.length() < MIN_RANDOM_KEY_CHARS) {
      throw new IllegalArgumentException(
          "길이는 10 이하이고 접두 뒤에 무작위 "
              + MIN_RANDOM_KEY_CHARS
              + "자 이상 남아야 한다: "
              + prefix
              + ", "
              + length);
    }
    // 무작위 자리는 [A-Z0-9] 36가지에서 한 글자씩 뽑는다(16진 UUID 보다 자리당 경우의 수가 많다).
    StringBuilder key = new StringBuilder(prefix);
    for (int i = prefix.length(); i < length; i++) {
      key.append(KEY_CHARS.charAt(ThreadLocalRandom.current().nextInt(KEY_CHARS.length())));
    }
    return key.toString();
  }

  /**
   * 이슈 담당 행을 담당 지정 API 를 거치지 않고 바로 넣는다(WP-2120) — 담당 지정이 워크플로우를 자동 시작하므로, 실행이 없는 상태의 담당을 만들려는 워크플로우
   * 테스트가 함께 쓴다. 이미 있는 담당은 건너뛴다.
   *
   * @param assignedBy 지정한 사람으로 남길 사용자
   */
  public static void seedAssignees(DSLContext dsl, long assignedBy, long issue, long... users) {
    for (long u : users) {
      dsl.insertInto(ISSUE_ASSIGNEE)
          .set(ISSUE_ASSIGNEE.ISSUE_ID, issue)
          .set(ISSUE_ASSIGNEE.USER_ID, u)
          .set(ISSUE_ASSIGNEE.ASSIGNED_BY, assignedBy)
          .onConflictDoNothing()
          .execute();
    }
  }

  /**
   * 프로젝트 범주의 기본 상태 id 를 고르는 스칼라 서브쿼리(WP-868) — raw jOOQ 로 issue 를 넣거나 범주를 바꿀 때 status_id 를 함께 쓴다.
   * 호환 트리거가 사라져 status_id 없이 넣으면 NOT NULL, 범주만 바꾸면 복합 FK 에 걸린다. 여러 행을 한 번에 바꾸는 raw UPDATE 가 행마다 자기
   * 프로젝트의 상태를 고르려면({@code ISSUE.PROJECT_ID} 를 넘긴다) SQL 안의 서브쿼리여야 해서 둔다. 기본 상태 규칙의 주인은 운영 {@link
   * com.workplace.issue.repository.ProjectStatusRepository#findDefault}(position, id 순 첫 상태)다 — 그
   * 규칙이 바뀌면 여기도 맞춘다. 행 하나를 시드할 때는 {@code IssueSeeds} 처럼 findDefault 를 직접 쓴다.
   */
  public static Field<Long> defaultStatusId(Field<Long> projectId, String category) {
    return DSL.field(
        DSL.select(PROJECT_STATUS.ID)
            .from(PROJECT_STATUS)
            .where(PROJECT_STATUS.PROJECT_ID.eq(projectId))
            .and(PROJECT_STATUS.CATEGORY.eq(category))
            .orderBy(PROJECT_STATUS.POSITION, PROJECT_STATUS.ID)
            .limit(1));
  }

  /** {@link #defaultStatusId(Field, String)} 의 프로젝트 id 값 버전 — INSERT 에서 쓴다. */
  public static Field<Long> defaultStatusId(Long projectId, String category) {
    return defaultStatusId(DSL.val(projectId), category);
  }

  /**
   * 지정 상태의 테넌트를 새로 만든다(slug 는 UUID 접미사로 유일). 영구 삭제 등 테넌트 단위 테스트용.
   *
   * @return 생성된 tenant id
   */
  public static long createTenant(DSLContext dsl, String status) {
    return dsl.insertInto(TENANT)
        .set(TENANT.NAME, "fixture-tenant")
        .set(TENANT.SLUG, "fixture-" + UUID.randomUUID().toString().substring(0, 8))
        .set(TENANT.STATUS, status)
        .returning(TENANT.ID)
        .fetchOne()
        .getId();
  }

  /**
   * WP-420: 사용자에게 <b>현재 GUC 테넌트</b>(app.tenant_id)의 ACTIVE 멤버십을 준다(이미 있으면 그대로). 역할 권한은 그 테넌트의
   * ACTIVE 멤버일 때만 유효하므로, user_role 을 직접 시드하는 테스트가 같은 GUC 아래에서 함께 부른다 — user_role 이 귀속되는 테넌트와 같은
   * 테넌트가 보장된다. user 삭제 시 membership 은 FK CASCADE 로 함께 지워진다.
   *
   * @return userId(시드 식에 그대로 감쌀 수 있게)
   */
  public static long activeMemberOfCurrentTenant(DSLContext dsl, long userId) {
    long tenantId =
        ((Number) dsl.fetchValue("SELECT current_setting('app.tenant_id')::bigint")).longValue();
    ensureActiveMember(dsl, userId, tenantId);
    return userId;
  }

  /**
   * WP-420: (user, tenant) ACTIVE 멤버십을 보장한다(이미 있으면 그대로). tenant 토큰은 그 테넌트의 ACTIVE 멤버일 때만 인증되므로, 토큰을
   * 직접 발급하는 테스트가 실제 로그인·선택 흐름과 같은 전제를 맞출 때 쓴다.
   */
  public static void ensureActiveMember(DSLContext dsl, long userId, long tenantId) {
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, userId)
        .set(MEMBERSHIP.TENANT_ID, tenantId)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .onConflictDoNothing()
        .execute();
  }

  /** 사용자를 테넌트 MEMBER 로 추가한다(membership 직접 INSERT). */
  public static void addMember(DSLContext dsl, long userId, long tenantId) {
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, userId)
        .set(MEMBERSHIP.TENANT_ID, tenantId)
        .set(MEMBERSHIP.ROLE, "MEMBER")
        .execute();
  }

  /** WP-417: (user, tenant) 멤버십을 정지(SUSPENDED)로 바꾼다 — 워크스페이스 관리자가 「활성 상태」를 끈 상태를 직접 시드할 때. */
  public static void suspendMember(DSLContext dsl, long userId, long tenantId) {
    dsl.update(MEMBERSHIP)
        .set(MEMBERSHIP.STATUS, "SUSPENDED")
        .where(MEMBERSHIP.USER_ID.eq(userId).and(MEMBERSHIP.TENANT_ID.eq(tenantId)))
        .execute();
  }

  /** WP-417: (user, tenant) 멤버십 상태(ACTIVE/SUSPENDED). 멤버가 아니면 null. */
  public static String membershipStatus(DSLContext dsl, long userId, long tenantId) {
    return dsl.select(MEMBERSHIP.STATUS)
        .from(MEMBERSHIP)
        .where(MEMBERSHIP.USER_ID.eq(userId).and(MEMBERSHIP.TENANT_ID.eq(tenantId)))
        .fetchOne(MEMBERSHIP.STATUS);
  }

  /** 비밀번호 로그인이 가능한 HUMAN 사용자 — id 와 로그인 아이디. */
  public record LoginableHuman(long id, String username) {}

  /**
   * 비밀번호 로그인이 가능한 HUMAN 사용자 1명 생성(멤버십 없음). 로그인이 검증하는 인코더로 미리 인코딩한 비밀번호를 받는다 — {@link #createHuman}
   * 은 평문 더미라 로그인 테스트에 못 쓴다.
   */
  public static LoginableHuman createLoginableHuman(DSLContext dsl, String encodedPassword) {
    while (true) {
      String username = "login-" + SEQ.incrementAndGet() + "@example.com";
      var rec =
          dsl.insertInto(USER)
              .set(USER.USERNAME, username)
              .set(USER.NAME, username)
              .set(USER.EMAIL, username)
              .set(USER.PASSWORD, encodedPassword)
              .set(USER.KIND, UserKind.HUMAN)
              .onConflictDoNothing()
              .returning(USER.ID)
              .fetchOne();
      if (rec != null) {
        return new LoginableHuman(rec.getId(), username);
      }
    }
  }

  /**
   * HUMAN 사용자 1명 생성 (password 더미). admin/reporter 등 행위 주체 용도.
   *
   * @return 생성된 user id
   */
  public static long createHuman(DSLContext dsl) {
    while (true) {
      long n = SEQ.incrementAndGet();
      String username = "human-" + n;
      // 충돌 내성: 이전 실행이 정리되지 않고 남긴 행과 username/email 이 겹치면(카운터는 매 JVM 0에서 시작)
      // onConflictDoNothing 으로 0행 → 카운터를 올려 재시도. 잔존 행이 몇 개든 단조 증가로 곧 통과한다.
      var rec =
          dsl.insertInto(USER)
              .set(USER.USERNAME, username)
              .set(USER.NAME, username)
              .set(USER.EMAIL, username + "@example.com")
              .set(USER.PASSWORD, "pw")
              .set(USER.KIND, UserKind.HUMAN)
              .onConflictDoNothing()
              .returning(USER.ID)
              .fetchOne();
      if (rec != null) {
        return rec.getId();
      }
    }
  }

  /** 현재 테넌트(TenantContext)의 시스템 역할을 사용자에게 준다 — 예: ADMIN 전용 API(WP-729)를 부를 관리자. */
  public static void grantRole(DSLContext dsl, long userId, String roleName) {
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq(roleName)).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, userId)
        .set(USER_ROLE.ROLE_ID, roleId)
        .execute();
  }

  /**
   * 지정 이메일로 HUMAN 사용자 생성 — 외부 캘린더 참석자 매칭 테스트용.
   *
   * @return 생성된 user id
   */
  public static long createHumanWithEmail(DSLContext dsl, String email) {
    // SELECT-first: 이전 실행이 남긴 행이 있으면 재사용(onConflictDoNothing + returning 은 기존 행 있으면 null 반환).
    Long existing = dsl.select(USER.ID).from(USER).where(USER.EMAIL.eq(email)).fetchOne(USER.ID);
    if (existing != null) return existing;
    Long inserted =
        dsl.insertInto(USER)
            .set(USER.USERNAME, email)
            .set(USER.EMAIL, email)
            .set(USER.NAME, "Member " + email)
            .set(USER.PASSWORD, "pw")
            .set(USER.KIND, UserKind.HUMAN)
            .onConflictDoNothing()
            .returning(USER.ID)
            .fetchOne(USER.ID);
    // 레이스 조건(SELECT 후 다른 tx 가 먼저 INSERT) 방어 — 다시 조회.
    if (inserted != null) return inserted;
    return dsl.select(USER.ID).from(USER).where(USER.EMAIL.eq(email)).fetchOne(USER.ID);
  }

  /**
   * AGENT 사용자 1명 생성 (password=null, kind=AGENT). OAuth 토큰은 등록하지 않는다.
   *
   * @return 생성된 user id
   */
  public static long createAgentNoToken(DSLContext dsl) {
    while (true) {
      long n = SEQ.incrementAndGet();
      String username = "agent-" + n;
      // 충돌 내성: createHuman 과 동일 — 잔존 행과 겹치면 카운터를 올려 재시도.
      var rec =
          dsl.insertInto(USER)
              .set(USER.USERNAME, username)
              .set(USER.NAME, username)
              .set(USER.EMAIL, username + "@example.com")
              .set(USER.KIND, UserKind.AGENT)
              .setNull(USER.PASSWORD)
              .onConflictDoNothing()
              .returning(USER.ID)
              .fetchOne();
      if (rec != null) {
        return rec.getId();
      }
    }
  }

  /**
   * ownerId 사용자의 개인 비서 AGENT 를 만든다 — 결정적 username(`__assistant_u{ownerId}`)이 곧 개인 비서 표시다. 멤버십·토큰은
   * 넣지 않는다.
   *
   * @return 생성된 개인 비서 user id
   */
  public static long createPersonalAssistant(DSLContext dsl, long ownerId) {
    return dsl.insertInto(USER)
        .set(USER.USERNAME, AgentUsernames.personalAssistantOf(ownerId))
        .setNull(USER.PASSWORD)
        .set(USER.NAME, "개인 비서")
        .set(USER.KIND, UserKind.AGENT)
        .returning(USER.ID)
        .fetchOne()
        .getId();
  }

  /**
   * AGENT 사용자 1명 생성 후 active OAuth 토큰을 등록한다. 비서 실행에 필요한 토큰을 갖춘 AGENT 가 필요한 테스트용.
   *
   * @param creatorId 토큰을 등록하는 행위 주체(보통 HUMAN admin) id
   * @return 생성된 AGENT user id
   */
  public static long createAgentWithToken(
      DSLContext dsl, AiAgentCredentialService credentialService, long creatorId) {
    long agentId = createAgentNoToken(dsl);
    // 토큰 형식은 Claude CLI OAuth(sk-ant-oat-...) 를 모사 — 길이만 충족하면 된다.
    credentialService.register(
        creatorId, agentId, "anthropic", "sk-ant-oat-" + "x".repeat(40), "test", null);
    return agentId;
  }

  /**
   * 메일 envelope 를 본문 적재·검증 완료로 표시한다(WP-130). 공유 content 의 본문·스니펫·AI 값은 fetched_at 이 있는 envelope 에만
   * 노출되므로, content 에 본문을 직접 시드한 테스트는 이 표시를 해야 실제 적재 후 상태와 같아진다.
   */
  public static void markMailFetched(DSLContext dsl, long envelopeId) {
    dsl.update(com.workplace.jooq.Tables.EMAIL_MESSAGE)
        .set(com.workplace.jooq.Tables.EMAIL_MESSAGE.FETCHED_AT, java.time.OffsetDateTime.now())
        .where(com.workplace.jooq.Tables.EMAIL_MESSAGE.ID.eq(envelopeId))
        .execute();
  }

  /** 메일 사용자 1명 + 계정 + INBOX 폴더(테넌트#1)를 만들고 [userId, accountId, folderId] 를 반환한다. */
  public static long[] seedMailbox(DSLContext dsl, String address) {
    var account = com.workplace.jooq.Tables.EMAIL_ACCOUNT;
    var folder = com.workplace.jooq.Tables.EMAIL_FOLDER;
    long uid = createHuman(dsl);
    long acc =
        dsl.insertInto(account, account.USER_ID, account.EMAIL_ADDRESS, account.TENANT_ID)
            .values(uid, address, 1L)
            .returning(account.ID)
            .fetchOne()
            .getId();
    long fld =
        dsl.insertInto(folder, folder.ACCOUNT_ID, folder.NAME, folder.TENANT_ID)
            .values(acc, "INBOX", 1L)
            .returning(folder.ID)
            .fetchOne()
            .getId();
    return new long[] {uid, acc, fld};
  }

  /** AI 의 실행 방식(user.agent_runtime — INTERNAL|EXTERNAL). 실행 방식·실행 설정 테스트가 함께 쓴다. */
  public static String runtimeOf(DSLContext dsl, long userId) {
    return dsl.select(USER.AGENT_RUNTIME)
        .from(USER)
        .where(USER.ID.eq(userId))
        .fetchOne(USER.AGENT_RUNTIME);
  }

  /**
   * 그 사람들이 올린 파일을 디스크의 바이너리(파생 파일 포함)까지 지운다 — 커밋되는 테스트는 파일이 디스크에 남는다. 테넌트 컨텍스트 안에서, 사용자를 지우기 전에
   * 부른다.
   */
  public static void deleteUploadedFiles(
      DSLContext dsl, FileStore fileStore, Collection<Long> userIds) {
    dsl.select(FILE.STORAGE_PATH)
        .from(FILE)
        .where(FILE.UPLOADED_BY.in(userIds))
        .fetch(FILE.STORAGE_PATH)
        .forEach(path -> fileStore.deleteWithDerived(path, null));
    dsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.in(userIds)).execute();
  }
}
