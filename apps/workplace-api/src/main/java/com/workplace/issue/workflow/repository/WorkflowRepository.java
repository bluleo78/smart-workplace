package com.workplace.issue.workflow.repository;

import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.WORKFLOW;
import static com.workplace.jooq.Tables.WORKFLOW_VERSION;
import static org.jooq.impl.DSL.exists;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.lower;
import static org.jooq.impl.DSL.max;
import static org.jooq.impl.DSL.notExists;
import static org.jooq.impl.DSL.selectOne;

import com.workplace.global.util.NameOrder;
import com.workplace.jooq.tables.records.WorkflowRecord;
import com.workplace.jooq.tables.records.WorkflowVersionRecord;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.JSONB;
import org.jooq.Record4;
import org.jooq.SelectJoinStep;
import org.springframework.stereotype.Repository;

/**
 * 워크플로우 정의(workflow)·게시 버전(workflow_version) 저장소(WP-1984). 테넌트 격리는 RLS 와 tenant_id GUC 기본값이 맡으므로
 * tenant_id 를 넣지 않는다. 다만 RLS 는 FK 삽입을 막지 않으므로 부모 id(프로젝트·정의)는 부르는 쪽이 권한 확인·잠금을 지난 값만 넘긴다.
 *
 * <p>트랜잭션·시각·검사는 부르는 쪽(서비스) 몫이다. 저장소는 부르는 쪽 트랜잭션 안에서 돌고, 넘겨받은 시각을 그대로 쓰며, YAML·JSON 의 내용(크기·NUL 등)은
 * 검사하지 않는다. 게시 버전은 고치지 않는 것이 규칙이라 버전을 갱신하는 메서드를 일부러 두지 않는다.
 */
@Repository
@RequiredArgsConstructor
public class WorkflowRepository {

  private final DSLContext dsl;

  /**
   * 새 정의를 만든다(꺼짐, 활성 버전 없음). 같은 프로젝트에 대소문자만 다른 이름이 있으면 DuplicateKeyException — 유일 위반은 Spring 의 jOOQ
   * 예외 변환이 그 예외로 바꾼다. 이 표에서 쓰기가 부딪칠 수 있는 유일 제약은 이름 색인뿐이다. 유일 제약을 더하면 부르는 쪽의 이름 중복 해석도 함께 본다. {@code
   * projectId} 는 부르는 쪽이 권한 확인을 지난 값만 넘긴다 — RLS 는 FK 삽입을 막지 않는다.
   */
  public long insert(long projectId, String name, String yaml, long actorId, Instant at) {
    return dsl.insertInto(WORKFLOW)
        .set(WORKFLOW.PROJECT_ID, projectId)
        .set(WORKFLOW.NAME, name)
        .set(WORKFLOW.DRAFT_YAML, yaml)
        .set(WORKFLOW.DRAFT_UPDATED_BY, actorId)
        .set(WORKFLOW.DRAFT_UPDATED_AT, utc(at))
        .returning(WORKFLOW.ID)
        .fetchSingle()
        .getId();
  }

  /** id 로 정의를 읽는다. 다른 테넌트의 것은 RLS 로 보이지 않는다. */
  public Optional<WorkflowRow> findById(long id) {
    return dsl.selectFrom(WORKFLOW).where(WORKFLOW.ID.eq(id)).fetchOptional().map(this::toRow);
  }

  /**
   * 정의를 행 잠금(FOR UPDATE)으로 읽는다. 부르는 쪽 트랜잭션 안에서 불러야 잠금이 유지되며, 게시(번호 매김)·활성 버전 지정처럼 같은 정의를 동시에 바꾸는
   * 쓰기를 직렬화하려고 쓴다.
   */
  public Optional<WorkflowRow> lockById(long id) {
    return dsl.selectFrom(WORKFLOW)
        .where(WORKFLOW.ID.eq(id))
        .and(WORKFLOW.DELETED_AT.isNull())
        .forUpdate()
        .fetchOptional()
        .map(this::toRow);
  }

