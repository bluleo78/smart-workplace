package com.workplace.user.repository;

import static com.workplace.jooq.Tables.*;
import static org.jooq.impl.DSL.count;
import static org.jooq.impl.DSL.lower;
import static org.jooq.impl.DSL.trueCondition;
import static org.jooq.impl.DSL.val;

import com.workplace.auth.repository.AgentApiKeyRepository;
import com.workplace.global.ai.AgentDifficulty;
import com.workplace.global.tenant.WorkspaceActive;
import com.workplace.global.util.LikePatternUtils;
import com.workplace.global.util.NameOrder;
import com.workplace.user.dto.AgentResponse;
import com.workplace.user.dto.AgentRuntime;
import com.workplace.user.dto.AgentUsernames;
import com.workplace.user.dto.AssigneeInfo;
import com.workplace.user.dto.BodyFontSize;
import com.workplace.user.dto.UserKind;
import com.workplace.user.dto.UserResponse;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.Record1;
import org.jooq.RecordMapper;
import org.jooq.SelectSeekStep1;
import org.jooq.SortField;
import org.jooq.Table;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

@Repository
@RequiredArgsConstructor
public class UserRepository {

  private final DSLContext dsl;

  /**
   * WP-417: 테넌트 스코프 목록의 active — "이 워크스페이스에서 활성"의 공용 정의({@link WorkspaceActive}). MEMBERSHIP 을 대상
   * 테넌트로 조인한 쿼리에서만 쓴다.
   */
  private static final Field<Boolean> WORKSPACE_ACTIVE = WorkspaceActive.field();

  /**
   * UserResponse 매퍼. active 는 어느 컬럼으로 채울지 고른다 — 전역 조회는 {@code USER.IS_ACTIVE}, 테넌트 스코프 목록은 {@link
   * #WORKSPACE_ACTIVE}. Phase 5a: kind 컬럼을 마지막 인자로 함께 노출 (HUMAN | AGENT).
   */
  private static RecordMapper<Record, UserResponse> userMapper(Field<Boolean> active) {
    return r ->
        new UserResponse(
            r.get(USER.ID),
            r.get(USER.USERNAME),
            r.get(USER.EMAIL),
            r.get(USER.NAME),
            Boolean.TRUE.equals(r.get(active)),
            r.get(USER.CREATED_AT),
            r.get(USER.KIND));
  }

  public Optional<UserResponse> findByUsername(String username) {
    return dsl.select(
            USER.ID,
            USER.USERNAME,
            USER.EMAIL,
            USER.NAME,
            USER.IS_ACTIVE,
            USER.CREATED_AT,
            USER.KIND)
        .from(USER)
        .where(USER.USERNAME.eq(username))
        .fetchOptional(userMapper(USER.IS_ACTIVE));
  }

  /**
   * 이메일로 사용자 조회 (대소문자 무시). 대소문자만 다른 이메일 계정이 둘 이상이면(WP-613 이전에 생긴 데이터) 누구인지 정할 수 없어 없음으로 돌려준다 — 아무나
   * 고르면 캘린더 참석자가 엉뚱한 사람에게 붙는다.
   */
  public Optional<UserResponse> findByEmailIgnoreCase(String email) {
    List<UserResponse> matches =
        dsl.select(
                USER.ID,
                USER.USERNAME,
                USER.EMAIL,
                USER.NAME,
                USER.IS_ACTIVE,
                USER.CREATED_AT,
                USER.KIND)
            .from(USER)
            .where(USER.EMAIL.equalIgnoreCase(email))
            .limit(2)
            .fetch(userMapper(USER.IS_ACTIVE));
    return matches.size() == 1 ? Optional.of(matches.get(0)) : Optional.empty();
  }

  /** id 집합으로 일괄 조회 (N+1 회피). 빈 입력은 빈 리스트 반환. */
  public List<UserResponse> findByIds(List<Long> ids) {
    if (ids == null || ids.isEmpty()) return List.of();
    return dsl.select(
            USER.ID,
            USER.USERNAME,
            USER.EMAIL,
            USER.NAME,
            USER.IS_ACTIVE,
            USER.CREATED_AT,
            USER.KIND)
        .from(USER)
        .where(USER.ID.in(ids))
        .fetch(userMapper(USER.IS_ACTIVE));
  }

  /**
   * WP-48: username 대소문자 무시 조회 — SSO 최초 연결 매칭용. username 유니크 제약은 대소문자를 구분하므로 대소문자만 다른 두 계정이 공존할 수
   * 있다. 호출자가 그 경우를 충돌로 처리하도록 최대 2건을 돌려준다.
   */
  public List<Long> findIdsByUsernameIgnoreCase(String username) {
    return dsl.select(USER.ID)
        .from(USER)
        .where(lower(USER.USERNAME).eq(username.toLowerCase(Locale.ROOT)))
        .limit(2)
        .fetch(USER.ID);
  }

  /**
   * WP-624: 로그인 아이디 대소문자 무시 조회 — 실제 저장된 아이디들을 돌려준다. 대소문자만 다른 계정이 공존할 수 있어(유니크 제약이 대소문자 구분) 호출자가 둘
   * 이상이면 모호한 것으로 처리하도록 최대 2건까지만 읽는다.
   */
  public List<String> findUsernamesIgnoreCase(String username) {
    return dsl.select(USER.USERNAME)
        .from(USER)
        .where(lower(USER.USERNAME).eq(username.toLowerCase(Locale.ROOT)))
        .limit(2)
        .fetch(USER.USERNAME);
  }

  public Optional<UserResponse> findById(Long id) {
    return dsl.select(
            USER.ID,
            USER.USERNAME,
            USER.EMAIL,
            USER.NAME,
            USER.IS_ACTIVE,
            USER.CREATED_AT,
            USER.KIND)
        .from(USER)
        .where(USER.ID.eq(id))
        .fetchOptional(userMapper(USER.IS_ACTIVE));
  }

  /** kind 별 사용자 목록 (예: 모든 AGENT). 이름 오름차순. */
  /**
   * kind 별 사용자 목록을 active 테넌트로 스코프한다. user 는 전역 테이블이라 RLS 가 걸리지 않으므로 membership 조인으로 명시적으로 테넌트 멤버만
   * 거른다(다른 테넌트 AGENT 누출 방지). membership.(user_id, tenant_id) 는 유일하므로 행 중복 없음.
   */
  public List<UserResponse> findByKind(Long tenantId, String kind) {
    // WP-417: active 는 이 워크스페이스 기준(전역 && 멤버십 ACTIVE) — 우선순위 분류 스케줄러 등이 정지된 구성원을 건너뛴다.
    return dsl.select(
            USER.ID,
            USER.USERNAME,
            USER.EMAIL,
            USER.NAME,
            WORKSPACE_ACTIVE,
            USER.CREATED_AT,
            USER.KIND)
        .from(USER)
        .join(MEMBERSHIP)
        .on(WorkspaceActive.join(tenantId))
        .where(USER.KIND.eq(kind))
        .orderBy(NameOrder.key(USER.NAME).asc(), USER.ID.asc())
        .fetch(userMapper(WORKSPACE_ACTIVE));
  }

  /**
   * AGENT 목록을 active 테넌트로 스코프한다. includePersonal=false 면 개인 비서로 자동 생성된 AGENT(username 접두어
   * `__assistant_u`)를 제외한다 — 개인 비서는 사용자별 비공개이며 각자 /settings/assistant 에서 관리하므로 워크스페이스 에이전트 관리 목록의
   * 기본 노출 대상이 아니다. (접두어는 PersonalAssistantService.ensurePersonalAgent 의 생성 규칙과 일치.)
   */
  /** 이 테넌트의 AI 구성원(멤버십을 붙인 USER) — 관리 목록과 AI 위임 작업 「AI별」 보기(WP-1201)가 같은 기준을 쓴다. */
  private static Condition workspaceAgents(Long tenantId, boolean includePersonal) {
    Condition where = MEMBERSHIP.TENANT_ID.eq(tenantId).and(USER.KIND.eq(UserKind.AGENT));
    if (!includePersonal) {
      // startsWith 는 LIKE 와일드카드를 이스케이프하므로 `__` 가 임의문자로 해석되지 않는다.
      where = where.and(USER.USERNAME.startsWith(AgentUsernames.PERSONAL_ASSISTANT_PREFIX).not());
    }
    return where;
  }

  /**
   * 활성 AI 한 명의 요약 — AI 위임 작업 「AI별」 보기(WP-1201)용. maxDifficulty 는 저장된 맡을 수 있는 난이도(WP-2245, 없으면 null
   * — 가용성 조회가 도구 기본값과 합쳐 적용 값을 정한다).
   */
  public record ActiveAgent(
      long id,
      String username,
      String name,
      String runtime,
      String description,
      String maxDifficulty) {}

