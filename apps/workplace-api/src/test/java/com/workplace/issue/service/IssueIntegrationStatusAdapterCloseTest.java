package com.workplace.issue.service;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.share.IssueIntegrationStatusPort;
import com.workplace.global.share.IssueIntegrationStatusPort.CloseAs;
import com.workplace.global.share.IssueIntegrationStatusPort.CloseResult;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.repository.ProjectStatusRepository;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** WP-2394 연동 상태 포트의 닫기·되돌리기 통합 테스트 — 열린 이슈만 라벨 이력과 함께 완료로 닫고, 닫은 상태 그대로일 때만 이전 상태로 되돌리는지 본다. */
@Transactional
class IssueIntegrationStatusAdapterCloseTest extends IntegrationTestBase {

  private static final Instant CLOSE_AT = Instant.parse("2026-12-04T03:00:00Z");
  private static final String LABEL = "메일 자동 완료";

  @Autowired DSLContext dsl;
  @Autowired ProjectService projectService;
  @Autowired IssueService issueService;
  @Autowired IssueIntegrationStatusPort port;
  @Autowired IssueRepository issueRepository;
  @Autowired ProjectStatusRepository statusRepository;

  private long owner;
  private long projectId;
  private long issueId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = TestFixtures.createHuman(dsl);
    TestFixtures.grantRole(dsl, owner, "USER");
    String key = uniqueProjectKey("CL");
    projectService.create(owner, new CreateProjectRequest(key, "자동 완료", "x"));
    projectId =
        dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID);
    int number =
        issueService
            .create(
                owner, key, new CreateIssueRequest("첫째", null, null, null, null, null, null, null))
            .number();
    issueId =
        dsl.select(ISSUE.ID)
            .from(ISSUE)
            .where(ISSUE.PROJECT_ID.eq(projectId))
            .and(ISSUE.NUMBER.eq(number))
            .fetchOne(ISSUE.ID);
  }

  /** 할 일 이슈 → 완료 범주로 닫히고 closed_at·라벨 이력이 남으며 이전·완료 상태 id 를 돌려준다. */
  @Test
  void closeIfOpen_closes_todo_issue_with_label_history() {
    var todo = statusRepository.findDefault(projectId, IssueStatuses.TODO).orElseThrow();
    var done = statusRepository.findDefault(projectId, IssueStatuses.DONE).orElseThrow();
    var before = issueRepository.findById(issueId).orElseThrow();

    var closed = port.closeIfOpen(projectId, issueId, LABEL, CLOSE_AT);

    assertThat(closed).isPresent();
    assertThat(closed.get().prevStatusId()).isEqualTo(todo.id());
    assertThat(closed.get().doneStatusId()).isEqualTo(done.id());
    var after = issueRepository.findById(issueId).orElseThrow();
    assertThat(after.status()).isEqualTo(IssueStatuses.DONE);
    assertThat(after.statusId()).isEqualTo(done.id());
    assertThat(after.closedAt()).isEqualTo(CLOSE_AT);
    assertThat(after.version()).isEqualTo(before.version() + 1);
    var h = statusChanges();
    assertThat(h).hasSize(1);
    assertThat(h.get(0).getActorId()).isNull();
    assertThat(h.get(0).getActorLabel()).isEqualTo(LABEL);
    assertThat(h.get(0).getFromValue()).isEqualTo(todo.name());
    assertThat(h.get(0).getToValue()).isEqualTo(done.name());
    assertThat(h.get(0).getToStatusId()).isEqualTo(done.id());
  }

  /** 이미 완료·취소인 이슈는 건드리지 않고 이력도 없다. */
  @Test
  void closeIfOpen_noop_when_already_done_or_canceled() {
    for (String category : java.util.List.of(IssueStatuses.DONE, IssueStatuses.CANCELED)) {
      setStatus(category);
      assertThat(port.closeIfOpen(projectId, issueId, LABEL, CLOSE_AT)).as(category).isEmpty();
      assertThat(statusOf()).as(category).isEqualTo(category);
    }
    assertThat(statusChanges()).isEmpty();
  }

  /** 닫은 상태 그대로면 이전 상태로 돌아가고 closed_at 이 비며 사람 행위자(라벨 없음) 이력이 남는다. */
  @Test
  void reopenIfUnchanged_restores_prev_status() {
    var closed = port.closeIfOpen(projectId, issueId, LABEL, CLOSE_AT).orElseThrow();

    boolean ok =
        port.reopenIfUnchanged(
            projectId,
            issueId,
            closed.prevStatusId(),
            closed.doneStatusId(),
            CLOSE_AT,
            owner,
            CLOSE_AT.plusSeconds(60));

    assertThat(ok).isTrue();
    var after = issueRepository.findById(issueId).orElseThrow();
    assertThat(after.statusId()).isEqualTo(closed.prevStatusId());
    assertThat(after.status()).isEqualTo(IssueStatuses.TODO);
    assertThat(after.closedAt()).isNull();
    var h = statusChanges();
    assertThat(h).hasSize(2);
    assertThat(h.get(1).getActorId()).isEqualTo(owner);
    assertThat(h.get(1).getActorLabel()).isNull();
    assertThat(h.get(1).getToStatusId()).isEqualTo(closed.prevStatusId());
  }

  /** 닫은 뒤 사람이 상태를 바꾼 이력이 있으면(지금 상태가 같아 보여도) 되돌리지 않는다. */
  @Test
  void reopenIfUnchanged_false_when_status_changed_after_close() {
    var closed = port.closeIfOpen(projectId, issueId, LABEL, CLOSE_AT).orElseThrow();
    dsl.insertInto(ISSUE_HISTORY)
        .set(ISSUE_HISTORY.ISSUE_ID, issueId)
        .set(ISSUE_HISTORY.ACTOR_ID, owner)
        .set(ISSUE_HISTORY.EVENT_TYPE, "STATUS_CHANGED")
        .set(ISSUE_HISTORY.FROM_VALUE, "a")
        .set(ISSUE_HISTORY.TO_VALUE, "b")
        .set(
            ISSUE_HISTORY.CREATED_AT,
            OffsetDateTime.ofInstant(CLOSE_AT.plusSeconds(30), ZoneOffset.UTC))
        .execute();

    boolean ok =
        port.reopenIfUnchanged(
            projectId,
            issueId,
            closed.prevStatusId(),
            closed.doneStatusId(),
            CLOSE_AT,
            owner,
            CLOSE_AT.plusSeconds(60));

    assertThat(ok).isFalse();
    assertThat(statusOf()).isEqualTo(IssueStatuses.DONE);
  }

  /** 지금 닫은 상태가 아니면(사람이 이미 다른 상태로 옮김) 되돌리지 않는다. */
  @Test
  void reopenIfUnchanged_false_when_not_done_anymore() {
    var closed = port.closeIfOpen(projectId, issueId, LABEL, CLOSE_AT).orElseThrow();
    setStatus(IssueStatuses.IN_PROGRESS);

    boolean ok =
        port.reopenIfUnchanged(
            projectId,
            issueId,
            closed.prevStatusId(),
            closed.doneStatusId(),
            CLOSE_AT,
            owner,
            CLOSE_AT.plusSeconds(60));

    assertThat(ok).isFalse();
    assertThat(statusOf()).isEqualTo(IssueStatuses.IN_PROGRESS);
  }

  /** 사람이 확정해 닫으면 완료 범주·closed_at 이 서고 이력 행위자는 사용자(라벨 없음)다. */
  @Test
  void closeIfOpenByUser_openIssue_closesWithHumanActor() {
    var ok = port.closeIfOpenByUser(projectId, issueId, CloseAs.DONE, owner, CLOSE_AT);

    assertThat(ok).isEqualTo(CloseResult.CLOSED);
    var after = issueRepository.findById(issueId).orElseThrow();
    assertThat(after.status()).isEqualTo(IssueStatuses.DONE);
    assertThat(after.closedAt()).isEqualTo(CLOSE_AT);
    var h = statusChanges();
    assertThat(h).hasSize(1);
    assertThat(h.get(0).getActorId()).isEqualTo(owner);
    assertThat(h.get(0).getActorLabel()).isNull();
  }

  /** 이미 완료면 CHANGED(경합), 이력도 없다. */
  @Test
  void closeIfOpenByUser_alreadyDone_returnsChanged() {
    setStatus(IssueStatuses.DONE);

    assertThat(port.closeIfOpenByUser(projectId, issueId, CloseAs.DONE, owner, CLOSE_AT))
        .isEqualTo(CloseResult.CHANGED);
    assertThat(statusChanges()).isEmpty();
  }

  /** 취소로 닫으면 프로젝트 기본 취소 상태·CANCELED 범주가 서고 closed_at·사람 행위자 이력이 남는다(WP-2395 리뷰 후속). */
  @Test
  void closeIfOpenByUser_canceled_closesAsCanceled() {
    var canceled = statusRepository.findDefault(projectId, IssueStatuses.CANCELED).orElseThrow();

    var ok = port.closeIfOpenByUser(projectId, issueId, CloseAs.CANCELED, owner, CLOSE_AT);

    assertThat(ok).isEqualTo(CloseResult.CLOSED);
    var after = issueRepository.findById(issueId).orElseThrow();
    assertThat(after.status()).isEqualTo(IssueStatuses.CANCELED);
    assertThat(after.statusId()).isEqualTo(canceled.id());
    assertThat(after.closedAt()).isEqualTo(CLOSE_AT);
    var h = statusChanges();
    assertThat(h).hasSize(1);
    assertThat(h.get(0).getActorId()).isEqualTo(owner);
    assertThat(h.get(0).getToValue()).isEqualTo(canceled.name());
  }

  /** 취소 범주 상태가 없으면 취소로 닫지 못해 NO_TARGET_STATUS — 완료로 대신 닫지 않는다. */
  @Test
  void closeIfOpenByUser_canceled_noCanceledStatus_returnsNoTargetStatus() {
    dsl.deleteFrom(com.workplace.jooq.Tables.PROJECT_STATUS)
        .where(com.workplace.jooq.Tables.PROJECT_STATUS.PROJECT_ID.eq(projectId))
        .and(com.workplace.jooq.Tables.PROJECT_STATUS.CATEGORY.eq(IssueStatuses.CANCELED))
        .execute();

    assertThat(port.closeIfOpenByUser(projectId, issueId, CloseAs.CANCELED, owner, CLOSE_AT))
        .isEqualTo(CloseResult.NO_TARGET_STATUS);
    assertThat(statusOf()).isEqualTo(IssueStatuses.TODO);
    assertThat(statusChanges()).isEmpty();
  }

  private void setStatus(String category) {
    var status = statusRepository.findDefault(projectId, category).orElseThrow();
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, category)
        .set(ISSUE.STATUS_ID, status.id())
        .where(ISSUE.ID.eq(issueId))
        .execute();
  }

  private String statusOf() {
    return dsl.select(ISSUE.STATUS).from(ISSUE).where(ISSUE.ID.eq(issueId)).fetchOne(ISSUE.STATUS);
  }

  private java.util.List<com.workplace.jooq.tables.records.IssueHistoryRecord> statusChanges() {
    return dsl.selectFrom(ISSUE_HISTORY)
        .where(ISSUE_HISTORY.ISSUE_ID.eq(issueId))
        .and(ISSUE_HISTORY.EVENT_TYPE.eq("STATUS_CHANGED"))
        .orderBy(ISSUE_HISTORY.ID)
        .fetch();
  }
}