  /**
   * 지우지 않은 정의를 공유 잠금(FOR SHARE)으로 읽는다(WP-2180) — 실행 시작이 숨김 삭제와 겹치지 않게 한다. 부르는 쪽 트랜잭션 안에서 불러야 잠금이
   * 유지된다.
   *
   * <ul>
   *   <li>삭제가 먼저 {@link #lockById}(FOR UPDATE)로 잠갔으면 시작은 그 뒤에 기다린다. 삭제가 커밋되면 Postgres 가 새 행으로
   *       {@code deleted_at IS NULL} 을 다시 따지므로 행이 빠지고 시작은 「없음」으로 끝난다.
   *   <li>시작이 먼저 잠갔으면 삭제가 기다리고, 시작이 커밋한 뒤 진행 중 실행 수를 세므로 그 실행을 보고 409 로 거절한다.
   *   <li>공유 잠금끼리는 막지 않으므로 여러 이슈의 동시 시작은 서로 기다리지 않는다.
   *   <li>시작은 이슈 → 정의 순으로 잠그고 삭제는 이슈를 잠그지 않으므로 교착이 생기지 않는다.
   * </ul>
   */
  public Optional<WorkflowRow> lockByIdForShare(long id) {
    return dsl.selectFrom(WORKFLOW)
        .where(WORKFLOW.ID.eq(id))
        .and(WORKFLOW.DELETED_AT.isNull())
        .forShare()
        .fetchOptional()
        .map(this::toRow);
  }

  /**
   * 프로젝트의 정의 목록 요약 — 한글 먼저 이름순({@link NameOrder})·id 순. 초안·활성 원문은 나르지 않고 다른지(draftChanged)만 DB 에서
   * 계산한다: 정의 수에 상한이 없어 원문을 실으면 읽기 한 번이 공유 API 힙을 넘길 수 있다.
   */
  public List<WorkflowSummaryRow> findByProject(long projectId) {
    Field<Boolean> draftChanged =
        field(
            WORKFLOW
                .ACTIVE_VERSION_ID
                .isNull()
                .or(WORKFLOW.DRAFT_YAML.isDistinctFrom(WORKFLOW_VERSION.SOURCE_YAML)));
    return dsl.select(
            WORKFLOW.ID,
            WORKFLOW.NAME,
            WORKFLOW.ENABLED,
            WORKFLOW_VERSION.VERSION_NO,
            draftChanged,
            WORKFLOW.ACTIVE_VERSION_ID)
        .from(WORKFLOW)
        .leftJoin(WORKFLOW_VERSION)
        .on(WORKFLOW_VERSION.ID.eq(WORKFLOW.ACTIVE_VERSION_ID))
        .where(WORKFLOW.PROJECT_ID.eq(projectId))
        .and(WORKFLOW.DELETED_AT.isNull())
        .orderBy(NameOrder.key(WORKFLOW.NAME).asc(), WORKFLOW.ID)
        .fetch(
            r ->
                new WorkflowSummaryRow(
                    r.value1(), r.value2(), r.value3(), r.value4(), r.value5(), r.value6()));
  }

  /**
   * 같은 프로젝트에 같은 이름(대소문자 무시)이 있는지. {@code exceptId} 의 정의는 겹침에서 뺀다(자기 이름을 다시 저장하는 경우). 비교를 DB {@code
   * lower()} 양쪽에 맡겨 유일 색인과 같은 규칙을 쓴다.
   */
  public boolean existsByName(long projectId, String name, Long exceptId) {
    Condition c =
        WORKFLOW
            .PROJECT_ID
            .eq(projectId)
            .and(WORKFLOW.DELETED_AT.isNull())
            .and(lower(WORKFLOW.NAME).eq(lower(name)));
    if (exceptId != null) {
      c = c.and(WORKFLOW.ID.ne(exceptId));
    }
    return dsl.fetchExists(WORKFLOW, c);
  }