  /**
   * 주어진 사용자 중 외부 실행 AI(kind=AGENT, runtime=EXTERNAL)의 id(WP-3006 — 작업 행의 「담당 AI 오프라인」 판단 대상). id 로만
   * 좁히는 조회라 호출자가 이미 테넌트 범위로 얻은 id 만 넘긴다. 빈 입력이면 DB 를 부르지 않는다.
   */
  public Set<Long> findExternalAgentIds(Collection<Long> userIds) {
    if (userIds.isEmpty()) {
      return Set.of();
    }
    return new HashSet<>(
        dsl.select(USER.ID)
            .from(USER)
            .where(USER.ID.in(userIds))
            .and(USER.KIND.eq(UserKind.AGENT))
            .and(USER.AGENT_RUNTIME.eq(AgentRuntime.EXTERNAL))
            .fetch(USER.ID));
  }

  /**
   * 이 테넌트에서 활성(워크스페이스 기준)인 AI — 개인 비서 제외, 이름순. 관리 목록({@link #findAgents})과 같은 기준이되 30초마다 읽는 화면용이라 키
   * 사용 시각·소유자·공통 비서 조인 없이 가볍게 읽는다.
   */
  public List<ActiveAgent> findActiveAgents(long tenantId) {
    return dsl.select(
            USER.ID,
            USER.USERNAME,
            USER.NAME,
            USER.AGENT_RUNTIME,
            USER.DESCRIPTION,
            USER.AGENT_MAX_DIFFICULTY)
        .from(USER)
        .join(MEMBERSHIP)
        .on(USER.ID.eq(MEMBERSHIP.USER_ID))
        .where(workspaceAgents(tenantId, false))
        .and(WorkspaceActive.condition())
        .orderBy(NameOrder.key(USER.NAME).asc(), USER.ID.asc())
        .fetch(
            r ->
                new ActiveAgent(
                    r.get(USER.ID),
                    r.get(USER.USERNAME),
                    r.get(USER.NAME),
                    r.get(USER.AGENT_RUNTIME),
                    r.get(USER.DESCRIPTION),
                    r.get(USER.AGENT_MAX_DIFFICULTY)));
  }

  /**
   * 관리 목록용 AI 들. latestPluginVersion 은 이 릴리스의 플러그인 버전(설정값, WP-1707) — 조회는 설정을 모르므로 서비스가 넘겨 행을 만들 때
   * 그대로 싣는다(행마다 사본을 다시 만들지 않게).
   */
  public List<AgentResponse> findAgents(
      Long tenantId, boolean includePersonal, String latestPluginVersion) {
    return selectAgents(tenantId, workspaceAgents(tenantId, includePersonal), latestPluginVersion);
  }

  /**
   * 이 테넌트의 AI 한 명 — 개인 비서·사용 중지 AI 포함(관리 상세 화면용, WP-1281). 사람이거나 다른 워크스페이스면 비어 있음.
   * latestPluginVersion 은 findAgents 와 같다(WP-1707).
   */
  public Optional<AgentResponse> findAgent(Long tenantId, long userId, String latestPluginVersion) {
    return selectAgents(
            tenantId, workspaceAgents(tenantId, true).and(USER.ID.eq(userId)), latestPluginVersion)
        .stream()
        .findFirst();
  }

  /**
   * 순서 저장 때 이 테넌트의 비개인 AGENT 멤버십 행을 잠그고 그 id 집합을 얻는다(WP-2915). 멤버십 상태(사용 중지 포함)와 무관하게 — 관리 목록이 사용
   * 중지 에이전트도 보여 주므로 순서 집합에도 들어야 한다.
   *
   * <p>잠금 순서: 먼저 "user" 행을 FOR KEY SHARE 로(id 순) 잠근 뒤 멤버십 행을 FOR UPDATE 로 잠근다. 에이전트 하드 삭제는 "user"
   * 행을 먼저 잠그고 멤버십· 순서 행으로 연쇄 삭제하는데, 순서 저장이 멤버십을 먼저 잠그면 뒤이은 INSERT 의 FK 검사(user 키 공유 잠금)가 삭제와 맞물려
   * 교착할 수 있다. 같은 순서(user 먼저)로 잠가 삭제가 user 행에서 먼저 막히게 한다.
   *
   * <p>순서 저장끼리 같은 id 순으로 잠가 교착하지 않는다. FOR UPDATE 는 이미 있는 멤버십 행만 잠그므로 기존 에이전트의 제거·변경은 이 저장과 직렬화된다. 그
   * 사이 새로 추가된 에이전트는 이번 저장의 집합에 들지 않고 맨 끝에 놓이며, 그 뒤 저장은 집합 불일치로 409 를 받는다.
   */
  public List<Long> lockOrderableAgentIds(long tenantId) {
    // 1) user 행 KEY SHARE — 삭제와 같은 순서로 user 를 먼저 잡는다
    orderableAgentIdsQuery(tenantId).forKeyShare().of(USER).fetch(USER.ID);
    // 2) 멤버십 행 FOR UPDATE
    return orderableAgentIdsQuery(tenantId).forUpdate().of(MEMBERSHIP).fetch(USER.ID);
  }

  /** 순서 대상 에이전트 id 를 id 순으로 읽는 SELECT — 두 잠금 문장이 같은 대상·순서를 쓰도록 한 곳에서 만든다(쿼리 객체는 문장마다 새로 만든다). */
  private SelectSeekStep1<Record1<Long>, Long> orderableAgentIdsQuery(long tenantId) {
    return dsl.select(USER.ID)
        .from(USER)
        .join(MEMBERSHIP)
        .on(USER.ID.eq(MEMBERSHIP.USER_ID))
        .where(workspaceAgents(tenantId, false))
        .orderBy(USER.ID);
  }

  /**
   * 주어진 에이전트들의 지금 저장된 순서(WP-2915 리뷰 후속) — 순서 저장의 감사 기록이 「바꾸기 전」 순서를 남길 때 쓴다. 목록 조회(selectAgents)와
   * 같은 정렬(위치 → 위치 없으면 맨 끝에 id 순)이지만 id 만 읽는 가벼운 조회다. 잠근 집합만 넘겨 받으므로 그사이 새로 생긴 에이전트가 섞이지 않는다.
   */
  public List<Long> currentAgentOrder(long tenantId, List<Long> agentIds) {
    if (agentIds.isEmpty()) return List.of();
    return dsl.select(USER.ID)
        .from(USER)
        .leftJoin(AGENT_LIST_POSITION)
        .on(positionOf(tenantId))
        .where(USER.ID.in(agentIds))
        .orderBy(POSITION_ORDER, USER.ID.asc())
        .fetch(USER.ID);
  }

  /**
   * 이 테넌트의 에이전트 순서를 통째로 바꾼다(WP-2915) — 옛 위치 행을 지우고 요청 순서(0 부터)로 한 문장에 다시 넣는다. 부분 갱신보다 단순하고, 지워진
   * 에이전트가 남긴 행도 함께 정리된다. 다른 워크스페이스의 행은 tenant_id 조건으로 건드리지 않는다.
   *
   * <p>V397 주석의 「옛 파드와 함께 돌아도 안전」은 틀렸다(머지된 마이그레이션이라 checksum 때문에 여기서 바로잡는다, WP-2916 리뷰 후속) —
   * group_id 를 모르는 옛 파드의 이 메서드는 행을 지우고 group_id 없이 다시 넣어 테넌트의 소속을 모두 지운다.
   */
  public void replaceAgentOrder(long tenantId, List<Long> orderedIds, List<Long> groupIds) {
    // WP-2916: 소속은 지우기 전에 읽어 둔다 — groupIds 가 없으면(옛 웹) 기존 소속을 그대로 보존한다.
    Map<Long, Long> keptGroups = new HashMap<>();
    if (groupIds == null) {
      dsl.select(AGENT_LIST_POSITION.AGENT_USER_ID, AGENT_LIST_POSITION.GROUP_ID)
          .from(AGENT_LIST_POSITION)
          .where(AGENT_LIST_POSITION.TENANT_ID.eq(tenantId))
          .and(AGENT_LIST_POSITION.GROUP_ID.isNotNull())
          .forEach(r -> keptGroups.put(r.value1(), r.value2()));
    }
    dsl.deleteFrom(AGENT_LIST_POSITION).where(AGENT_LIST_POSITION.TENANT_ID.eq(tenantId)).execute();
    if (orderedIds.isEmpty()) return;
    var insert =
        dsl.insertInto(
            AGENT_LIST_POSITION,
            AGENT_LIST_POSITION.TENANT_ID,
            AGENT_LIST_POSITION.AGENT_USER_ID,
            AGENT_LIST_POSITION.SORT_ORDER,
            AGENT_LIST_POSITION.GROUP_ID);
    for (int i = 0; i < orderedIds.size(); i++) {
      Long agentId = orderedIds.get(i);
      Long groupId = groupIds != null ? groupIds.get(i) : keptGroups.get(agentId);
      insert = insert.values(tenantId, agentId, (long) i, groupId);
    }
    insert.execute();
  }

