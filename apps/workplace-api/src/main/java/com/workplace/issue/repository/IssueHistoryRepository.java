package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static com.workplace.jooq.Tables.USER;

import com.workplace.global.dto.UserSummary;
import com.workplace.issue.dto.IssueHistoryEntryResponse;
import java.time.OffsetDateTime;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** issue_history 리포지토리. 응답 시 USER 테이블과 JOIN 하여 actor 이름을 포함한다. */
@Repository
@RequiredArgsConstructor
public class IssueHistoryRepository {

  private final DSLContext dsl;

  /** SELECT 결과를 {@link IssueHistoryEntryResponse} 로 매핑. user.name/kind/username JOIN 포함. */
  private IssueHistoryEntryResponse mapToResponse(Record r) {
    OffsetDateTime created = r.get(ISSUE_HISTORY.CREATED_AT);
    // 행위자가 없으면 시스템(워크플로우 일정 등, WP-2185)이 한 일이다 — 이름·종류를 시스템으로 채운다.
    Long actorId = r.get(ISSUE_HISTORY.ACTOR_ID);
    // 행위자 없는 이력에 라벨(예: 「GitLab 연동」, WP-2343)이 있으면 「시스템」 대신 그 라벨을 이름으로 쓴다. 종류는 그대로 SYSTEM.
    String actorName =
        UserSummary.actorName(actorId, r.get(USER.NAME), r.get(ISSUE_HISTORY.ACTOR_LABEL));
    return new IssueHistoryEntryResponse(
        r.get(ISSUE_HISTORY.ID),
        actorId,
        actorName,
        UserSummary.actorKind(actorId, r.get(USER.KIND)),
        r.get(ISSUE_HISTORY.EVENT_TYPE),
        r.get(ISSUE_HISTORY.FROM_VALUE),
        r.get(ISSUE_HISTORY.TO_VALUE),
        created != null ? created.toInstant() : null,
        r.get(USER.USERNAME));
  }

  /** 이슈 단위 히스토리 목록 조회 (created_at asc). */
  public List<IssueHistoryEntryResponse> findByIssue(Long issueId) {
    return dsl.select(
            ISSUE_HISTORY.ID,
            ISSUE_HISTORY.ACTOR_ID,
            ISSUE_HISTORY.ACTOR_LABEL,
            USER.NAME,
            USER.KIND,
            USER.USERNAME,
            ISSUE_HISTORY.EVENT_TYPE,
            ISSUE_HISTORY.FROM_VALUE,
            ISSUE_HISTORY.TO_VALUE,
            ISSUE_HISTORY.CREATED_AT)
        .from(ISSUE_HISTORY)
        // 행위자가 없는(시스템이 한, WP-2185) 이력도 보이도록 바깥 조인한다.
        .leftJoin(USER)
        .on(USER.ID.eq(ISSUE_HISTORY.ACTOR_ID))
        .where(ISSUE_HISTORY.ISSUE_ID.eq(issueId))
        .orderBy(ISSUE_HISTORY.CREATED_AT.asc())
        .fetch(this::mapToResponse);
  }

  /**
   * 이력 한 건 INSERT — createdAt 이 있으면 그 시각(가져오기가 원본 이력을 보존할 때, WP-883), null 이면 DB 기본값(지금). 행위자 라벨이
   * 없는 형태 — 아래 라벨 오버로드로 위임한다.
   */
  public void insert(
      Long issueId,
      Long actorId,
      String eventType,
      String fromValue,
      String toValue,
      OffsetDateTime createdAt) {
    insert(issueId, actorId, null, eventType, fromValue, toValue, createdAt);
  }

  /**
   * 이력 한 건 INSERT(행위자 라벨 포함) — 실제 INSERT 는 insertRow 가 한다. actorLabel 은 행위자(actorId)가 없는 이력의 표시
   * 이름(예: 「GitLab 연동」, WP-2343), null 이면 읽을 때 「시스템」으로 보인다.
   */
  public void insert(
      Long issueId,
      Long actorId,
      String actorLabel,
      String eventType,
      String fromValue,
      String toValue,
      OffsetDateTime createdAt) {
    rejectStatusChanged(eventType);
    insertRow(issueId, actorId, actorLabel, eventType, fromValue, toValue, null, createdAt);
  }

