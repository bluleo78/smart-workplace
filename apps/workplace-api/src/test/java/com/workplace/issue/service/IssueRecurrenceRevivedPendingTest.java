package com.workplace.issue.service;

import static com.workplace.jooq.Tables.ISSUE_RECURRENCE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.auth.service.AiAgentCredentialService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.IssueRecurrenceRequest;
import com.workplace.issue.exception.IssueRecurrenceConflictException;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * 지운 반복(묘비)의 마지막 실행이 끝나기 전에는 다시 저장하지 못하는지(WP-2389) 통합 테스트 — 앞 사람이 돌린 회차·이어 처리 표시가 남아 새로 만든 사람이 그
 * 질문에 답하거나 새 일정이 「작업 중」으로 보이지 않아야 한다. 팀 프로젝트의 구성원 AI(개인 비서 아님)를 두 사람이 차례로 맡기는 시나리오.
 */
@Transactional
class IssueRecurrenceRevivedPendingTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired IssueService issueService;
  @Autowired AiAgentCredentialService credentialService;
  @Autowired IssueRecurrenceService recurrenceService;

  private long alice;
  private long bob;
  private long teamAi;
  private String key;
  private long issueId;
  private int number;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    alice = human();
    bob = human();
    teamAi = withMembership(TestFixtures.createAgentWithToken(dsl, credentialService, alice));
    key = TestFixtures.uniqueProjectKey("RV");
    long projectId = projectService.create(alice, new CreateProjectRequest(key, "팀", "x")).id();
    projectMemberRepository.insert(projectId, bob, "MEMBER");
    projectMemberRepository.insert(projectId, teamAi, "MEMBER");
    var issue =
        issueService.create(
            alice,
            key,
            new CreateIssueRequest("주간 보고", "정리해 줘", null, null, null, null, null, null));
    issueId = issue.id();
    number = issue.number();
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  private void save(long caller) {
    recurrenceService.save(
        caller, key, number, new IssueRecurrenceRequest("FREQ=DAILY", "08:00", teamAi));
  }

  /** 묘비가 있는 동안 다른 사람의 저장은 409 로 막히고 행은 그대로이며, 묘비가 정리된 뒤에는 저장돼 새로 만든 사람이 맡긴 사람이 된다. */
  @Test
  void savingWhileTombstoneExistsIsRejectedThenAllowedAfterCleanup() {
    save(alice);
    // 앞 회차가 도는 중이고 이어 처리도 표시된 상태 — 지우면 묘비로 남는다.
    dsl.update(ISSUE_RECURRENCE)
        .set(ISSUE_RECURRENCE.PENDING_RUN_ID, "run-a")
        .set(ISSUE_RECURRENCE.FOLLOW_UP_RUN_ID, "follow-a")
        .set(ISSUE_RECURRENCE.FOLLOW_UP_DISPATCHED_AT, OffsetDateTime.now())
        .where(ISSUE_RECURRENCE.ISSUE_ID.eq(issueId))
        .execute();
    recurrenceService.delete(alice, key, number);
    assertThat(row().get(ISSUE_RECURRENCE.DELETED)).isTrue();

    assertThatThrownBy(() -> save(bob))
        .isInstanceOf(IssueRecurrenceConflictException.class)
        .hasMessage(IssueRecurrenceService.TOMBSTONE_RUN_IN_FLIGHT);
    var r = row();
    assertThat(r.get(ISSUE_RECURRENCE.CREATED_BY)).isEqualTo(alice);
    assertThat(r.get(ISSUE_RECURRENCE.DELETED)).isTrue();
    assertThat(r.get(ISSUE_RECURRENCE.PENDING_RUN_ID)).isEqualTo("run-a");

    // 마지막 실행이 끝나 묘비가 정리된 상태(finishTombstone 의 결과 — 행 삭제)를 만든다.
    dsl.deleteFrom(ISSUE_RECURRENCE).where(ISSUE_RECURRENCE.ISSUE_ID.eq(issueId)).execute();
    save(bob);
    assertThat(row().get(ISSUE_RECURRENCE.CREATED_BY)).isEqualTo(bob);
    assertThat(row().get(ISSUE_RECURRENCE.DELETED)).isFalse();
  }

  private org.jooq.Record row() {
    return dsl.selectFrom(ISSUE_RECURRENCE).where(ISSUE_RECURRENCE.ISSUE_ID.eq(issueId)).fetchOne();
  }
}
