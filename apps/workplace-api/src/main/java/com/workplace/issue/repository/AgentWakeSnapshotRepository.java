package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.CHAT_MESSAGE;
import static com.workplace.jooq.Tables.CHAT_THREAD;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_COMMENT;
import static com.workplace.jooq.Tables.ISSUE_LABEL;
import static com.workplace.jooq.Tables.LABEL;
import static com.workplace.jooq.Tables.PROJECT;
import static org.jooq.impl.DSL.exists;
import static org.jooq.impl.DSL.selectOne;

import com.workplace.global.util.MentionParser;
import com.workplace.issue.dto.IssueStatuses;
import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * 깨우기 판정 스냅샷(WP-2328)의 issue 쪽 읽기 — 대상 이슈와 내 진행 행, 남의 마지막 글, 나를 멘션한 마지막 글, 대기열 이슈를 몇 번의 쿼리로 읽는다.
 * 호출자는 테넌트 범위 트랜잭션(RLS) 안에서 부르므로 SQL 에 테넌트 조건이 없다.
 */
@Repository
@RequiredArgsConstructor
public class AgentWakeSnapshotRepository {

  private final DSLContext dsl;

  /** 프로젝트 id 와 키. */
  public record ProjectRef(long id, String key) {}

  /**
   * 대상 이슈 한 줄 — 이슈 상태와 내 진행 행(없으면 row 칸이 null).
   *
   * @param status 상태 범주(TODO·IN_PROGRESS)
   * @param statusId 프로젝트 상태 id — 같은 범주 안에서 상태만 바뀌어도 지문이 바뀌게 함께 싣는다
   */
  public record TargetIssue(
      long issueId,
      int number,
      String status,
      long statusId,
      String rowState,
      OffsetDateTime rowUpdatedAt,
      OffsetDateTime rowNextRunAt,
      String rowNote) {}

  /** 키로 삭제 안 된 프로젝트를 찾는다. */
  public Optional<ProjectRef> findProject(String projectKey) {
    return dsl.select(PROJECT.ID, PROJECT.KEY)
        .from(PROJECT)
        .where(PROJECT.KEY.eq(projectKey))
        .and(PROJECT.DELETED_AT.isNull())
        .fetchOptional(r -> new ProjectRef(r.value1(), r.value2()));
  }