  /**
   * 일반 INSERT 경로가 STATUS_CHANGED 를 남기지 못하게 막는다 — 이후 상태 id(to_status_id)가 빠진 행은 닫힘 판정(WP-2985)이 이름
   * 폴백으로만 돼 상태 이름을 바꾸면 틀어진다. 상태 변경은 {@link #insertStatusChanged} 로만 남긴다.
   */
  private static void rejectStatusChanged(String eventType) {
    if ("STATUS_CHANGED".equals(eventType)) {
      throw new IllegalArgumentException("STATUS_CHANGED 이력은 insertStatusChanged 로 남긴다(상태 id 필요)");
    }
  }

  /**
   * 상태 변경(STATUS_CHANGED) 이력 한 건 INSERT — event_type 은 'STATUS_CHANGED' 로 고정한다. toStatusId 는 이후 상태
   * id(WP-2985) 로, 상태 이름이 바뀌어도 닫힘 이력을 알아보게 한다(알 수 없으면 null — 옛 행처럼 이름으로 판정). actorLabel 은 행위자 없는
   * 이력의 표시 이름, createdAt 이 null 이면 DB 기본값(지금)이다. 인자 개수가 같은 insert 오버로드와 뜻이 다른 자리를 헷갈리지 않도록 이름을 따로
   * 둔다.
   */
  public void insertStatusChanged(
      Long issueId,
      Long actorId,
      String actorLabel,
      String fromValue,
      String toValue,
      Long toStatusId,
      OffsetDateTime createdAt) {
    insertRow(
        issueId, actorId, actorLabel, "STATUS_CHANGED", fromValue, toValue, toStatusId, createdAt);
  }

  /** insert·insertStatusChanged 가 나눠 쓰는 실제 INSERT — toStatusId 는 STATUS_CHANGED 일 때만 채운다. */
  private void insertRow(
      Long issueId,
      Long actorId,
      String actorLabel,
      String eventType,
      String fromValue,
      String toValue,
      Long toStatusId,
      OffsetDateTime createdAt) {
    var insert =
        dsl.insertInto(ISSUE_HISTORY)
            .set(ISSUE_HISTORY.ISSUE_ID, issueId)
            .set(ISSUE_HISTORY.ACTOR_ID, actorId)
            .set(ISSUE_HISTORY.ACTOR_LABEL, actorLabel)
            .set(ISSUE_HISTORY.EVENT_TYPE, eventType)
            .set(ISSUE_HISTORY.FROM_VALUE, fromValue)
            .set(ISSUE_HISTORY.TO_VALUE, toValue)
            .set(ISSUE_HISTORY.TO_STATUS_ID, toStatusId)
            .set(ISSUE_HISTORY.TO_STATUS_CATEGORY, categoryOfStatus(toStatusId));
    if (createdAt != null) {
      insert = insert.set(ISSUE_HISTORY.CREATED_AT, createdAt);
    }
    insert.execute();
  }

  /**
   * 이후 상태 id 의 범주를 같은 INSERT 안에서 읽는 스칼라 서브쿼리(WP-3017) — 상태가 나중에 지워져도 이력에 그때의 범주가 남아 닫힘 여부를 알아보게 한다.
   * toStatusId 가 null 이면 null(옛 행처럼 폴백), 없는 id 면 서브쿼리가 NULL 을 돌려 범주도 NULL 이다.
   */
  private static Field<String> categoryOfStatus(Long toStatusId) {
    if (toStatusId == null) {
      return DSL.inline((String) null, ISSUE_HISTORY.TO_STATUS_CATEGORY);
    }
    return DSL.field(
        DSL.select(PROJECT_STATUS.CATEGORY)
            .from(PROJECT_STATUS)
            .where(PROJECT_STATUS.ID.eq(toStatusId)));
  }

  /** 기준 시각보다 뒤에 남은 STATUS_CHANGED 이력이 있는가 — 자동 완료 뒤 사람이 상태를 만졌는지 가린다(WP-2394). */
  public boolean existsStatusChangedAfter(Long issueId, OffsetDateTime after) {
    return dsl.fetchExists(
        ISSUE_HISTORY,
        ISSUE_HISTORY
            .ISSUE_ID
            .eq(issueId)
            .and(ISSUE_HISTORY.EVENT_TYPE.eq("STATUS_CHANGED"))
            .and(ISSUE_HISTORY.CREATED_AT.gt(after)));
  }