  /** 에이전트의 지금 소속 그룹 id(위치 행이 없거나 그룹 없음이면 null) — 소속 변경 감사의 「바꾸기 전」 값(WP-2916). */
  public Long groupIdOf(long tenantId, long agentId) {
    return dsl.select(AGENT_LIST_POSITION.GROUP_ID)
        .from(AGENT_LIST_POSITION)
        .where(
            AGENT_LIST_POSITION
                .TENANT_ID
                .eq(tenantId)
                .and(AGENT_LIST_POSITION.AGENT_USER_ID.eq(agentId)))
        .fetchOne(AGENT_LIST_POSITION.GROUP_ID);
  }

  /**
   * 에이전트를 그룹(null = 그룹 없음)으로 옮기고 전역 순서의 맨 끝(최댓값 + 1)에 둔다(WP-2916). 화면이 그룹별로 나누므로 그룹 안에서 맨 끝이 된다. 위치
   * 행이 없으면(새 에이전트) 만든다. 호출자가 순서 잠금(lockOrderableAgentIds)을 잡은 상태여야 최댓값 계산이 동시 저장과 어긋나지 않는다.
   */
  public void moveAgentToEnd(long tenantId, long agentId, Long groupId) {
    // 위치 행이 없는 에이전트가 옮긴 에이전트보다 뒤로 정렬되지 않도록 먼저 현재 표시 순서대로 행을 만들어 둔다
    materializeMissingPositions(tenantId);
    long next =
        dsl.select(DSL.coalesce(DSL.max(AGENT_LIST_POSITION.SORT_ORDER), -1L))
                .from(AGENT_LIST_POSITION)
                .where(AGENT_LIST_POSITION.TENANT_ID.eq(tenantId))
                .fetchOne(0, Long.class)
            + 1;
    dsl.insertInto(AGENT_LIST_POSITION)
        .set(AGENT_LIST_POSITION.TENANT_ID, tenantId)
        .set(AGENT_LIST_POSITION.AGENT_USER_ID, agentId)
        .set(AGENT_LIST_POSITION.SORT_ORDER, next)
        .set(AGENT_LIST_POSITION.GROUP_ID, groupId)
        .onConflict(AGENT_LIST_POSITION.TENANT_ID, AGENT_LIST_POSITION.AGENT_USER_ID)
        .doUpdate()
        .set(AGENT_LIST_POSITION.SORT_ORDER, next)
        .set(AGENT_LIST_POSITION.GROUP_ID, groupId)
        .execute();
  }

  /**
   * 위치 행이 없는 순서 대상 에이전트에게 현재 표시 순서(id 순, 목록에서 맨 끝에 놓이는 순서)대로 위치 행을 만든다(WP-2916). 목록은 sort_order 를
   * nullsLast 로 정렬하므로, 일부에게만 맨 끝 값을 주면 행 없는 에이전트가 그 뒤로 밀려 순서가 뒤집힌다. 기존 행의 최댓값 + 1 부터 이어 붙이며, 그룹은
   * 없음이다. 호출자가 순서 잠금(lockOrderableAgentIds)을 잡은 상태여야 한다.
   */
  public void materializeMissingPositions(long tenantId) {
    // 한 문장: 위치 행 없는 순서 대상을 id 순으로 현재 최댓값 뒤에 이어 붙인다(orderableAgentIdsQuery 와 같은 대상·순서).
    Field<Long> base =
        DSL.field(
            dsl.select(DSL.coalesce(DSL.max(AGENT_LIST_POSITION.SORT_ORDER), -1L).plus(1L))
                .from(AGENT_LIST_POSITION)
                .where(AGENT_LIST_POSITION.TENANT_ID.eq(tenantId)));
    Field<Long> rowIndex = DSL.rowNumber().over(DSL.orderBy(USER.ID)).minus(1).cast(Long.class);
    dsl.insertInto(
            AGENT_LIST_POSITION,
            AGENT_LIST_POSITION.TENANT_ID,
            AGENT_LIST_POSITION.AGENT_USER_ID,
            AGENT_LIST_POSITION.SORT_ORDER,
            AGENT_LIST_POSITION.GROUP_ID)
        .select(
            dsl.select(DSL.inline(tenantId), USER.ID, base.plus(rowIndex), DSL.inline((Long) null))
                .from(USER)
                .join(MEMBERSHIP)
                .on(USER.ID.eq(MEMBERSHIP.USER_ID))
                .where(workspaceAgents(tenantId, false))
                .andNotExists(
                    dsl.selectOne().from(AGENT_LIST_POSITION).where(positionOf(tenantId))))
        .onConflictDoNothing()
        .execute();
  }

  /** 이 테넌트의 순서 행을 에이전트(USER)에 잇는 조건 — 목록 조회와 「바꾸기 전」 순서 조회가 같은 조건을 쓴다(WP-2915). */
  private static Condition positionOf(long tenantId) {
    return AGENT_LIST_POSITION
        .AGENT_USER_ID
        .eq(USER.ID)
        .and(AGENT_LIST_POSITION.TENANT_ID.eq(tenantId));
  }

  /** 저장한 순서 정렬 — 순서 행이 없는(새) 에이전트는 맨 끝. 두 조회가 같은 규칙을 쓰도록 한 곳에 둔다(WP-2915). */
  private static final SortField<Long> POSITION_ORDER =
      AGENT_LIST_POSITION.SORT_ORDER.asc().nullsLast();