  /** 초안을 덮어쓴다(게시 버전은 건드리지 않는다). 저장자와 시각은 넘겨받은 값 그대로. */
  public void updateDraft(long id, String yaml, long actorId, Instant at) {
    dsl.update(WORKFLOW)
        .set(WORKFLOW.DRAFT_YAML, yaml)
        .set(WORKFLOW.DRAFT_UPDATED_BY, actorId)
        .set(WORKFLOW.DRAFT_UPDATED_AT, utc(at))
        .where(WORKFLOW.ID.eq(id))
        .execute();
  }

  /**
   * 이름을 바꾼다. 다른 정의와 겹치면(대소문자 무시) DuplicateKeyException — {@link #insert} 와 같은 Spring 변환이며, 유일 제약을
   * 더하면 부르는 쪽의 해석도 함께 본다.
   */
  public void updateName(long id, String name) {
    dsl.update(WORKFLOW).set(WORKFLOW.NAME, name).where(WORKFLOW.ID.eq(id)).execute();
  }

  /** 켜짐 여부를 바꾼다. */
  public void updateEnabled(long id, boolean enabled) {
    dsl.update(WORKFLOW).set(WORKFLOW.ENABLED, enabled).where(WORKFLOW.ID.eq(id)).execute();
  }

  /**
   * 숨김 삭제 — {@code deleted_at} 을 찍고 끈다(WP-2180). 실행이 버전을 ON DELETE 없이 참조해 물리 삭제할 수 없고, 지난 기록은 남겨야
   * 한다. 꺼 두므로 켜진 정의를 찾는 어떤 경로에도 다시 잡히지 않는다. 이미 지운 것은 건드리지 않는다.
   */
  public void markDeleted(long id, Instant at) {
    dsl.update(WORKFLOW)
        .set(WORKFLOW.DELETED_AT, utc(at))
        .set(WORKFLOW.ENABLED, false)
        .where(WORKFLOW.ID.eq(id))
        .and(WORKFLOW.DELETED_AT.isNull())
        .execute();
  }

  /**
   * 새 게시 버전을 쌓는다 — 번호는 그 정의의 마지막 번호 + 1(처음은 1). 번호를 읽고 넣는 사이에 다른 게시가 끼지 않도록 부르는 쪽이 먼저 {@link
   * #lockById} 로 정의 행을 잠갔다고 전제한다(어기면 유일 제약 위반으로 막힌다 — 이 번호 충돌도 이름 중복과 같은 DuplicateKeyException 이므로
   * 부르는 쪽이 이름 중복으로 읽지 않게 한다). {@code modelJson} 은 Task 1 의 {@code WorkflowModelJson.write} 글을 그대로
   * JSONB 로 넣는다. {@code workflowId} 는 부르는 쪽이 권한 확인·잠금을 지난 값만 넘긴다 — RLS 는 FK 삽입을 막지 않는다.
   */
  public WorkflowVersionRow insertVersion(
      long workflowId, String sourceYaml, String modelJson, long actorId) {
    Integer max =
        dsl.select(max(WORKFLOW_VERSION.VERSION_NO))
            .from(WORKFLOW_VERSION)
            .where(WORKFLOW_VERSION.WORKFLOW_ID.eq(workflowId))
            .fetchSingle()
            .value1();
    int next = (max == null ? 0 : max) + 1;
    return toVersionRow(
        dsl.insertInto(WORKFLOW_VERSION)
            .set(WORKFLOW_VERSION.WORKFLOW_ID, workflowId)
            .set(WORKFLOW_VERSION.VERSION_NO, next)
            .set(WORKFLOW_VERSION.SOURCE_YAML, sourceYaml)
            .set(WORKFLOW_VERSION.MODEL, JSONB.valueOf(modelJson))
            .set(WORKFLOW_VERSION.CREATED_BY, actorId)
            .returning()
            .fetchSingle());
  }

