package com.workplace.audit.repository;

import static org.jooq.impl.DSL.*;

import com.workplace.audit.dto.AuditLogFilter;
import com.workplace.audit.dto.AuditLogResponse;
import com.workplace.audit.service.AuditLogExportKey;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.util.LikePatternUtils;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.JSONB;
import org.jooq.Record;
import org.jooq.Record13;
import org.jooq.SelectLimitStep;
import org.jooq.Table;
import org.springframework.stereotype.Repository;

@Repository
@RequiredArgsConstructor
public class AuditLogRepository {

  private final DSLContext dsl;

  private static final Table<?> AUDIT_LOG = table(name("audit_log"));
  private static final Field<Long> AL_ID = field(name("audit_log", "id"), Long.class);
  private static final Field<Long> AL_USER_ID = field(name("audit_log", "user_id"), Long.class);
  private static final Field<String> AL_USERNAME =
      field(name("audit_log", "username"), String.class);
  private static final Field<String> AL_ACTION_TYPE =
      field(name("audit_log", "action_type"), String.class);
  private static final Field<String> AL_RESOURCE =
      field(name("audit_log", "resource"), String.class);
  private static final Field<String> AL_RESOURCE_ID =
      field(name("audit_log", "resource_id"), String.class);
  private static final Field<String> AL_DESCRIPTION =
      field(name("audit_log", "description"), String.class);
  private static final Field<LocalDateTime> AL_ACTION_TIME =
      field(name("audit_log", "action_time"), LocalDateTime.class);
  private static final Field<String> AL_IP_ADDRESS =
      field(name("audit_log", "ip_address"), String.class);
  private static final Field<String> AL_USER_AGENT =
      field(name("audit_log", "user_agent"), String.class);
  private static final Field<String> AL_RESULT = field(name("audit_log", "result"), String.class);
  private static final Field<String> AL_ERROR_MESSAGE =
      field(name("audit_log", "error_message"), String.class);
  private static final Field<JSONB> AL_METADATA = field(name("audit_log", "metadata"), JSONB.class);

  private AuditLogResponse mapToResponse(Record r) {
    JSONB jsonb = r.get(AL_METADATA);
    return new AuditLogResponse(
        r.get(AL_ID),
        r.get(AL_USER_ID),
        r.get(AL_USERNAME),
        r.get(AL_ACTION_TYPE),
        r.get(AL_RESOURCE),
        r.get(AL_RESOURCE_ID),
        r.get(AL_DESCRIPTION),
        r.get(AL_ACTION_TIME),
        r.get(AL_IP_ADDRESS),
        r.get(AL_USER_AGENT),
        r.get(AL_RESULT),
        r.get(AL_ERROR_MESSAGE),
        jsonb != null ? jsonb.data() : null);
  }

  public Long save(
      Long userId,
      String username,
      String actionType,
      String resource,
      String resourceId,
      String description,
      String ipAddress,
      String userAgent,
      String result,
      String errorMessage,
      JSONB metadata) {
    return dsl.insertInto(AUDIT_LOG)
        .set(AL_USER_ID, userId)
        .set(AL_USERNAME, username)
        .set(AL_ACTION_TYPE, actionType)
        .set(AL_RESOURCE, resource)
        .set(AL_RESOURCE_ID, resourceId)
        .set(AL_DESCRIPTION, description)
        .set(AL_IP_ADDRESS, ipAddress)
        .set(AL_USER_AGENT, userAgent)
        .set(AL_RESULT, result)
        .set(AL_ERROR_MESSAGE, errorMessage)
        .set(AL_METADATA, metadata)
        .returning(AL_ID)
        .fetchOne()
        .get(AL_ID);
  }

  /** 현재 트랜잭션의 app.tenant_id GUC(없으면 null) — 잠시 바꾼 뒤 되돌릴 값(WP-598). */
  public String currentTenantGuc() {
    return dsl.select(field("current_setting('app.tenant_id', true)", String.class))
        .fetchOne(0, String.class);
  }

  /** 현재 트랜잭션의 app.tenant_id GUC 를 바꾼다(트랜잭션-로컬 — 끝나면 풀 커넥션에 남지 않는다). */
  public void setTenantGuc(String tenantId) {
    dsl.execute("select set_config('app.tenant_id', ?, true)", tenantId);
  }

