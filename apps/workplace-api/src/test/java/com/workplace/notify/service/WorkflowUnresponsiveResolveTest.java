package com.workplace.notify.service;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.notify.dto.NotificationType;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** WP-2351: 반응 없음 알림 해결 처리 — 그 이슈의 WORKFLOW_UNRESPONSIVE 만 읽음으로, 다른 종류·다른 이슈는 그대로. */
@Transactional
class WorkflowUnresponsiveResolveTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired NotificationService service;

  /** 누구나 보는 OPEN 프로젝트의 이슈 1건 시드. */
  private long seedIssue(long reporterId) {
    String s = UUID.randomUUID().toString().replace("-", "").substring(0, 5);
    long projectId =
        dsl.insertInto(PROJECT)
            .set(PROJECT.KEY, uniqueProjectKey("R"))
            .set(PROJECT.NAME, "P" + s)
            .set(PROJECT.OWNER_ID, reporterId)
            .set(PROJECT.TYPE, "OPEN")
            .returning(PROJECT.ID)
            .fetchOne()
            .getId();
    long typeId =
        dsl.insertInto(ISSUE_TYPE_DEF)
            .set(ISSUE_TYPE_DEF.PROJECT_ID, projectId)
            .set(ISSUE_TYPE_DEF.NAME, "TASK")
            .set(ISSUE_TYPE_DEF.COLOR_TOKEN, "BLUE")
            .set(ISSUE_TYPE_DEF.ICON, "Circle")
            .returning(ISSUE_TYPE_DEF.ID)
            .fetchOne()
            .getId();
    return dsl.insertInto(ISSUE)
        .set(ISSUE.PROJECT_ID, projectId)
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(projectId, "TODO"))
        .set(ISSUE.NUMBER, 1)
        .set(ISSUE.TITLE, "t")
        .set(ISSUE.REPORTER_ID, reporterId)
        .set(ISSUE.TYPE_ID, typeId)
        .returning(ISSUE.ID)
        .fetchOne()
        .getId();
  }

  /** 워크스페이스 활성 구성원으로 만든 사람 — 반응 없음 알림 수신자 조회가 활성 멤버십만 남긴다(트랜잭션 안 dsl 로 넣는다). */
  private long human() {
    long id = TestFixtures.createHuman(dsl);
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, id)
        .set(MEMBERSHIP.TENANT_ID, 1L)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .onConflictDoNothing()
        .execute();
    return id;
  }

  private void assign(long issueId, long userId, long by) {
    dsl.insertInto(ISSUE_ASSIGNEE)
        .set(ISSUE_ASSIGNEE.ISSUE_ID, issueId)
        .set(ISSUE_ASSIGNEE.USER_ID, userId)
        .set(ISSUE_ASSIGNEE.ASSIGNED_BY, by)
        .execute();
  }

  private int count(long issueId, String type, boolean unread) {
    return dsl.fetchCount(
        NOTIFICATION,
        NOTIFICATION
            .ISSUE_ID
            .eq(issueId)
            .and(NOTIFICATION.TYPE.eq(type))
            .and(unread ? NOTIFICATION.READ_AT.isNull() : NOTIFICATION.READ_AT.isNotNull()));
  }

  @Test
  void resolve_marksOnlyUnresponsiveOfIssue() {
    long author = TestFixtures.createHuman(dsl);
    long h1 = human();
    long h2 = human();
    long a = seedIssue(author);
    long b = seedIssue(author);
    assign(a, h1, author);
    assign(a, h2, author);
    assign(b, h1, author);
    service.createWorkflowUnresponsiveAndFanOut(a, null);
    service.createWorkflowUnresponsiveAndFanOut(b, null);
    service.createAndFanOut(NotificationType.ISSUE_CHAT_MENTION, List.of(h1), author, a, null);
    String un = NotificationType.WORKFLOW_UNRESPONSIVE.name();
    // 받는 사람은 이슈 담당 h1·h2 둘뿐(소유자 멤버는 없다) — 정확히 2건이어야 한다.
    int expected = 2;
    assertThat(count(a, un, true)).isEqualTo(expected);

    // 재개 트랜잭션처럼 정리 대상을 먼저 잡는다 — 그 이슈의 반응 없음 알림만 든다.
    List<Long> ids = service.unresolvedWorkflowUnresponsiveIds(a);
    assertThat(ids).hasSize(expected);
    assertThat(service.resolveWorkflowUnresponsive(ids)).isEqualTo(expected);

    assertThat(count(a, un, true)).isZero();
    assertThat(count(a, un, false)).isEqualTo(expected);
    assertThat(count(a, NotificationType.ISSUE_CHAT_MENTION.name(), true)).isEqualTo(1);
    assertThat(count(b, un, true)).isGreaterThanOrEqualTo(1);
  }

  /**
   * 정리 대상을 잡은 뒤에 만든 알림(재개 뒤 다시 멈춰 간 새 「조치 필요」, 또는 재개 전에 시작해 재개 뒤 커밋한 감시 회차의 알림)은 남긴다 — 만든 시각과 상관없이
   * 잡아 둔 알림만 정리한다(WP-2351 리뷰 후속).
   */
  @Test
  void resolve_createdAfterCapture_isKept() {
    long author = TestFixtures.createHuman(dsl);
    long h1 = human();
    long a = seedIssue(author);
    assign(a, h1, author);
    service.createWorkflowUnresponsiveAndFanOut(a, null);
    String un = NotificationType.WORKFLOW_UNRESPONSIVE.name();
    List<Long> captured = service.unresolvedWorkflowUnresponsiveIds(a);
    assertThat(captured).isNotEmpty();

    // 잡은 뒤 새로 멈춰 간 알림 — created_at 을 잡기 전 시각으로 당겨도(트랜잭션 시작 시각이 앞선 경우) 정리되지 않아야 한다.
    service.createWorkflowUnresponsiveAndFanOut(a, null);
    List<Long> late =
        dsl.select(NOTIFICATION.ID)
            .from(NOTIFICATION)
            .where(NOTIFICATION.ISSUE_ID.eq(a))
            .and(NOTIFICATION.TYPE.eq(un))
            .and(NOTIFICATION.ID.notIn(captured))
            .fetch(NOTIFICATION.ID);
    assertThat(late).isNotEmpty();
    dsl.update(NOTIFICATION)
        .set(NOTIFICATION.CREATED_AT, OffsetDateTime.parse("2000-01-01T00:00:00Z"))
        .where(NOTIFICATION.ID.in(late))
        .execute();

    assertThat(service.resolveWorkflowUnresponsive(captured)).isEqualTo(captured.size());
    assertThat(count(a, un, true)).isEqualTo(late.size());
    assertThat(
            dsl.fetchCount(
                NOTIFICATION, NOTIFICATION.ID.in(late).and(NOTIFICATION.READ_AT.isNull())))
        .isEqualTo(late.size());
  }

  /** 잡아 둘 알림이 없으면 빈 목록 — 정리도 아무것도 바꾸지 않는다. */
  @Test
  void resolve_emptyIds_returnsZero() {
    long author = TestFixtures.createHuman(dsl);
    long a = seedIssue(author);
    assertThat(service.unresolvedWorkflowUnresponsiveIds(a)).isEmpty();
    assertThat(service.resolveWorkflowUnresponsive(List.of())).isZero();
  }

  @Test
  void resolve_nothingUnread_returnsZero() {
    long author = TestFixtures.createHuman(dsl);
    long h1 = human();
    long a = seedIssue(author);
    assign(a, h1, author);
    service.createWorkflowUnresponsiveAndFanOut(a, null);
    List<Long> ids = service.unresolvedWorkflowUnresponsiveIds(a);
    assertThat(service.resolveWorkflowUnresponsive(ids)).isPositive();
    // 같은 알림을 다시 정리하면(그사이 읽힘) 바꾸지 않는다.
    assertThat(service.resolveWorkflowUnresponsive(ids)).isZero();
    assertThat(service.unresolvedWorkflowUnresponsiveIds(a)).isEmpty();
  }

  @Test
  void resolve_archivedUnread_isRead() {
    long author = TestFixtures.createHuman(dsl);
    long h1 = human();
    long a = seedIssue(author);
    assign(a, h1, author);
    service.createWorkflowUnresponsiveAndFanOut(a, null);
    OffsetDateTime at = OffsetDateTime.now().minusMinutes(1).withNano(0);
    dsl.update(NOTIFICATION)
        .set(NOTIFICATION.ARCHIVED_AT, at)
        .where(NOTIFICATION.ISSUE_ID.eq(a))
        .execute();

    List<Long> ids = service.unresolvedWorkflowUnresponsiveIds(a);
    assertThat(service.resolveWorkflowUnresponsive(ids)).isPositive();

    assertThat(count(a, NotificationType.WORKFLOW_UNRESPONSIVE.name(), true)).isZero();
    // 읽음으로 바꿔도 보관 시각은 원래 값 그대로여야 한다(보관함에서 사라지지 않음).
    assertThat(
            dsl.select(NOTIFICATION.ARCHIVED_AT)
                .from(NOTIFICATION)
                .where(NOTIFICATION.ISSUE_ID.eq(a))
                .fetch(NOTIFICATION.ARCHIVED_AT))
        .allSatisfy(v -> assertThat(v.toInstant()).isEqualTo(at.toInstant()));
  }
}
