package com.workplace.issue.service;

import static com.workplace.jooq.Tables.ISSUE_RECURRENCE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.auth.repository.PersonalAssistantRepository;
import com.workplace.auth.service.AiAgentCredentialService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.repository.IssueRecurrenceRepository;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.time.LocalTime;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * 반복 upsert 의 created_by 분기(WP-2389) 통합 테스트 — 지운 반복(묘비)을 다시 저장해 되살릴 때만 맡긴 사람이 새로 만든 사람으로 바뀌고, 지운 적
 * 없는 반복을 다른 사람이 다시 저장하면 처음 만든 사람이 그대로 남는지.
 */
@Transactional
class IssueRecurrenceRevivedOwnerTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired IssueService issueService;
  @Autowired PersonalAssistantRepository personalAssistantRepository;
  @Autowired AiAgentCredentialService credentialService;
  @Autowired IssueRecurrenceRepository recurrenceRepository;

  private long userA;
  private long userB;
  private long agent;
  private long issueId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    userA = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, userA, "USER");
    userB = withMembership(TestFixtures.createHuman(dsl));
    agent = withMembership(TestFixtures.createAgentWithToken(dsl, credentialService, userA));
    personalAssistantRepository.setAgentId(userA, agent);
    var project =
        projectService.create(userA, new CreateProjectRequest(null, "개인", null, "PERSONAL"));
    projectMemberRepository.insert(project.id(), agent, "MEMBER");
    issueId =
        issueService
            .create(
                userA,
                project.key(),
                new CreateIssueRequest("정리", "정리해 줘", null, null, null, null, null, null))
            .id();
  }

  /** 테넌트 컨텍스트를 다음 테스트로 넘기지 않는다. */
  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  private void save(long by) {
    recurrenceRepository.upsert(
        issueId,
        "FREQ=DAILY",
        LocalTime.of(8, 0),
        agent,
        by,
        Instant.now().plusSeconds(3600),
        false,
        false);
  }

  private Long createdBy() {
    return dsl.select(ISSUE_RECURRENCE.CREATED_BY)
        .from(ISSUE_RECURRENCE)
        .where(ISSUE_RECURRENCE.ISSUE_ID.eq(issueId))
        .fetchOne(ISSUE_RECURRENCE.CREATED_BY);
  }

  /** 묘비를 다른 사람이 다시 저장하면 새로 만든 사람이 맡긴 사람이 된다. */
  @Test
  void revivingTombstoneUsesNewCreator() {
    save(userA);
    recurrenceRepository.tombstone(issueId);
    save(userB);
    assertThat(createdBy()).isEqualTo(userB);
    // 되살린 행은 지운 표지가 풀려 있어야 한다(created_by 만 바뀌고 되살림 자체는 그대로)
    assertThat(
            dsl.select(ISSUE_RECURRENCE.DELETED)
                .from(ISSUE_RECURRENCE)
                .where(ISSUE_RECURRENCE.ISSUE_ID.eq(issueId))
                .fetchOne(ISSUE_RECURRENCE.DELETED))
        .isFalse();
  }

  /** 지운 적 없는 반복을 다른 사람이 다시 저장해도 처음 만든 사람이 남는다. */
  @Test
  void resavingLiveRecurrenceKeepsCreator() {
    save(userA);
    save(userB);
    assertThat(createdBy()).isEqualTo(userA);
  }
}