  public Optional<AuditLogResponse> findById(Long id) {
    return dsl.select(
            AL_ID,
            AL_USER_ID,
            AL_USERNAME,
            AL_ACTION_TYPE,
            AL_RESOURCE,
            AL_RESOURCE_ID,
            AL_DESCRIPTION,
            AL_ACTION_TIME,
            AL_IP_ADDRESS,
            AL_USER_AGENT,
            AL_RESULT,
            AL_ERROR_MESSAGE,
            AL_METADATA)
        .from(AUDIT_LOG)
        .where(AL_ID.eq(id))
        .fetchOptional(this::mapToResponse);
  }

  public List<AuditLogResponse> findByResource(
      String actionType, String resource, String resourceId) {
    var condition = AL_RESOURCE.eq(resource);

    if (actionType != null) {
      condition = condition.and(AL_ACTION_TYPE.eq(actionType));
    }

    if (resourceId != null) {
      condition = condition.and(AL_RESOURCE_ID.eq(resourceId));
    }

    return dsl.select(
            AL_ID,
            AL_USER_ID,
            AL_USERNAME,
            AL_ACTION_TYPE,
            AL_RESOURCE,
            AL_RESOURCE_ID,
            AL_DESCRIPTION,
            AL_ACTION_TIME,
            AL_IP_ADDRESS,
            AL_USER_AGENT,
            AL_RESULT,
            AL_ERROR_MESSAGE,
            AL_METADATA)
        .from(AUDIT_LOG)
        .where(condition)
        .orderBy(AL_ACTION_TIME.desc())
        .fetch(this::mapToResponse);
  }

  /**
   * 감사 로그 전체 조회 (페이지네이션 + 복합 필터)
   *
   * @param search 사용자명/설명 검색어
   * @param userId 사용자 ID 정확 일치 필터 (null이면 무제한, #89)
   * @param actionType 액션 유형 필터
   * @param resource 리소스 유형 필터
   * @param result 결과(SUCCESS/FAILURE) 필터
   * @param startDate 날짜 범위 시작 (inclusive, null이면 무제한)
   * @param endDate 날짜 범위 종료 (inclusive, null이면 무제한)
   * @param page 페이지 번호 (0부터)
   * @param size 페이지 크기
   */
  public PageResponse<AuditLogResponse> findAll(
      String search,
      Long userId,
      String actionType,
      String resource,
      String result,
      LocalDateTime startDate,
      LocalDateTime endDate,
      int page,
      int size) {
    Condition condition =
        buildCondition(
            new AuditLogFilter(search, userId, actionType, resource, result, startDate, endDate));

    long totalElements = dsl.selectCount().from(AUDIT_LOG).where(condition).fetchOne(0, long.class);

    List<AuditLogResponse> content =
        selectOrdered(condition)
            // long 으로 곱한다 — int 로 곱하면 아주 큰 page 에서 넘쳐 첫 페이지·음수 오프셋이 됐다(WP-774).
            .offset((long) page * size)
            .limit(size)
            .fetch(this::mapToResponse);

    int totalPages = (int) Math.ceil((double) totalElements / size);
    return new PageResponse<>(content, page, size, totalElements, totalPages);
  }

  /**
   * 목록·내보내기가 함께 쓰는 조회 — 같은 컬럼을 고르고 같은 순서로 정렬한다. id 보조 정렬(WP-182): 같은 시각 행의 순서가 요청마다 달라지면 페이지를 이어
   * 붙이는 무한 스크롤에서 행이 중복되거나 누락된다 — 정렬을 결정적으로 고정한다.
   */
  private SelectLimitStep<
          Record13<
              Long,
              Long,
              String,
              String,
              String,
              String,
              String,
              LocalDateTime,
              String,
              String,
              String,
              String,
              JSONB>>
      selectOrdered(Condition condition) {
    return dsl.select(
            AL_ID,
            AL_USER_ID,
            AL_USERNAME,
            AL_ACTION_TYPE,
            AL_RESOURCE,
            AL_RESOURCE_ID,
            AL_DESCRIPTION,
            AL_ACTION_TIME,
            AL_IP_ADDRESS,
            AL_USER_AGENT,
            AL_RESULT,
            AL_ERROR_MESSAGE,
            AL_METADATA)
        .from(AUDIT_LOG)
        .where(condition)
        .orderBy(AL_ACTION_TIME.desc(), AL_ID.desc());
  }

