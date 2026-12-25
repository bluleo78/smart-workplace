package com.workplace.home.repository;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.ISSUE_WATCHER;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;

import com.workplace.global.dto.UserSummary;
import com.workplace.home.dto.ActivityEntryResponse;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Table;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** 내 담당/워치 이슈의 활동(issue_history + 이슈 생성) 교차 조회(읽기 전용). */
@Repository
@RequiredArgsConstructor
public class HomeActivityRepository {
  /**
   * 이슈 생성 행의 이벤트 종류(WP-3531) — 피드 조회가 만들어 내는 값이라 issue_history 에 저장되지 않고 IssueHistoryEventType enum
   * 에도 없다.
   */
  public static final String ISSUE_CREATED_EVENT = "CREATED";

  private final DSLContext dsl;

  /**
   * userId 가 배정자이거나 워처인 이슈들의 history 와 생성(WP-3531)을 최신순으로. actorKind 가 있으면 행위자 kind 필터. cursor 가
   * 있으면 (created_at, id) 키셋으로 그 이전 페이지.
   */
  public List<ActivityEntryResponse> findRecent(
      Long userId, String actorKind, CursorCodec.Decoded cursor, int limit) {
    var myIssues =
        DSL.selectDistinct(ISSUE_ASSIGNEE.ISSUE_ID)
            .from(ISSUE_ASSIGNEE)
            .where(ISSUE_ASSIGNEE.USER_ID.eq(userId))
            .union(
                DSL.select(ISSUE_WATCHER.ISSUE_ID)
                    .from(ISSUE_WATCHER)
                    .where(ISSUE_WATCHER.USER_ID.eq(userId)));

    // 이슈 생성은 issue_history 에 남지 않으므로 issue(보고자·생성 시각)를 이력과 합쳐 읽는다(WP-3531). 열 이름은 이력 표를 따른다.
    // 생성 행의 id 는 -issue.id 라 이력 id(양수)와 겹치지 않고, 같은 시각이면 id 내림차순에서 이력보다 뒤(더 오래된 일)로 간다.
    Table<?> activity =
        DSL.select(
                ISSUE_HISTORY.ID,
                ISSUE_HISTORY.ISSUE_ID,
                ISSUE_HISTORY.ACTOR_ID,
                ISSUE_HISTORY.ACTOR_LABEL,
                ISSUE_HISTORY.EVENT_TYPE,
                ISSUE_HISTORY.CREATED_AT)
            .from(ISSUE_HISTORY)
            .unionAll(
                DSL.select(
                        ISSUE.ID.neg(),
                        ISSUE.ID,
                        ISSUE.REPORTER_ID,
                        DSL.castNull(ISSUE_HISTORY.ACTOR_LABEL.getDataType()),
                        DSL.inline(ISSUE_CREATED_EVENT, ISSUE_HISTORY.EVENT_TYPE.getDataType()),
                        ISSUE.CREATED_AT)
                    .from(ISSUE))
            .asTable("activity");
    Field<Long> id = activity.field(ISSUE_HISTORY.ID);
    Field<Long> issueId = activity.field(ISSUE_HISTORY.ISSUE_ID);
    Field<OffsetDateTime> createdAt = activity.field(ISSUE_HISTORY.CREATED_AT);
    Field<String> eventType = activity.field(ISSUE_HISTORY.EVENT_TYPE);

    // issue.reporter_id 는 「지금 보고자」라 보고자를 바꾸면 생성 행이 만들지 않은 사람 것이 된다(WP-3531).
    // 생성 행에만 첫 REPORTER_CHANGED 1건을 붙여 되짚는다. UNION 갈래 안에 조인을 넣으면 이슈 조건이 내려가지
    // 않아 느려지므로 바깥에서 LATERAL 로 붙인다.
    var change = ISSUE_HISTORY.as("reporter_change");
    Table<?> firstChange =
        DSL.select(change.ID, change.ACTOR_ID, change.FROM_VALUE, change.CREATED_AT)
            .from(change)
            .where(
                eventType
                    .eq(ISSUE_CREATED_EVENT)
                    .and(change.ISSUE_ID.eq(issueId))
                    .and(change.EVENT_TYPE.eq("REPORTER_CHANGED")))
            .orderBy(change.CREATED_AT, change.ID)
            .limit(1)
            .asTable("first_change");
    // 바꾼 시각이 이슈 생성 시각과 같으면 만들면서 바꾼 것(메일 「보낸 사람」)이라 바꾼 사람이 만든 사람이다.
    // 나중에 바꿨으면 만든 사람의 id 는 남아 있지 않아 비우고, 이름만 처음 보고자(from_value)를 라벨로 쓴다.
    // from_value 도 없으면 시스템이 만든 것이다.
    Field<Long> actorId =
        DSL.when(firstChange.field(change.ID).isNull(), activity.field(ISSUE_HISTORY.ACTOR_ID))
            .when(
                firstChange.field(change.CREATED_AT).eq(ISSUE.CREATED_AT),
                firstChange.field(change.ACTOR_ID));
    Field<String> actorLabel =
        DSL.coalesce(
            activity.field(ISSUE_HISTORY.ACTOR_LABEL),
            DSL.when(
                firstChange.field(change.CREATED_AT).ne(ISSUE.CREATED_AT),
                firstChange.field(change.FROM_VALUE)));

    // 이슈가 소프트삭제되면(#622, #618 알림·#621 채팅과 동일 패턴) history 행은 남지만 죽은 참조이므로 제외한다.
    // 프로젝트 삭제는 프로젝트 행에만 deleted_at 을 찍고 이슈·담당·구독은 남기므로, 그 프로젝트의 이슈도 함께 뺀다(WP-1158, 알림 WP-563 과 같다).
    Condition where =
        issueId.in(myIssues).and(ISSUE.DELETED_AT.isNull()).and(PROJECT.DELETED_AT.isNull());
    if (actorKind != null && !actorKind.isBlank()) {
      // 시스템 주체는 사용자 행이 없으므로 행위자 없음으로 거른다(WP-2185). 사람·AI 거르기는 바깥 조인의 null 행을 자연히 뺀다.
      where =
          where.and(
              UserSummary.SYSTEM_KIND.equals(actorKind)
                  ? actorId.isNull()
                  : USER.KIND.eq(actorKind));
    }
    // 커서 id 는 세션(UUID)과 공용 String 이라 비숫자일 수 있다. 파싱 실패 시 커서를 무시(첫 페이지)하여 500 방어.
    Long cursorId = cursor == null ? null : cursor.longId();
    if (cursorId != null) {
      where =
          where.and(
              DSL.row(createdAt, id)
                  .lessThan(
                      OffsetDateTime.ofInstant(cursor.createdAt(), ZoneOffset.UTC), cursorId));
    }

    return dsl.select(
            id,
            issueId,
            PROJECT.KEY,
            ISSUE.NUMBER,
            ISSUE.TITLE,
            actorId,
            USER.NAME,
            USER.KIND,
            actorLabel,
            eventType,
            createdAt)
        .from(activity)
        .join(ISSUE)
        .on(ISSUE.ID.eq(issueId))
        .join(PROJECT)
        .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
        .leftJoin(DSL.lateral(firstChange))
        .on(DSL.trueCondition())
        // 행위자가 없는(시스템이 한, WP-2185) 활동도 보이도록 바깥 조인한다.
        .leftJoin(USER)
        .on(USER.ID.eq(actorId))
        .where(where)
        .orderBy(createdAt.desc(), id.desc())
        .limit(limit)
        .fetch(
            r -> {
              // 행위자가 없으면 시스템(워크플로우 일정 등, WP-2185)이 한 일이다 — 이슈 이력 목록과 같이 이름·종류를 시스템으로 채운다.
              // 라벨(「GitLab 연동」, WP-2343, 또는 위에서 되짚은 처음 보고자 이름)이 있으면 이름은 그 라벨이다.
              Long actor = r.get(actorId);
              OffsetDateTime at = r.get(createdAt);
              return new ActivityEntryResponse(
                  r.get(id),
                  r.get(issueId),
                  r.get(PROJECT.KEY),
                  r.get(ISSUE.NUMBER),
                  r.get(ISSUE.TITLE),
                  actor,
                  UserSummary.actorName(actor, r.get(USER.NAME), r.get(actorLabel)),
                  UserSummary.actorKind(actor, r.get(USER.KIND)),
                  r.get(eventType),
                  at != null ? at.toInstant() : null);
            });
  }
}