  /** 관리 목록·상세가 같이 쓰는 AI 조회 — 조건만 다르다. */
  private List<AgentResponse> selectAgents(
      Long tenantId, Condition where, String latestPluginVersion) {
    // 개인 비서 여부 — 정렬 키 두 곳이 같이 쓴다.
    Condition isPersonalAssistant =
        USER.USERNAME.startsWith(AgentUsernames.PERSONAL_ASSISTANT_PREFIX);
    // 개인 비서 소유자(사람) 이름을 얻기 위한 self-join: owner.personal_assistant_agent_id = agent.id.
    com.workplace.jooq.tables.User owner = USER.as("owner");
    // WP-1075: 사용을 중지한(멤버십 정지) AGENT 도 내려 준다 — 관리 화면이 「비활성」 배지로 구별하고 상세의 활성 상태로 다시 켠다.
    // 삭제 때 기록이 남아 정지된 AI(WP-705)도 여기 포함된다. 활성 여부는 아래 WORKSPACE_ACTIVE 로 싣는다.
    // WP-371: 에이전트별 "마지막 키 사용 시각" = 폐기되지 않은 키의 last_used_at 최댓값(키 없으면 null). 목록에 나온 에이전트 행마다
    // 상관 서브쿼리로 계산한다 — 전 테넌트 키를 집계하는 파생 테이블과 달리 대상 에이전트 키만 idx_agent_api_key_user(V14)로 읽는다.
    // WP-1253: 만료된 키(Works 자동 발급 키)도 폐기 키처럼 뺀다 — 인증과 같은 활성 키 조건을 쓴다.
    Field<OffsetDateTime> keyLastUsed =
        DSL.select(DSL.max(AGENT_API_KEY.LAST_USED_AT))
            .from(AGENT_API_KEY)
            .where(AGENT_API_KEY.USER_ID.eq(USER.ID))
            .and(AgentApiKeyRepository.activeAt(OffsetDateTime.now()))
            .asField("last_key_used_at");
    // WP-1707: 플러그인 버전 — 버전을 보고한 활성 키 중 가장 최근에 쓰인 키의 값과 그 보고 시각. 한 AI 가 여러 컴퓨터(키)로 접속하면 지금 돌고 있는
    // 쪽을 보인다(가장 최근에 보고한 키가 아니라). 두 값이 같은 키에서 나와야 하므로 LEFT JOIN LATERAL 한 번(최대 1행)으로 함께 읽는다 —
    // 대상 AI 의 키만 읽고, 보고한 키가 없으면 null 로 남아 AI 행이 빠지지 않는다.
    var pluginKey =
        DSL.lateral(
                DSL.select(AGENT_API_KEY.PLUGIN_VERSION, AGENT_API_KEY.PLUGIN_VERSION_AT)
                    .from(AGENT_API_KEY)
                    .where(AGENT_API_KEY.USER_ID.eq(USER.ID))
                    .and(AgentApiKeyRepository.activeAt(OffsetDateTime.now()))
                    .and(AGENT_API_KEY.PLUGIN_VERSION.isNotNull())
                    .orderBy(AGENT_API_KEY.LAST_USED_AT.desc().nullsLast(), AGENT_API_KEY.ID.desc())
                    .limit(1))
            .as("plugin_key");
    Field<String> pluginVersion = pluginKey.field(AGENT_API_KEY.PLUGIN_VERSION);
    Field<OffsetDateTime> pluginVersionAt = pluginKey.field(AGENT_API_KEY.PLUGIN_VERSION_AT);
    return dsl.select(
            USER.ID,
            USER.USERNAME,
            USER.EMAIL,
            USER.NAME,
            // WP-417: 이 워크스페이스 기준 활성(전역 && 멤버십 ACTIVE).
            WORKSPACE_ACTIVE,
            USER.CREATED_AT,
            USER.AGENT_RUNTIME,
            USER.DESCRIPTION,
            USER.INSTRUCTIONS,
            USER.AGENT_MAX_DIFFICULTY,
            keyLastUsed,
            pluginVersion,
            pluginVersionAt,
            owner.NAME,
            WORKSPACE_ASSISTANT.AGENT_USER_ID,
            AGENT_RUNTIME_SETTING.AGENT_USER_ID,
            // WP-2916: 소속 그룹(위치 행이 없거나 그룹 없음이면 NULL)
            AGENT_LIST_POSITION.GROUP_ID)
        .from(USER)
        .join(MEMBERSHIP)
        .on(USER.ID.eq(MEMBERSHIP.USER_ID))
        // 소유자(개인 비서 주인) — 없으면 null.
        .leftJoin(owner)
        .on(owner.PERSONAL_ASSISTANT_AGENT_ID.eq(USER.ID))
        // 이 테넌트의 공통 비서로 지정됐는지(RLS 로 현재 테넌트 행만 보임).
        .leftJoin(WORKSPACE_ASSISTANT)
        .on(WORKSPACE_ASSISTANT.AGENT_USER_ID.eq(USER.ID))
        // 실행 설정 유무 — 실제 실행 방식(runMode) 판정용(WP-1273). 설정은 워크스페이스·AI 당 1행(PK)이라 행이 늘지 않는다.
        .leftJoin(AGENT_RUNTIME_SETTING)
        .on(
            AGENT_RUNTIME_SETTING
                .AGENT_USER_ID
                .eq(USER.ID)
                .and(AGENT_RUNTIME_SETTING.TENANT_ID.eq(tenantId)))
        // 플러그인 버전을 보고한 키(최대 1행, WP-1707) — 없어도 AI 는 나온다.
        .leftJoin(pluginKey)
        .on(trueCondition())
        // WP-2915: 관리자가 정한 목록 순서 — 이 테넌트의 위치 행(PK 라 행이 늘지 않는다). 없으면 NULL.
        .leftJoin(AGENT_LIST_POSITION)
        .on(positionOf(tenantId))
        .where(where)
        // 정렬: 개인 비서는 맨 아래(이름순), 나머지는 저장한 순서 → 순서 없는 새 에이전트는 맨 끝에 id 순.
        .orderBy(
            DSL.when(isPersonalAssistant, 1).otherwise(0).asc(),
            POSITION_ORDER,
            NameOrder.key(DSL.when(isPersonalAssistant, USER.NAME)).asc(),
            USER.ID.asc())
        .fetch(
            r -> {
              String username = r.get(USER.USERNAME);
              String ownerName = r.get(owner.NAME);
              Long wsAgentId = r.get(WORKSPACE_ASSISTANT.AGENT_USER_ID);
              // 유형 우선순위: 개인(__assistant_u 접두어) > 공통(지정) > 일반.
              boolean isPersonal = AgentUsernames.isPersonalAssistant(username);
              String type =
                  isPersonal
                      ? AgentResponse.TYPE_PERSONAL
                      : (wsAgentId != null
                          ? AgentResponse.TYPE_WORKSPACE
                          : AgentResponse.TYPE_REGULAR);
              return new AgentResponse(
                  r.get(USER.ID),
                  username,
                  r.get(USER.EMAIL),
                  r.get(USER.NAME),
                  Boolean.TRUE.equals(r.get(WORKSPACE_ACTIVE)),
                  r.get(USER.CREATED_AT),
                  type,
                  isPersonal ? ownerName : null,
                  r.get(USER.AGENT_RUNTIME),
                  AgentResponse.runModeOf(
                      r.get(USER.AGENT_RUNTIME),
                      r.get(AGENT_RUNTIME_SETTING.AGENT_USER_ID) != null),
                  r.get(keyLastUsed) != null ? r.get(keyLastUsed).toInstant() : null,
                  r.get(USER.DESCRIPTION),
                  r.get(USER.INSTRUCTIONS),
                  r.get(pluginVersion),
                  r.get(pluginVersionAt) != null ? r.get(pluginVersionAt).toInstant() : null,
                  // 최신 버전은 설정값이라 서비스가 넘겨준 값을 그대로 싣는다(UserService.listAgents·getAgent).
                  latestPluginVersion,
                  // 적용 난이도(WP-2245)는 도구를 아는 서비스가 정한다 — 서비스가 정하기 전까지 maxDifficulty 는 저장 값을 담는다.
                  AgentDifficulty.parse(r.get(USER.AGENT_MAX_DIFFICULTY)).orElse(null),
                  null,
                  null,
                  null,
                  r.get(AGENT_LIST_POSITION.GROUP_ID));
            });
  }

  public Optional<String> findPasswordByUsername(String username) {
    return dsl.select(USER.PASSWORD)
        .from(USER)
        .where(USER.USERNAME.eq(username))
        .fetchOptional(r -> r.get(USER.PASSWORD));
  }

  public Optional<String> findPasswordById(Long id) {
    return dsl.select(USER.PASSWORD)
        .from(USER)
        .where(USER.ID.eq(id))
        .fetchOptional(r -> r.get(USER.PASSWORD));
  }

  /**
   * 사용자 행을 {@code FOR NO KEY UPDATE} 로 트랜잭션 끝까지 잠근다(WP-3542) — 겹친 최초 비밀번호 설정을 차례로 돌린다. FOR UPDATE 가
   * 아닌 까닭: 세션을 잠근 갱신이 토큰 행을 넣을 때 FK 검사가 이 행에 키 공유 잠금을 거는데, FOR UPDATE 는 그것까지 막아 「사용자 행 → 세션」으로 잠그는
   * 이쪽과 교착한다. 트랜잭션 안에서만 부른다.
   */
  public void lockForPasswordChange(Long id) {
    dsl.select(USER.ID).from(USER).where(USER.ID.eq(id)).forNoKeyUpdate().fetch();
  }

  /** WP-48: 비밀번호 보유 여부(SSO 전용 계정이면 false). */
  public boolean hasPassword(Long id) {
    return dsl.fetchExists(
        dsl.selectFrom(USER).where(USER.ID.eq(id)).and(USER.PASSWORD.isNotNull()));
  }