  /** 목록·내보내기가 함께 쓰는 WHERE 조건 — 같은 필터가 같은 행을 고르도록 한곳에서 만든다. */
  private Condition buildCondition(AuditLogFilter f) {
    Condition condition = noCondition();

    if (f.search() != null && !f.search().isBlank()) {
      String pattern = LikePatternUtils.containsPattern(f.search().trim());
      condition =
          condition.and(
              AL_USERNAME
                  .likeIgnoreCase(pattern, '\\')
                  .or(AL_DESCRIPTION.likeIgnoreCase(pattern, '\\')));
    }

    // 사용자별 정확 일치 필터 (#89): username free-text 검색과 달리 user_id 컬럼으로 직접 조회.
    if (f.userId() != null) {
      condition = condition.and(AL_USER_ID.eq(f.userId()));
    }

    if (f.actionType() != null && !f.actionType().isBlank()) {
      condition = condition.and(AL_ACTION_TYPE.eq(f.actionType()));
    }

    if (f.resource() != null && !f.resource().isBlank()) {
      condition = condition.and(AL_RESOURCE.eq(f.resource()));
    }

    if (f.result() != null && !f.result().isBlank()) {
      condition = condition.and(AL_RESULT.eq(f.result()));
    }

    // 날짜 범위 필터: startDate 이상, endDate 이하
    if (f.startDate() != null) {
      condition = condition.and(AL_ACTION_TIME.greaterOrEqual(f.startDate()));
    }

    if (f.endDate() != null) {
      condition = condition.and(AL_ACTION_TIME.lessOrEqual(f.endDate()));
    }
    return condition;
  }

  /** 지금 보이는(RLS 테넌트 범위) audit_log 전체의 최대 id — 내보내기 스냅숏 상한. 행이 없으면 0. */
  public long findMaxId() {
    Long max = dsl.select(max(AL_ID)).from(AUDIT_LOG).fetchOne(0, Long.class);
    return max == null ? 0L : max;
  }

  /** 내보내기 기준점 — 목록과 같은 정렬의 첫 행 (action_time, id) — id 가 maxId 이하인 행 중에서. 조건에 맞는 행이 없으면 빈 값. */
  public Optional<AuditLogExportKey> findFirstExportKey(AuditLogFilter f, long maxId) {
    return dsl.select(AL_ACTION_TIME, AL_ID)
        .from(AUDIT_LOG)
        .where(buildCondition(f).and(AL_ID.le(maxId)))
        .orderBy(AL_ACTION_TIME.desc(), AL_ID.desc())
        .limit(1)
        .fetchOptional(rec -> new AuditLogExportKey(rec.get(AL_ACTION_TIME), rec.get(AL_ID)));
  }

  /** 조건에 맞고 기준점 이하(anchor 포함)이며 id 가 maxId 이하인 행 수를 최대 max 까지만 센다 — 상한 판정용이라 전체를 세지 않는다. */
  public int countForExport(AuditLogFilter f, AuditLogExportKey anchor, long maxId, int max) {
    var limited =
        dsl.selectOne()
            .from(AUDIT_LOG)
            .where(buildCondition(f).and(keyAtOrBefore(anchor)).and(AL_ID.le(maxId)))
            .limit(max)
            .asTable("limited");
    return dsl.selectCount().from(limited).fetchOne(0, int.class);
  }

  /**
   * 내보내기 키셋 한 페이지 — 조건에 맞고 (action_time, id) 가 upper 이하(inclusive) 또는 미만인 행을 목록과 같은 정렬로 pageSize 건.
   * OFFSET 이 아니라 키 비교라 뒤 페이지도 비용이 같다.
   */
  public List<AuditLogResponse> findExportPage(
      AuditLogFilter f, AuditLogExportKey upper, boolean inclusive, long maxId, int pageSize) {
    Condition key =
        inclusive
            ? keyAtOrBefore(upper)
            : row(AL_ACTION_TIME, AL_ID).lt(row(upper.actionTime(), upper.id()));
    return selectOrdered(buildCondition(f).and(key).and(AL_ID.le(maxId)))
        .limit(pageSize)
        .fetch(this::mapToResponse);
  }

  /** (action_time, id) 가 key 이하 — 정렬이 desc 라 「key 포함 이후」 행. */
  private static Condition keyAtOrBefore(AuditLogExportKey key) {
    return row(AL_ACTION_TIME, AL_ID).le(row(key.actionTime(), key.id()));
  }
}