  /**
   * 활성 버전을 지정한다. 그 버전이 이 정의의 것일 때만 바꾸며(같은 UPDATE 의 조건), 바뀐 행이 없으면 — 정의가 없거나 다른 정의의 버전이면 — 서비스의 결함이라
   * IllegalStateException 을 던진다.
   */
  public void setActiveVersion(long id, long versionId) {
    int updated =
        dsl.update(WORKFLOW)
            .set(WORKFLOW.ACTIVE_VERSION_ID, versionId)
            .where(WORKFLOW.ID.eq(id))
            .and(
                exists(
                    selectOne()
                        .from(WORKFLOW_VERSION)
                        .where(WORKFLOW_VERSION.ID.eq(versionId))
                        .and(WORKFLOW_VERSION.WORKFLOW_ID.eq(id))))
            .execute();
    if (updated == 0) {
      throw new IllegalStateException(
          "workflow " + id + " 의 버전이 아니거나 정의가 없다: versionId=" + versionId);
    }
  }

  /** 정의의 게시 버전 요약들 — 새 번호가 먼저. 원문·모델은 쌓이기만 하므로 나르지 않는다(하나씩은 {@link #findVersion}). */
  public List<WorkflowVersionSummaryRow> findVersions(long workflowId) {
    return selectVersionSummary()
        .where(WORKFLOW_VERSION.WORKFLOW_ID.eq(workflowId))
        .orderBy(WORKFLOW_VERSION.VERSION_NO.desc())
        .fetch(this::toSummaryRow);
  }

  /** 정의의 버전 하나를 번호로 읽는다. */
  public Optional<WorkflowVersionRow> findVersion(long workflowId, int no) {
    return dsl.selectFrom(WORKFLOW_VERSION)
        .where(WORKFLOW_VERSION.WORKFLOW_ID.eq(workflowId))
        .and(WORKFLOW_VERSION.VERSION_NO.eq(no))
        .fetchOptional()
        .map(this::toVersionRow);
  }

  /** 버전을 id 로 읽는다. */
  public Optional<WorkflowVersionRow> findVersionById(long id) {
    return dsl.selectFrom(WORKFLOW_VERSION)
        .where(WORKFLOW_VERSION.ID.eq(id))
        .fetchOptional()
        .map(this::toVersionRow);
  }

  /**
   * 버전이 속한 정의 id 와 게시 번호만 id 로 읽는다(WP-1985) — 실행 view 는 이 둘만 쓰고 모델은 캐시에서 꺼내므로 원문·모델을 나르지 않는다. 다른
   * 테넌트의 것은 RLS 로 보이지 않는다.
   */
  public Optional<WorkflowVersionRef> findVersionRefById(long id) {
    return dsl.select(WORKFLOW_VERSION.WORKFLOW_ID, WORKFLOW_VERSION.VERSION_NO)
        .from(WORKFLOW_VERSION)
        .where(WORKFLOW_VERSION.ID.eq(id))
        .fetchOptional(r -> new WorkflowVersionRef(id, r.value1(), r.value2()));
  }

  /** 버전 요약을 id 로 읽는다 — 상세 응답은 번호·시각·게시자만 쓰므로 원문·모델(합쳐 수 MB 까지)을 나르지 않는다. */
  public Optional<WorkflowVersionSummaryRow> findVersionSummaryById(long id) {
    return selectVersionSummary()
        .where(WORKFLOW_VERSION.ID.eq(id))
        .fetchOptional(this::toSummaryRow);
  }

  /** 「켜진 프로젝트」인지 — 켜져 있고 활성 게시 버전이 있는 정의가 하나라도 있는가(둘 중 하나만으로는 아니다). */
  public boolean existsEnabledPublished(long projectId) {
    return dsl.fetchExists(
        WORKFLOW,
        WORKFLOW
            .PROJECT_ID
            .eq(projectId)
            .and(WORKFLOW.DELETED_AT.isNull())
            .and(WORKFLOW.ENABLED.isTrue())
            .and(WORKFLOW.ACTIVE_VERSION_ID.isNotNull()));
  }

  /**
   * 프로젝트의 켜져 있고 게시된 정의들의 활성 버전 id(WP-1986 코드 리뷰 I4) — 담당 지정의 깨우기 억제가 「이 이슈에 시작될 수 있는 정의가 있는가」를 시작
   * 조건으로 판정하는 데 쓴다. 정의 id 순. 다른 테넌트의 것은 RLS 로 보이지 않는다.
   */
  public List<Long> findEnabledPublishedVersionIds(long projectId) {
    // 「켜져 있고 게시됨」 조건을 한 곳(findEnabledPublishedDefs)에만 둔다.
    return findEnabledPublishedDefs(projectId).stream()
        .map(EnabledPublishedDef::activeVersionId)
        .toList();
  }