  /**
   * 대상 이슈 — 이 프로젝트의 삭제 안 된 열린 이슈 중 내가 담당이거나 내 진행 행(ended_at null)이 있는 것. 진행 행은 (이슈, 일꾼)마다 하나뿐이라
   * (agent_work_active_uq) 왼쪽 조인이 이슈를 늘리지 않는다.
   */
  public List<TargetIssue> findTargetIssues(long projectId, long agentId) {
    return dsl.select(
            ISSUE.ID,
            ISSUE.NUMBER,
            ISSUE.STATUS,
            ISSUE.STATUS_ID,
            AGENT_WORK.STATE,
            AGENT_WORK.UPDATED_AT,
            AGENT_WORK.NEXT_RUN_AT,
            AGENT_WORK.NOTE)
        .from(ISSUE)
        .leftJoin(AGENT_WORK)
        .on(AGENT_WORK.ISSUE_ID.eq(ISSUE.ID))
        .and(AGENT_WORK.WORKER_ID.eq(agentId))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .where(ISSUE.PROJECT_ID.eq(projectId))
        .and(ISSUE.DELETED_AT.isNull())
        .and(ISSUE.STATUS.notIn(IssueStatuses.CLOSED))
        .and(
            AGENT_WORK
                .ID
                .isNotNull()
                .or(
                    exists(
                        selectOne()
                            .from(ISSUE_ASSIGNEE)
                            .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(ISSUE.ID))
                            .and(ISSUE_ASSIGNEE.USER_ID.eq(agentId)))))
        .fetch(
            r ->
                new TargetIssue(
                    r.value1(),
                    r.value2(),
                    r.value3(),
                    r.value4(),
                    r.value5(),
                    r.value6(),
                    r.value7(),
                    r.value8()));
  }

  /**
   * 이슈마다 내가 아닌 사람이 쓴 마지막 글(이슈 챗 글·댓글, 삭제 제외)의 시각 — 쓴 시각과 고친 시각 중 늦은 쪽(글을 고쳐도 지문이 바뀌게). 글이 없는 이슈는 맵에
   * 없다. 챗 글과 댓글을 각각 묶어 읽고 이슈마다 늦은 쪽을 고른다.
   */
  public Map<Long, OffsetDateTime> lastOtherPostAt(Collection<Long> issueIds, long agentId) {
    Map<Long, OffsetDateTime> out = new HashMap<>();
    if (issueIds.isEmpty()) {
      return out;
    }
    dsl.select(
            CHAT_THREAD.ISSUE_ID,
            DSL.max(DSL.greatest(CHAT_MESSAGE.CREATED_AT, CHAT_MESSAGE.EDITED_AT)))
        .from(CHAT_MESSAGE)
        .join(CHAT_THREAD)
        .on(CHAT_THREAD.ID.eq(CHAT_MESSAGE.THREAD_ID))
        .where(CHAT_THREAD.ISSUE_ID.in(issueIds))
        .and(CHAT_MESSAGE.AUTHOR_ID.ne(agentId))
        .and(CHAT_MESSAGE.DELETED_AT.isNull())
        .groupBy(CHAT_THREAD.ISSUE_ID)
        .fetch()
        .forEach(r -> out.merge(r.value1(), r.value2(), AgentWakeSnapshotRepository::later));
    dsl.select(
            ISSUE_COMMENT.ISSUE_ID,
            DSL.max(DSL.greatest(ISSUE_COMMENT.CREATED_AT, ISSUE_COMMENT.UPDATED_AT)))
        .from(ISSUE_COMMENT)
        .where(ISSUE_COMMENT.ISSUE_ID.in(issueIds))
        .and(ISSUE_COMMENT.AUTHOR_ID.ne(agentId))
        .and(ISSUE_COMMENT.DELETED_AT.isNull())
        .groupBy(ISSUE_COMMENT.ISSUE_ID)
        .fetch()
        .forEach(r -> out.merge(r.value1(), r.value2(), AgentWakeSnapshotRepository::later));
    return out;
  }

  /**
   * 이 프로젝트(닫힌 이슈 포함, 삭제된 이슈 제외)에서 남이 나를 멘션한 마지막 글의 시각 — 챗 글은 저장된 mentions 배열, 댓글은 본문의 {@code <@id>}
   * 토큰으로 본다({@code IssueRepository.issuePosts} 와 같은 판정). 시각은 쓴 시각과 고친 시각 중 늦은 쪽 — 고쳐서 멘션을 넣어도 지문이
   * 바뀌게. 없으면 null.
   *
   * <p>since 이후에 쓴 글만 본다(WP-2328 리뷰 후속) — 감시 창이 AI·회차마다 부르므로 프로젝트의 모든 글을 LIKE·jsonb 로 훑지 않게, 이슈마다
   * (issue_id, created_at)·(thread_id, created_at) 색인의 범위로 좁힌다. 고친 시각이 아니라 쓴 시각으로 자르는 것은 그래야 색인을 타기
   * 때문이다 — since 전에 쓴 글을 고쳐 멘션을 넣는 경우는 놓친다(주기 확인이 메운다).
   */
  public OffsetDateTime lastMentionAt(long projectId, long agentId, OffsetDateTime since) {
    OffsetDateTime chat =
        dsl.select(DSL.max(DSL.greatest(CHAT_MESSAGE.CREATED_AT, CHAT_MESSAGE.EDITED_AT)))
            .from(CHAT_MESSAGE)
            .join(CHAT_THREAD)
            .on(CHAT_THREAD.ID.eq(CHAT_MESSAGE.THREAD_ID))
            .join(ISSUE)
            .on(ISSUE.ID.eq(CHAT_THREAD.ISSUE_ID))
            .where(ISSUE.PROJECT_ID.eq(projectId))
            .and(ISSUE.DELETED_AT.isNull())
            .and(CHAT_MESSAGE.AUTHOR_ID.ne(agentId))
            .and(CHAT_MESSAGE.DELETED_AT.isNull())
            .and(CHAT_MESSAGE.CREATED_AT.ge(since))
            .and(
                DSL.condition(
                    "{0} @> {1}",
                    CHAT_MESSAGE.MENTIONS, DSL.val(JSONB.valueOf("[" + agentId + "]"))))
            .fetchOne(0, OffsetDateTime.class);
    OffsetDateTime comment =
        dsl.select(DSL.max(DSL.greatest(ISSUE_COMMENT.CREATED_AT, ISSUE_COMMENT.UPDATED_AT)))
            .from(ISSUE_COMMENT)
            .join(ISSUE)
            .on(ISSUE.ID.eq(ISSUE_COMMENT.ISSUE_ID))
            .where(ISSUE.PROJECT_ID.eq(projectId))
            .and(ISSUE.DELETED_AT.isNull())
            .and(ISSUE_COMMENT.AUTHOR_ID.ne(agentId))
            .and(ISSUE_COMMENT.DELETED_AT.isNull())
            .and(ISSUE_COMMENT.CREATED_AT.ge(since))
            .and(ISSUE_COMMENT.BODY.contains(MentionParser.token(agentId)))
            .fetchOne(0, OffsetDateTime.class);
    return later(chat, comment);
  }

  /**
   * 대기열 이슈 번호 — 이 프로젝트의 삭제 안 된 열린 이슈 중 이 프로젝트 라벨 이름이 queueLabel 과 앞뒤 공백·대소문자 무시로 같은 라벨이 붙은 것(중복
   * 없이). {@code IssueRepository.countAgentQueue} 와 같은 이름 비교다 — 담당 유무는 보지 않는다(누가 집어도 지문이 바뀌어야 한다).
   */
  public List<Integer> queueIssueNumbers(long projectId, String queueLabel) {
    String name = queueLabel.trim().toLowerCase(Locale.ROOT);
    return dsl.selectDistinct(ISSUE.NUMBER)
        .from(ISSUE)
        .join(ISSUE_LABEL)
        .on(ISSUE_LABEL.ISSUE_ID.eq(ISSUE.ID))
        .join(LABEL)
        .on(LABEL.ID.eq(ISSUE_LABEL.LABEL_ID))
        .where(ISSUE.PROJECT_ID.eq(projectId))
        .and(LABEL.PROJECT_ID.eq(projectId))
        .and(ISSUE.DELETED_AT.isNull())
        .and(ISSUE.STATUS.notIn(IssueStatuses.CLOSED))
        .and(DSL.lower(DSL.trim(LABEL.NAME)).eq(name))
        .fetch(ISSUE.NUMBER);
  }

  /** 두 시각 중 늦은 것(null 은 없는 값). */
  private static OffsetDateTime later(OffsetDateTime a, OffsetDateTime b) {
    if (a == null) return b;
    if (b == null) return a;
    return a.isAfter(b) ? a : b;
  }
}