  /** 히스토리 한 건 INSERT(시각은 DB 기본값) — 일반 변경 기록용 편의 오버로드. */
  public void insert(
      Long issueId, Long actorId, String eventType, String fromValue, String toValue) {
    insert(issueId, actorId, null, eventType, fromValue, toValue, null);
  }

  /**
   * 같은 이벤트를 여러 이슈에 한 문장으로 남긴다 — 상태 삭제로 옮긴 이슈 전부의 STATUS_MIGRATED(WP-809). id 목록을 배열 하나로 묶어 {@code
   * INSERT … SELECT … FROM issue WHERE id = ANY(?)} 로 넣는다 — 행마다 값을 바인딩하면 이슈가 많을 때 PostgreSQL 바인드
   * 상한(65535)을 넘는다. 빈 입력은 아무것도 하지 않는다.
   */
  public void insertBatch(
      List<Long> issueIds, Long actorId, String eventType, String fromValue, String toValue) {
    rejectStatusChanged(eventType);
    if (issueIds == null || issueIds.isEmpty()) return;
    dsl.insertInto(
            ISSUE_HISTORY,
            ISSUE_HISTORY.ISSUE_ID,
            ISSUE_HISTORY.ACTOR_ID,
            ISSUE_HISTORY.EVENT_TYPE,
            ISSUE_HISTORY.FROM_VALUE,
            ISSUE_HISTORY.TO_VALUE)
        .select(
            dsl.select(
                    ISSUE.ID,
                    DSL.val(actorId, ISSUE_HISTORY.ACTOR_ID),
                    DSL.val(eventType, ISSUE_HISTORY.EVENT_TYPE),
                    DSL.val(fromValue, ISSUE_HISTORY.FROM_VALUE),
                    DSL.val(toValue, ISSUE_HISTORY.TO_VALUE))
                .from(ISSUE)
                .where(ISSUE.ID.eq(DSL.any(issueIds.toArray(Long[]::new)))))
        .execute();
  }

  /**
   * 이슈마다 값이 다른 같은 이벤트 여러 줄을 한 문장으로 남긴다 — 여러 사람이 담당에서 한꺼번에 빠질 때의 담당자 변경 이력(WP-1129). 이슈 id·값을 배열 둘로
   * 묶어 {@code unnest} 로 펼친다(행마다 바인딩하면 PostgreSQL 바인드 상한을 넘을 수 있다). 두 목록은 같은 길이이고, 그 순서로 들어간다.
   */
  public void insertRows(
      List<Long> issueIds, List<String> toValues, Long actorId, String eventType) {
    rejectStatusChanged(eventType);
    // 두 배열 길이가 다르면 unnest 가 짧은 쪽을 NULL 로 채워 값 없는 이력이 남는다 — 부른 쪽 실수로 막는다.
    if (issueIds.size() != toValues.size())
      throw new IllegalArgumentException("issueIds 와 toValues 의 길이가 다르다");
    if (issueIds.isEmpty()) return;
    var rows =
        DSL.table(
            "unnest({0}::bigint[], {1}::text[]) with ordinality as hr(issue_id, to_value, ord)",
            DSL.val(issueIds.toArray(Long[]::new)), DSL.val(toValues.toArray(String[]::new)));
    dsl.insertInto(
            ISSUE_HISTORY,
            ISSUE_HISTORY.ISSUE_ID,
            ISSUE_HISTORY.ACTOR_ID,
            ISSUE_HISTORY.EVENT_TYPE,
            ISSUE_HISTORY.FROM_VALUE,
            ISSUE_HISTORY.TO_VALUE)
        .select(
            dsl.select(
                    DSL.field("hr.issue_id", Long.class),
                    DSL.val(actorId, ISSUE_HISTORY.ACTOR_ID),
                    DSL.val(eventType, ISSUE_HISTORY.EVENT_TYPE),
                    DSL.inline((String) null, ISSUE_HISTORY.FROM_VALUE),
                    DSL.field("hr.to_value", String.class))
                .from(rows)
                .orderBy(DSL.field("hr.ord")))
        .execute();
  }
}