  /**
   * 켜져 있고 게시된 정의의 id·이름·활성 버전 id(WP-2120) — 담당 지정 자동 시작이 시작 조건을 정의마다 판정하고, 안내에 이름을 쓰는 데 쓴다. 정의 id
   * 순.
   *
   * <p>개인 프로젝트(WP-2638)는 워크플로우를 지원하지 않으므로 이미 정의가 남아 있어도 빈 목록이다 — 트리거·담당 지정 자동 시작이 후보를 고르는 한 곳이라,
   * 여기서 비우면 시작 시도 자체가 없어 예외로 이슈 생성·담당 지정 트랜잭션이 되돌아갈 일도 없다.
   */
  public List<EnabledPublishedDef> findEnabledPublishedDefs(long projectId) {
    return dsl.select(WORKFLOW.ID, WORKFLOW.NAME, WORKFLOW.ACTIVE_VERSION_ID)
        .from(WORKFLOW)
        .where(WORKFLOW.PROJECT_ID.eq(projectId))
        .and(WORKFLOW.DELETED_AT.isNull())
        .and(WORKFLOW.ENABLED.isTrue())
        .and(WORKFLOW.ACTIVE_VERSION_ID.isNotNull())
        .and(
            notExists(
                selectOne()
                    .from(PROJECT)
                    .where(PROJECT.ID.eq(projectId))
                    .and(PROJECT.TYPE.eq("PERSONAL"))))
        .orderBy(WORKFLOW.ID)
        .fetch(r -> new EnabledPublishedDef(r.value1(), r.value2(), r.value3()));
  }

  /** {@link #findEnabledPublishedDefs} 의 한 행. */
  public record EnabledPublishedDef(long id, String name, long activeVersionId) {}

  /**
   * 이 테넌트(RLS)의 켜져 있고 게시된 정의 전부 — 일정 트리거 폴러(WP-2185)가 매분 지금 분의 회차를 고르는 데 쓴다. 모델은 부르는 쪽이 활성 버전 id 로
   * 캐시에서 꺼낸다. 정의 id 순.
   */
  public List<EnabledPublishedInTenant> findEnabledPublishedInTenant() {
    return dsl.select(WORKFLOW.ID, WORKFLOW.PROJECT_ID, WORKFLOW.NAME, WORKFLOW.ACTIVE_VERSION_ID)
        .from(WORKFLOW)
        // 지운(휴지통) 프로젝트의 정의는 뺀다 — 프로젝트 삭제는 프로젝트 행에만 deleted_at 을 찍어 정의가 켜진 채 남는데, 그대로 두면 회차마다
        // 「프로젝트를 찾을 수 없음」 SKIPPED 행이 끝없이 쌓인다.
        .join(PROJECT)
        .on(PROJECT.ID.eq(WORKFLOW.PROJECT_ID))
        .where(WORKFLOW.DELETED_AT.isNull())
        .and(PROJECT.DELETED_AT.isNull())
        // 개인 프로젝트(WP-2638)는 워크플로우를 지원하지 않아 남아 있는 일정 정의도 뺀다 — 두면 회차마다 이슈를 만들었다가 시작이 빈 값이라
        // 되돌리는 일이 같은 분의 틱마다 되풀이된다.
        .and(PROJECT.TYPE.ne("PERSONAL"))
        .and(WORKFLOW.ENABLED.isTrue())
        .and(WORKFLOW.ACTIVE_VERSION_ID.isNotNull())
        .orderBy(WORKFLOW.ID)
        .fetch(r -> new EnabledPublishedInTenant(r.value1(), r.value2(), r.value3(), r.value4()));
  }

  /** {@link #findEnabledPublishedInTenant} 의 한 행 — 정의 id·프로젝트·이름·활성 버전 id. */
  public record EnabledPublishedInTenant(
      long id, long projectId, String name, long activeVersionId) {}