  /**
   * 아이디 사용 여부 — 대소문자 무시(WP-666). 로그인(WP-624)·SSO 첫 연결(WP-48)이 아이디를 대소문자 무시로 찾으므로, 대소문자만 다른 아이디가 새로
   * 생기면 누구인지 정할 수 없어 기존 사람이 로그인하지 못한다. 이메일(WP-613)과 같은 규칙.
   */
  public boolean existsByUsername(String username) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(USER)
            .where(lower(USER.USERNAME).eq(username.toLowerCase(Locale.ROOT))));
  }

  /**
   * 이메일 사용 여부 — 대소문자 무시(WP-613). 이메일로 사람을 찾는 곳(캘린더 참석자 매칭·운영자 조회)이 대소문자를 무시하므로, 대소문자만 다른 이메일이 두 계정에
   * 있으면 엉뚱한 사람을 고른다.
   */
  public boolean existsByEmail(String email) {
    return dsl.fetchExists(dsl.selectOne().from(USER).where(USER.EMAIL.equalIgnoreCase(email)));
  }

  /** 나를 뺀 다른 계정의 이메일 사용 여부 — 대소문자 무시(WP-613). 내 이메일의 대소문자만 바꾸는 것은 충돌이 아니다. */
  public boolean existsByEmailExcludingUser(String email, Long excludeUserId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(USER)
            .where(USER.EMAIL.equalIgnoreCase(email).and(USER.ID.ne(excludeUserId))));
  }

  /**
   * AGENT 의 식별자(username)·표시 이름(name)·설명(description)·지시(instructions, WP-1077)만 변경한다.
   * email/password 등 다른 필드는 절대 건드리지 않는다(관리자 rename 전용).
   * description·instructions·maxDifficulty(WP-2245, HIGH|MID|LOW) 가 null 이면 지운다.
   */
  public void renameAgentIdentity(
      Long id,
      String username,
      String name,
      String description,
      String instructions,
      String maxDifficulty) {
    dsl.update(USER)
        .set(USER.USERNAME, username)
        .set(USER.NAME, name)
        .set(USER.DESCRIPTION, description)
        .set(USER.INSTRUCTIONS, instructions)
        .set(USER.AGENT_MAX_DIFFICULTY, maxDifficulty)
        .set(USER.UPDATED_AT, LocalDateTime.now())
        .where(USER.ID.eq(id))
        .execute();
  }

  /**
   * AGENT 설명(역할, WP-455)·지시(WP-1077) 조회 — 관리자 변경에서 빠진 칸은 그대로 두고, 감사 로그에 무엇이 바뀌었는지 남기려고 이전 값을 읽는다.
   * 호출 전에 행이 있음을 확인한다. 비었으면 각각 null.
   */
  public AgentTexts findAgentTexts(Long id) {
    return dsl.select(USER.DESCRIPTION, USER.INSTRUCTIONS, USER.AGENT_MAX_DIFFICULTY)
        .from(USER)
        .where(USER.ID.eq(id))
        .fetchSingle(
            r ->
                new AgentTexts(
                    r.get(USER.DESCRIPTION),
                    r.get(USER.INSTRUCTIONS),
                    r.get(USER.AGENT_MAX_DIFFICULTY)));
  }

  /**
   * AGENT 의 설명(역할)·지시·맡을 수 있는 난이도(WP-2245, 저장 값 HIGH|MID|LOW, 없으면 null) — {@link
   * #findAgentTexts(Long)} 의 결과.
   */
  public record AgentTexts(String description, String instructions, String maxDifficulty) {}

  /**
   * 에이전트 실행 방식(INTERNAL|EXTERNAL) 변경 (WP-371). 호출 전 AGENT 여부·보호 대상(비서) 검증은 서비스가 한다. 값이 실제로 바뀐 경우에만
   * true — 대상이 없거나 이미 같은 값이면 false(별도 선조회 없이 한 문장으로 변경 여부를 판단한다).
   */
  public boolean updateAgentRuntime(Long id, String runtime) {
    return dsl.update(USER)
            .set(USER.AGENT_RUNTIME, runtime)
            .set(USER.UPDATED_AT, LocalDateTime.now())
            .where(USER.ID.eq(id))
            .and(USER.AGENT_RUNTIME.isDistinctFrom(runtime))
            .execute()
        > 0;
  }

  /** 해당 유저가 EXTERNAL 실행 방식의 AGENT 인지 (공통 비서 지정 가드용). 대상이 없으면 false. */
  public boolean isExternalAgent(Long id) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(USER)
            .where(USER.ID.eq(id))
            .and(USER.KIND.eq(UserKind.AGENT))
            .and(USER.AGENT_RUNTIME.eq(AgentRuntime.EXTERNAL)));
  }

  /**
   * 해당 에이전트가 서버 실행(AI Chat)이 필요한 비서인지 — 어떤 테넌트의 공통 비서이거나 개인 비서이면 true (WP-371). 이런 에이전트는 EXTERNAL 로
   * 둘 수 없다. 한 번의 쿼리로 세 조건을 OR 로 본다.
   *
   * <ul>
   *   <li>공통 비서: workspace_assistant 는 RLS 라 일반 쿼리로는 현재 테넌트 행만 보인다. 에이전트는 여러 테넌트에 속할 수 있으므로 RLS 를
   *       우회하는 SECURITY DEFINER 함수(V167 is_workspace_assistant_agent)로 전 테넌트를 확인한다.
   *   <li>개인 비서(연결됨): 누군가의 user.personal_assistant_agent_id 가 이 에이전트를 가리킨다.
   *   <li>개인 비서(해제됨): 개인 비서 해제(PersonalAssistantService.disable)는 포인터만 끊고 행(username 접두어 {@code
   *       __assistant_u})은 남긴다. 재등록 시 같은 행을 username 으로 찾아 다시 연결하므로, 포인터만 보면 해제 중에 EXTERNAL 로 바뀐 뒤
   *       외부 실행 개인 비서로 되살아날 수 있다 — 그래서 접두어도 함께 본다.
   * </ul>
   */
  public boolean isAssistantAgent(Long id) {
    Condition workspaceAssistant = DSL.condition("is_workspace_assistant_agent({0})", val(id));
    Condition linkedPersonal =
        DSL.exists(dsl.selectOne().from(USER).where(USER.PERSONAL_ASSISTANT_AGENT_ID.eq(id)));
    // startsWith 는 LIKE 와일드카드를 이스케이프하므로 `__` 가 임의문자로 해석되지 않는다.
    Condition personalByUsername =
        DSL.exists(
            dsl.selectOne()
                .from(USER)
                .where(USER.ID.eq(id))
                .and(USER.USERNAME.startsWith(AgentUsernames.PERSONAL_ASSISTANT_PREFIX)));
    return Boolean.TRUE.equals(
        dsl.fetchValue(DSL.field(workspaceAssistant.or(linkedPersonal).or(personalByUsername))));
  }

  /**
   * 에이전트 user 행을 {@code SELECT ... FOR UPDATE} 로 잠근다(WP-371) — {@code AgentRuntimePolicy.lock} 이 실행
   * 방식 변경과 공통 비서 지정을 직렬화하는 데 쓴다. 반드시 트랜잭션 안에서 호출해야 하며 락은 커밋/롤백까지 유지된다.
   */
  public void lockForUpdate(Long id) {
    dsl.select(USER.ID).from(USER).where(USER.ID.eq(id)).forUpdate().fetch();
  }

  /**
   * 담당자 지정 처리용 사용자 정보를 한 번에 조회(활성 여부·AI 실행 방식 포함). 없는 id 는 빠진다. 이름순, 같으면 id 순(WP-3449).
   *
   * <p>WP-417: isActive 는 tenantId 워크스페이스 기준(전역 && 그 테넌트 멤버십 ACTIVE) — 정지된 구성원·에이전트가 담당자 처리·서버 실행
   * 에이전트 선택에서 활성으로 취급되지 않게 한다. 테넌트는 인자로 받는다 — 트랜잭션 없는 비동기 디스패처 등에서도 GUC 없이 맞게 판정해야 하기 때문이다.
   * tenantId 가 null 이면(판정할 워크스페이스를 모름) 전역 값만 본다 — 조용히 모두 비활성으로 떨어뜨리지 않는다.
   */
  public List<AssigneeInfo> findAssigneeInfos(Collection<Long> ids, Long tenantId) {
    if (ids == null || ids.isEmpty()) return List.of();
    return fetchAssigneeInfos(USER.ID.in(ids), tenantId);
  }

  /**
   * username 집합으로 {@link #findAssigneeInfos} 와 같은 정보를 한 번에 읽는다(WP-883 이슈 가져오기의 원작성자 해석). 활성 판정은 같은
   * 워크스페이스 기준이며, 정확히 일치하는 username 만 찾는다(대소문자 구분).
   */
  public List<AssigneeInfo> findAssigneeInfosByUsernames(
      Collection<String> usernames, Long tenantId) {
    if (usernames == null || usernames.isEmpty()) return List.of();
    return fetchAssigneeInfos(USER.USERNAME.in(usernames), tenantId);
  }

  /** 조건에 맞는 사용자를 워크스페이스 기준 활성 여부와 함께 AssigneeInfo 로 읽는 공통 쿼리. */
  private List<AssigneeInfo> fetchAssigneeInfos(Condition where, Long tenantId) {
    Field<Boolean> active = tenantId == null ? USER.IS_ACTIVE : WORKSPACE_ACTIVE;
    Condition membershipJoin =
        tenantId == null ? DSL.falseCondition() : WorkspaceActive.join(tenantId);
    return dsl.select(USER.ID, USER.USERNAME, USER.NAME, USER.KIND, active, USER.AGENT_RUNTIME)
        .from(USER)
        .leftJoin(MEMBERSHIP)
        .on(membershipJoin)
        .where(where)
        .orderBy(NameOrder.key(USER.NAME).asc(), USER.ID.asc())
        .fetch(
            r ->
                new AssigneeInfo(
                    r.get(USER.ID),
                    r.get(USER.USERNAME),
                    r.get(USER.NAME),
                    r.get(USER.KIND),
                    Boolean.TRUE.equals(r.get(active)),
                    r.get(USER.AGENT_RUNTIME)));
  }

  /**
   * 이 워크스페이스(tenantId)의 다른 구성원 중 같은 표시 이름(대소문자 무시)이 있는지(WP-638) — 개인 비서 이름 사칭 방지. 개인 비서끼리는 서로 보이지
   * 않아 비교에서 빼고, excludeUserId(이름을 바꾸는 본인)도 뺀다. 멤버십 상태와 무관하게 본다(정지된 동료 이름으로도 꾸밀 수 없게).
   */
  public boolean existsMemberNameIgnoreCase(long tenantId, String name, long excludeUserId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(USER)
            .join(MEMBERSHIP)
            .on(MEMBERSHIP.USER_ID.eq(USER.ID))
            .where(MEMBERSHIP.TENANT_ID.eq(tenantId))
            .and(USER.ID.ne(excludeUserId))
            .and(USER.NAME.equalIgnoreCase(name))
            .and(USER.USERNAME.startsWith(AgentUsernames.PERSONAL_ASSISTANT_PREFIX).not()));
  }

  /** 표시 이름(name)만 변경한다 — 개인 비서 이름 변경 등. email/username 은 보존. */
  public void updateName(Long id, String name) {
    dsl.update(USER)
        .set(USER.NAME, name)
        .set(USER.UPDATED_AT, LocalDateTime.now())
        .where(USER.ID.eq(id))
        .execute();
  }

  /** AI 추천 질문 사용 여부(WP-139). NULL(미설정)·없는 사용자는 켜짐으로 본다 — 기본 켜짐이 스펙. */
  public boolean isAiSuggestionsEnabled(long id) {
    Boolean v =
        dsl.select(USER.AI_SUGGESTIONS_ENABLED)
            .from(USER)
            .where(USER.ID.eq(id))
            .fetchOne(USER.AI_SUGGESTIONS_ENABLED);
    return v == null || v;
  }

  /** AI 추천 질문 사용 여부 저장(WP-139). */
  public void updateAiSuggestionsEnabled(long id, boolean enabled) {
    dsl.update(USER)
        .set(USER.AI_SUGGESTIONS_ENABLED, enabled)
        .set(USER.UPDATED_AT, LocalDateTime.now())
        .where(USER.ID.eq(id))
        .execute();
  }

  /** AI 메모리 사용 여부(WP-55). NULL(미설정)·없는 사용자는 켜짐 — ai_suggestions_enabled 와 같은 규칙. */
  public boolean isAiMemoryEnabled(long id) {
    Boolean v =
        dsl.select(USER.AI_MEMORY_ENABLED)
            .from(USER)
            .where(USER.ID.eq(id))
            .fetchOne(USER.AI_MEMORY_ENABLED);
    return v == null || v;
  }

  /**
   * AI 사용 설정 두 값(추천 질문·메모리)을 한 번에 읽는다(WP-55) — 설정 조회·저장 응답이 같은 행을 두 번 읽지 않게. 규칙은 각각의 is* 와 같다(NULL·
   * 없는 사용자 = 켜짐).
   */
  public AiFlags findAiFlags(long id) {
    var r =
        dsl.select(USER.AI_SUGGESTIONS_ENABLED, USER.AI_MEMORY_ENABLED, USER.AI_WEB_SEARCH_ENABLED)
            .from(USER)
            .where(USER.ID.eq(id))
            .fetchOne();
    // 웹 검색(WP-3175)만 기본 꺼짐 — 없는 사용자도 꺼짐이다.
    if (r == null) return new AiFlags(true, true, false);
    return new AiFlags(
        r.value1() == null || r.value1(),
        r.value2() == null || r.value2(),
        Boolean.TRUE.equals(r.value3()));
  }

  /** AI 사용 설정 값 — 추천 질문(WP-139)·메모리(WP-55)·개인 웹 검색 스위치(WP-3175, 기본 꺼짐). */
  public record AiFlags(
      boolean suggestionsEnabled, boolean memoryEnabled, boolean webSearchEnabled) {}

  /** AI 비서 웹 검색 개인 스위치 저장(WP-3175). */
  public void updateAiWebSearchEnabled(long id, boolean enabled) {
    dsl.update(USER)
        .set(USER.AI_WEB_SEARCH_ENABLED, enabled)
        .set(USER.UPDATED_AT, LocalDateTime.now())
        .where(USER.ID.eq(id))
        .execute();
  }

  /** AI 메모리 사용 여부 저장(WP-55). */
  public void updateAiMemoryEnabled(long id, boolean enabled) {
    dsl.update(USER)
        .set(USER.AI_MEMORY_ENABLED, enabled)
        .set(USER.UPDATED_AT, LocalDateTime.now())
        .where(USER.ID.eq(id))
        .execute();
  }

  /** 본문 글자 크기(WP-2269). NULL(미설정)·없는 사용자는 MEDIUM. */
  public BodyFontSize findBodyFontSize(long id) {
    String v =
        dsl.select(USER.BODY_FONT_SIZE)
            .from(USER)
            .where(USER.ID.eq(id))
            .fetchOne(USER.BODY_FONT_SIZE);
    return v == null ? BodyFontSize.DEFAULT : BodyFontSize.valueOf(v);
  }

  /** 본문 글자 크기 저장(WP-2269) — enum 이름을 그대로 문자열로 넣는다(DB CHECK 가 네 값만 허용). */
  public void updateBodyFontSize(long id, BodyFontSize size) {
    dsl.update(USER)
        .set(USER.BODY_FONT_SIZE, size.name())
        .set(USER.UPDATED_AT, LocalDateTime.now())
        .where(USER.ID.eq(id))
        .execute();
  }

  public boolean existsById(Long id) {
    return dsl.fetchExists(dsl.selectOne().from(USER).where(USER.ID.eq(id)));
  }

  /**
   * Acquire a transaction-scoped advisory lock for first-user detection. Serializes concurrent
   * signup requests that might race for ADMIN role assignment. The lock is automatically released
   * when the transaction ends.
   */
  public void acquireFirstUserLock() {
    dsl.execute("SELECT pg_advisory_xact_lock({0})", val(1L));
  }

  /**
   * WP-420: 테넌트 관리자 판정 잠금 전용 classId — 2-인자 pg_advisory_xact_lock(classId, tenantId) 형태에서 사용. 다른
   * 도메인 잠금과 겹치지 않게 「classId = 이슈 번호」 관례를 따른다. 2-인자 잠금은 1-인자 {@link #acquireFirstUserLock} 와 별개
   * 네임스페이스다.
   */
  private static final int TENANT_ADMIN_LOCK_CLASS = 420;

  /**
   * WP-420: 워크스페이스 단위 "활성 ADMIN 수" 판정 직렬화 잠금(트랜잭션 종료 시 자동 해제). 멤버십 정지·역할 변경이 각자 다른 트랜잭션에서 "활성 ADMIN
   * 이 2명"을 동시에 보고 통과하면 READ COMMITTED 에선 둘 다 커밋돼 활성 ADMIN 이 0명이 된다(write skew). 판정 전에 이 잠금을 잡으면 뒤
   * 트랜잭션은 앞 트랜잭션 커밋 뒤의 수를 보고 거부된다. 판정·쓰기보다 먼저, 트랜잭션 첫머리에서 잡아야 한다.
   */
  public void acquireTenantAdminLock(long tenantId) {
    dsl.execute("SELECT pg_advisory_xact_lock(?, ?)", TENANT_ADMIN_LOCK_CLASS, (int) tenantId);
  }

  public UserResponse save(String username, String email, String password, String name) {
    return dsl.insertInto(USER)
        .set(USER.USERNAME, username)
        .set(USER.EMAIL, email)
        .set(USER.PASSWORD, password)
        .set(USER.NAME, name)
        .returning(
            USER.ID,
            USER.USERNAME,
            USER.EMAIL,
            USER.NAME,
            USER.IS_ACTIVE,
            USER.CREATED_AT,
            USER.KIND)
        .fetchOne(userMapper(USER.IS_ACTIVE));
  }

  /**
   * AGENT 유저 생성 — password=NULL, kind='AGENT'. AGENT 는 로그인 흐름을 사용할 수 없고 API 키로만 인증한다.
   *
   * @return 생성된 사용자 응답
   */
  public UserResponse createAgent(String username, String email, String name) {
    return dsl.insertInto(USER)
        .set(USER.USERNAME, username)
        .set(USER.EMAIL, email)
        .set(USER.NAME, name)
        .set(USER.KIND, UserKind.AGENT)
        .setNull(USER.PASSWORD)
        .returning(
            USER.ID,
            USER.USERNAME,
            USER.EMAIL,
            USER.NAME,
            USER.IS_ACTIVE,
            USER.CREATED_AT,
            USER.KIND)
        .fetchOne(userMapper(USER.IS_ACTIVE));
  }

  /** 개인 비서용 AGENT user 생성(로그인 불가, password NULL). 생성된 id 반환. */
  public long createPersonalAssistantAgent(String username, String email) {
    return dsl.insertInto(USER)
        .set(USER.USERNAME, username)
        .set(USER.EMAIL, email)
        .set(USER.NAME, "개인 비서")
        .set(USER.KIND, UserKind.AGENT)
        .setNull(USER.PASSWORD)
        .returning(USER.ID)
        .fetchOne(USER.ID);
  }

  /**
   * 사용자 목록을 active 테넌트로 스코프한다(설정 > 사용자 관리 / DM 수신자 검색 등 공용). user 는 전역 테이블이라 RLS 가 걸리지 않으므로
   * membership 조인으로 명시적으로 테넌트 멤버만 거른다(다른 테넌트 사용자 누출 방지). membership.(user_id, tenant_id) 는 유일하므로 행
   * 중복 없음. {@link #countByTenant} 와 동일 조인을 사용해 count 와 page 가 일치한다.
   *
   * @param kind {@link com.workplace.user.dto.UserKind#HUMAN}/{@link
   *     com.workplace.user.dto.UserKind#AGENT} 단일 필터 또는 {@link
   *     com.workplace.user.dto.UserKind#ALL_FILTER}(필터 없음). 호출부는 기본값을 HUMAN 으로 둬서(설정 > 사용자 관리) 기존
   *     동작을 유지하고, 에이전트를 포함해야 하는 화면(예: 새 메시지 받는사람 검색)만 명시적으로 AGENT/ALL 을 넘긴다.
   */
  public List<UserResponse> findAllPaginated(
      Long tenantId, String search, int page, int size, String kind) {
    return fetchPage(tenantId, search, page, size, kind, null, List.of(USER.ID.asc()));
  }

  /**
   * 역할 필터가 있는 구성원 목록(WP-2633) — roleId 가 null 이면 역할로 거르지 않는다. 정렬은 옛 /members 와 같게(검색어와 정확히 일치하는 행
   * 먼저 → 이름 → id, #844) 둬 구성원 목록이 /users 로 옮겨도 검색 결과 순서가 바뀌지 않게 한다. GET /users 는 모든 호출자가 이 경로를 쓴다.
   * 위 5인자 메서드(id 순)는 {@code UserService.getUsers} 용으로 남아 있고 운영 컨트롤러는 부르지 않는다.
   */
  public List<UserResponse> findAllPaginated(
      Long tenantId, String search, int page, int size, String kind, Long roleId) {
    return fetchPage(tenantId, search, page, size, kind, roleId, memberSortFields(search));
  }

  /** 구성원 목록 정렬 키 — 검색어가 있으면 정확일치(대소문자 무시) 행을 앞에 두고, 이름, id 순(MemberDirectoryRepository 와 동일). */
  private static List<org.jooq.SortField<?>> memberSortFields(String search) {
    if (search == null || search.isBlank())
      return List.of(NameOrder.key(USER.NAME).asc(), USER.ID.asc());
    String term = search.trim();
    org.jooq.SortField<Integer> exactFirst =
        DSL.when(
                USER.USERNAME
                    .equalIgnoreCase(term)
                    .or(USER.NAME.equalIgnoreCase(term))
                    .or(USER.EMAIL.equalIgnoreCase(term)),
                DSL.inline(0))
            .otherwise(DSL.inline(1))
            .asc();
    return List.of(exactFirst, NameOrder.key(USER.NAME).asc(), USER.ID.asc());
  }

  private List<UserResponse> fetchPage(
      Long tenantId,
      String search,
      int page,
      int size,
      String kind,
      Long roleId,
      List<? extends org.jooq.OrderField<?>> order) {
    // WP-417: 정지(SUSPENDED) 멤버도 목록에 남겨(관리자가 다시 활성화할 수 있게) active=false 로 내보낸다.
    return dsl.select(
            USER.ID,
            USER.USERNAME,
            USER.EMAIL,
            USER.NAME,
            WORKSPACE_ACTIVE,
            USER.CREATED_AT,
            USER.KIND)
        .from(USER)
        .join(MEMBERSHIP)
        .on(USER.ID.eq(MEMBERSHIP.USER_ID))
        .where(tenantSearchCondition(tenantId, search, kind, roleId))
        .orderBy(order)
        .limit(size)
        // long 으로 곱한다 — int 로 곱하면 아주 큰 page 에서 넘쳐 첫 페이지·음수 오프셋이 됐다(WP-774).
        .offset((long) page * size)
        .fetch(userMapper(WORKSPACE_ACTIVE));
  }

  /** active 테넌트 멤버 수(사용자 목록 페이지네이션용). kind 의미는 {@link #findAllPaginated} 와 동일. */
  public long countByTenant(Long tenantId, String search, String kind) {
    return countByTenant(tenantId, search, kind, null);
  }

  /** 역할 필터가 있는 멤버 수(WP-2633) — 목록과 같은 조건이라 총 인원이 목록과 어긋나지 않는다. */
  public long countByTenant(Long tenantId, String search, String kind, Long roleId) {
    return dsl.select(count())
        .from(USER)
        .join(MEMBERSHIP)
        .on(USER.ID.eq(MEMBERSHIP.USER_ID))
        .where(tenantSearchCondition(tenantId, search, kind, roleId))
        .fetchOne(0, Long.class);
  }

  /**
   * 테넌트 멤버십 + kind 필터 + (선택) 검색어 조건 — 목록/카운트 쿼리 공용. kind 가 {@link
   * com.workplace.user.dto.UserKind#ALL_FILTER}면 kind 조건 자체를 걸지 않아 HUMAN/AGENT 모두 노출한다(DM 수신자 검색
   * 등). 그 외 값은 해당 kind 로 좁힌다.
   */
  private Condition tenantSearchCondition(Long tenantId, String search, String kind, Long roleId) {
    Condition condition = MEMBERSHIP.TENANT_ID.eq(tenantId);
    // 역할 필터(WP-2633) — 그 역할을 가진 사람만. exists 라 한 사람이 같은 역할 행을 여럿 가져도 목록·총 인원이 늘어나지 않는다.
    if (roleId != null) {
      condition =
          condition.and(
              DSL.exists(
                  DSL.selectOne()
                      .from(USER_ROLE)
                      .where(USER_ROLE.USER_ID.eq(USER.ID))
                      .and(USER_ROLE.ROLE_ID.eq(roleId))
                      // user_role RLS 는 FORCE 가 아니라 거기에만 기대지 않고 테넌트를 명시한다
                      .and(USER_ROLE.TENANT_ID.eq(tenantId))));
    }
    if (!UserKind.ALL_FILTER.equals(kind)) {
      String effectiveKind = kind != null ? kind : UserKind.HUMAN;
      condition = condition.and(USER.KIND.eq(effectiveKind));
    }
    if (search != null && !search.isBlank()) {
      String pattern = LikePatternUtils.containsPattern(search);
      condition =
          condition.and(
              USER.USERNAME
                  .likeIgnoreCase(pattern, '\\')
                  .or(USER.NAME.likeIgnoreCase(pattern, '\\'))
                  .or(USER.EMAIL.likeIgnoreCase(pattern, '\\')));
    }
    return condition;
  }

  /** 전역 사용자 수(테넌트 무관). 가입 부트스트랩("첫 사용자") 판정 등 시스템 전역 집계에만 사용. */
  public long countAll(String search) {
    Condition condition = trueCondition();

    if (search != null && !search.isBlank()) {
      String pattern = LikePatternUtils.containsPattern(search);
      condition =
          condition.and(
              USER.USERNAME
                  .likeIgnoreCase(pattern, '\\')
                  .or(USER.NAME.likeIgnoreCase(pattern, '\\'))
                  .or(USER.EMAIL.likeIgnoreCase(pattern, '\\')));
    }

    return dsl.select(count()).from(USER).where(condition).fetchOne(0, Long.class);
  }

  public void update(Long id, String name, String email) {
    dsl.update(USER)
        .set(USER.NAME, name)
        .set(USER.EMAIL, email)
        .set(USER.UPDATED_AT, LocalDateTime.now())
        .where(USER.ID.eq(id))
        .execute();
  }

  public void updatePassword(Long id, String encodedPassword) {
    dsl.update(USER)
        .set(USER.PASSWORD, encodedPassword)
        .set(USER.UPDATED_AT, LocalDateTime.now())
        .where(USER.ID.eq(id))
        .execute();
  }

  /** id 로 사용자 삭제 (CASCADE). Phase 5a AGENT 삭제용 — 일반 HUMAN 에는 사용 금지. */
  public void deleteById(Long id) {
    dsl.deleteFrom(USER).where(USER.ID.eq(id)).execute();
  }

  /**
   * 전역 계정 활성 여부(user.is_active)를 바꾼다. WP-417 이후 워크스페이스 관리자의 「활성 상태」 토글은 이 메서드가 아니라 멤버십 상태
   * (MembershipRepository#updateStatus)를 바꾼다 — 전역 값은 모든 워크스페이스·운영자 콘솔 로그인을 막으므로 테넌트 범위 API 에서 쓰지
   * 않는다. 끄더라도 프로젝트 부서 멤버 정리(담당 해제·AI 작업 취소·워처, ProjectMemberDeparture)를 부르는 이벤트를 내지 않으므로 운영 경로에서
   * 쓰려면 정지처럼 이벤트(WorkspaceMembershipSuspended)를 내는 서비스를 거쳐야 한다(WP-1128). 지금은 로그인 차단 테스트만 쓴다.
   */
  public void setActive(Long id, boolean active) {
    dsl.update(USER)
        .set(USER.IS_ACTIVE, active)
        .set(USER.UPDATED_AT, LocalDateTime.now())
        .where(USER.ID.eq(id))
        .execute();
  }

  /**
   * 워크스페이스의 활성 ADMIN 사용자 수를 반환한다. 마지막 ADMIN 비활성화 방지 체크에 사용 (#146).
   *
   * <p>WP-417: "활성"은 이 워크스페이스 기준 — 전역 is_active 이면서 <b>이 테넌트 멤버십이 ACTIVE</b> 인 ADMIN 만 센다.
   * membership 은 RLS 비대상 전역 테이블이라 tenant_id 조건을 명시해야 다른 워크스페이스의 멤버십 행이 섞이지 않는다. user_role/role 은
   * RLS 로 현재 테넌트만 보이지만 의도를 드러내려 user_role.tenant_id 도 명시한다.
   *
   * @return 이 워크스페이스에서 활성인 ADMIN 수
   */
  public int countActiveAdmins(Long tenantId) {
    return dsl.select(count())
        .from(workspaceAdminJoin(tenantId))
        .where(workspaceActiveAdmin(tenantId))
        .fetchOne(0, Integer.class);
  }

  /**
   * 「이 워크스페이스의 활성 ADMIN」 판정용 조인(사람 + 역할 + 이 테넌트 멤버십) — {@link #countActiveAdmins}·{@link
   * #findWorkspaceActiveAdminIds}·{@link #isWorkspaceActiveAdmin} 가 같은 규칙을 쓰게 한곳에 둔다.
   */
  private static Table<?> workspaceAdminJoin(Long tenantId) {
    return USER.join(USER_ROLE)
        .on(USER_ROLE.USER_ID.eq(USER.ID))
        .join(ROLE)
        .on(ROLE.ID.eq(USER_ROLE.ROLE_ID))
        .join(MEMBERSHIP)
        .on(WorkspaceActive.join(tenantId));
  }

  /** {@link #workspaceAdminJoin} 위의 술어 — ADMIN 역할 && 이 테넌트 역할 행 && 전역 활성 && 이 테넌트 멤버십 ACTIVE. */
  private static Condition workspaceActiveAdmin(Long tenantId) {
    return ROLE.NAME
        .eq("ADMIN")
        .and(USER_ROLE.TENANT_ID.eq(tenantId))
        .and(WorkspaceActive.condition());
  }

  /**
   * 이 워크스페이스의 활성 ADMIN id 목록(WP-1254) — 관리자 화면 실시간 갱신(TENANT_ADMIN scope)의 수신자. {@link
   * #countActiveAdmins} 와 같은 조인·술어(ADMIN 역할 && 전역 활성 && 이 테넌트 멤버십 ACTIVE)로 고른다. 역할이 여러 개여도 한 번만
   * 나온다.
   */
  public List<Long> findWorkspaceActiveAdminIds(Long tenantId) {
    return dsl.selectDistinct(USER.ID)
        .from(workspaceAdminJoin(tenantId))
        .where(workspaceActiveAdmin(tenantId))
        .fetch(USER.ID);
  }

  /**
   * 이 워크스페이스의 활성 「사람」 ADMIN id 목록(WP-2361) — AI 실행 환경 디스크 알림의 받는 사람. {@link
   * #findWorkspaceActiveAdminIds} 와 같은 조인·술어에 사람(HUMAN)만 더한다 — AI 관리자는 인박스를 보지 않는다.
   */
  public List<Long> findWorkspaceActiveHumanAdminIds(Long tenantId) {
    return dsl.selectDistinct(USER.ID)
        .from(workspaceAdminJoin(tenantId))
        .where(workspaceActiveAdmin(tenantId))
        .and(USER.KIND.eq(UserKind.HUMAN))
        .orderBy(USER.ID)
        .fetch(USER.ID);
  }

  /**
   * WP-417: 대상이 이 워크스페이스의 활성 ADMIN 인지(ADMIN 역할 && 전역 활성 && 이 테넌트 멤버십 ACTIVE) — 대상 정지가 활성 ADMIN 수를
   * 줄이는지 판정하는 한 번의 쿼리. {@link #countActiveAdmins} 와 같은 조인·술어를 대상 한 명에 건다.
   */
  public boolean isWorkspaceActiveAdmin(Long userId, Long tenantId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(workspaceAdminJoin(tenantId))
            .where(USER.ID.eq(userId))
            .and(workspaceActiveAdmin(tenantId)));
  }

  public void addRole(Long userId, Long roleId) {
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, userId)
        .set(USER_ROLE.ROLE_ID, roleId)
        .execute();
  }

  public void setRoles(Long userId, List<Long> roleIds) {
    dsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.eq(userId)).execute();

    if (!roleIds.isEmpty()) {
      var insert = dsl.insertInto(USER_ROLE, USER_ROLE.USER_ID, USER_ROLE.ROLE_ID);
      // WP-821: 같은 id 가 두 번 오면 기본 키 충돌(409)이 났다 — 집합 교체이므로 순서를 지켜 한 번씩만 넣는다.
      for (Long roleId : new LinkedHashSet<>(roleIds)) {
        insert = insert.values(userId, roleId);
      }
      insert.execute();
    }
  }

  /** userId 목록 → name 맵(개인 프로젝트 소유자 폴백용). */
  public java.util.Map<Long, String> findNamesByIds(java.util.Collection<Long> ids) {
    java.util.Map<Long, String> result = new java.util.LinkedHashMap<>();
    if (ids.isEmpty()) return result;
    dsl.select(USER.ID, USER.NAME)
        .from(USER)
        .where(USER.ID.in(ids))
        .fetch()
        .forEach(r -> result.put(r.get(USER.ID), r.get(USER.NAME)));
    return result;
  }

  /** WP-48: 테넌트의 ACTIVE 구성원 중 비밀번호가 없는 활성 HUMAN 수 — SSO 끄기 전 확인 다이얼로그용. */
  public long countPasswordlessHumanMembers(Long tenantId) {
    return dsl.selectCount()
        .from(USER)
        .join(MEMBERSHIP)
        .on(MEMBERSHIP.USER_ID.eq(USER.ID))
        .where(MEMBERSHIP.TENANT_ID.eq(tenantId))
        .and(MEMBERSHIP.STATUS.eq("ACTIVE"))
        .and(USER.PASSWORD.isNull())
        .and(USER.KIND.eq("HUMAN"))
        .and(USER.IS_ACTIVE.isTrue())
        .fetchOne(0, long.class);
  }

  // ---- 프로필 아바타(WP-1222) ----

  /** 내 정보(/users/me) 부가 값 — 비밀번호가 있는지(SSO 전용 계정 구분)와 아바타 해시(null = 기본 아바타). */
  public record PasswordAndAvatar(boolean hasPassword, String avatarHash) {}

  /** 비밀번호 유무와 아바타 해시를 한 쿼리로 읽는다 — 따로 읽으면 /users/me 마다 조회가 하나 더 든다. 없는 사용자면 (false, null). */
  public PasswordAndAvatar findPasswordAndAvatar(Long id) {
    return dsl.select(DSL.field(USER.PASSWORD.isNotNull()), USER.AVATAR_HASH)
        .from(USER)
        .where(USER.ID.eq(id))
        .fetchOptional(r -> new PasswordAndAvatar(Boolean.TRUE.equals(r.value1()), r.value2()))
        .orElse(new PasswordAndAvatar(false, null));
  }

  /**
   * 사용자 행을 잠그고(SELECT … FOR UPDATE) 지금 아바타 해시를 읽는다. 아바타를 바꾸거나 지우는 두 요청이 겹쳐도 차례로 처리되어, 각자 「자기가 바꾸기
   * 직전 값」만 옛 값으로 보고 지운다 — 다른 요청이 막 넣은(DB 가 가리키는) 폴더를 지우지 않게. 트랜잭션 안에서만 부른다.
   */
  public Optional<String> findAvatarHashForUpdate(Long id) {
    return dsl.select(USER.AVATAR_HASH)
        .from(USER)
        .where(USER.ID.eq(id))
        .forUpdate()
        .fetchOptional(USER.AVATAR_HASH);
  }

  /**
   * 아바타 해시를 바꾼다(null 이면 기본 아바타로 되돌림). 호출부가 {@link #findAvatarHashForUpdate} 로 행을 잠그고 옛 값을 읽은 뒤 부른다.
   */
  public void updateAvatarHash(Long id, String hash) {
    dsl.update(USER)
        .set(USER.AVATAR_HASH, hash)
        .set(USER.UPDATED_AT, LocalDateTime.now())
        .where(USER.ID.eq(id))
        .execute();
  }

  /** 아바타를 가진 이 워크스페이스 구성원 한 명 — (userId, hash). */
  public record MemberAvatar(long userId, String hash) {}

  /**
   * 이 워크스페이스 구성원(사람·AI, 정지 포함) 중 아바타가 있는 사람만. user 는 전역 테이블이라 membership 조인으로 테넌트를 명시해 거른다 — 다른
   * 워크스페이스 사용자를 내보내지 않는다. 정지된 구성원도 넣는 것은 그 사람이 남긴 메시지·이슈에 얼굴이 계속 보여야 하기 때문이다. 웹이 userId 로 맵을 만들어
   * 찾으므로 순서는 정하지 않는다(정렬 비용을 쓰지 않는다).
   */
  public List<MemberAvatar> findMemberAvatars(long tenantId) {
    return dsl.select(USER.ID, USER.AVATAR_HASH)
        .from(USER)
        .join(MEMBERSHIP)
        .on(WorkspaceActive.join(tenantId))
        .where(USER.AVATAR_HASH.isNotNull())
        .fetch(r -> new MemberAvatar(r.get(USER.ID), r.get(USER.AVATAR_HASH)));
  }
}