  /**
   * 프로젝트별 「켜기」 직렬화 잠금(WP-2119, 트랜잭션 종료 시 자동 해제) — 같은 프로젝트에서 두 정의가 동시에 켜져 서로의 겹침 검사를 지나치는 것을 막는다.
   * 2-인자 pg_advisory_xact_lock(classId=2119, projectId) 이며 UserRepository.acquireTenantAdminLock 과
   * 같은 관례다. 정의 행 잠금 뒤, 겹침 검사 앞에서 잡는다.
   */
  public void acquireProjectEnableLock(long projectId) {
    dsl.execute("SELECT pg_advisory_xact_lock(?, ?)", PROJECT_ENABLE_LOCK_CLASS, (int) projectId);
  }

  /** 켜기 잠금의 classId — 「classId = 이슈 번호」 관례. */
  private static final int PROJECT_ENABLE_LOCK_CLASS = 2119;

  /** 같은 프로젝트에서 켜져 있고 게시된 다른 정의의 이름과 활성 버전 id(겹침 검사용). {@code exceptId} 는 뺀다. 정의 id 순. */
  public List<EnabledPublished> findOtherEnabledPublished(long projectId, long exceptId) {
    return dsl.select(WORKFLOW.ID, WORKFLOW.NAME, WORKFLOW.ACTIVE_VERSION_ID)
        .from(WORKFLOW)
        .where(WORKFLOW.PROJECT_ID.eq(projectId))
        .and(WORKFLOW.ID.ne(exceptId))
        .and(WORKFLOW.DELETED_AT.isNull())
        .and(WORKFLOW.ENABLED.isTrue())
        .and(WORKFLOW.ACTIVE_VERSION_ID.isNotNull())
        .orderBy(WORKFLOW.ID)
        .fetch(r -> new EnabledPublished(r.value1(), r.value2(), r.value3()));
  }

  /** 켜진 게시 정의의 이름과 활성 버전 id. */
  public record EnabledPublished(long id, String name, long activeVersionId) {}

  /** 요약에 쓰는 칸만 고른다(원문·모델 없이). */
  private SelectJoinStep<Record4<Long, Integer, OffsetDateTime, Long>> selectVersionSummary() {
    return dsl.select(
            WORKFLOW_VERSION.ID,
            WORKFLOW_VERSION.VERSION_NO,
            WORKFLOW_VERSION.CREATED_AT,
            WORKFLOW_VERSION.CREATED_BY)
        .from(WORKFLOW_VERSION);
  }

  /** 요약 칸을 행으로 옮긴다. */
  private WorkflowVersionSummaryRow toSummaryRow(Record4<Long, Integer, OffsetDateTime, Long> r) {
    return new WorkflowVersionSummaryRow(
        r.value1(), r.value2(), r.value3().toInstant(), r.value4());
  }

  /** jOOQ 레코드를 행으로 옮긴다(시각은 Instant). */
  private WorkflowRow toRow(WorkflowRecord r) {
    return new WorkflowRow(
        r.getId(),
        r.getProjectId(),
        r.getName(),
        r.getEnabled(),
        r.getActiveVersionId(),
        r.getDraftYaml(),
        r.getDraftUpdatedBy(),
        r.getDraftUpdatedAt().toInstant(),
        r.getCreatedAt().toInstant(),
        r.getDeletedAt() == null ? null : r.getDeletedAt().toInstant());
  }

  /** 버전 레코드를 행으로 옮긴다(model 은 JSONB 의 글 그대로). */
  private WorkflowVersionRow toVersionRow(WorkflowVersionRecord r) {
    return new WorkflowVersionRow(
        r.getId(),
        r.getWorkflowId(),
        r.getVersionNo(),
        r.getSourceYaml(),
        r.getModel().data(),
        r.getCreatedBy(),
        r.getCreatedAt().toInstant());
  }

  /** Instant 를 DB 시각 칸에 넣을 UTC OffsetDateTime 으로. */
  private static OffsetDateTime utc(Instant at) {
    return OffsetDateTime.ofInstant(at, ZoneOffset.UTC);
  }
}
