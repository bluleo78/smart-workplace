package com.workplace.devlink.service;

import static com.workplace.jooq.Tables.ISSUE_DEV_LINK;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_DEV_SYNC;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.agentruntime.repository.AgentRepoCredentialRepository;
import com.workplace.devlink.FakeGitLab;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.service.IssueService;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2340 조회기 통합 테스트 — 조회 대상 프로젝트 둘 중 하나의 가짜 GitLab 이 500 을 줘도(서비스가 FAILED 로 바꿔 돌려준다) 다른 프로젝트는
 * 처리되고, 실패한 프로젝트에는 last_error 가 남는지 본다. 서비스가 예외를 던지는 경우(조회기의 catch 분기)는 {@link
 * DevLinkSyncSchedulerCatchTest} 가 본다. {@code @Scheduled}·{@code @SchedulerLock} 어노테이션 존재는
 * ScheduledLockArchTest 가 본다.
 *
 * <p>{@code @Transactional} 이라 조회기·서비스가 테스트 트랜잭션에 합류하고 끝나면 롤백된다 — 이 제약 아래에서 동작을 확인하는 것으로 충분하다.
 */
@Transactional
class DevLinkSyncSchedulerTest extends IntegrationTestBase {

  private static final String TOKEN = "glpat-" + "T".repeat(30);
  private static final String API = "/api/v4/projects/team%2Frepo";

  @Autowired DSLContext dsl;
  @Autowired ProjectService projectService;
  @Autowired IssueService issueService;
  @Autowired AgentRepoCredentialRepository credentialRepository;
  @Autowired EncryptionService encryptionService;
  @Autowired DevLinkSyncScheduler scheduler;

  private FakeGitLab healthy;
  private FakeGitLab broken;
  private long healthyProject;
  private long brokenProject;
  private String healthyKey;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    healthy = new FakeGitLab();
    broken = new FakeGitLab();
    long owner = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, owner, "USER");
    long agent = createAgentUserWithMembership("sch-ai");
    credentialRepository.insert(
        agent, "GITLAB", "127.0.0.1", encryptionService.encrypt(TOKEN), owner);

    healthyKey = uniqueProjectKey("SH");
    healthyProject = project(owner, agent, healthyKey, healthy);
    brokenProject = project(owner, agent, uniqueProjectKey("SB"), broken);
    issueService.create(
        owner, healthyKey, new CreateIssueRequest("첫째", null, null, null, null, null, null, null));

    healthy
        .json(API + "/merge_requests", "[]")
        .json(API + "/repository/branches", "[{\"name\":\"feat/" + healthyKey + "-1-x\"}]")
        .json(API + "/repository/commits", "[]");
    broken.status(API + "/merge_requests", 500, "{\"message\":\"500 boom\"}");
  }

  @AfterEach
  void stop() {
    healthy.close();
    broken.close();
  }

  /** 한 프로젝트의 GitLab 이 HTTP 500 이어도(FAILED 로 처리됨) 다른 프로젝트는 반영되고, 실패한 프로젝트의 last_error 가 남는다. */
  @Test
  void project_with_http_failure_does_not_stop_the_others() {
    // 다른 테스트가 커밋해 둔 조회 대상 프로젝트가 있을 수 있어 개수는 하한만 본다 — 시드한 두 프로젝트의 결과는 아래 행으로 단언한다.
    assertThat(scheduler.syncTenant()).isGreaterThanOrEqualTo(2);

    assertThat(dsl.fetchCount(ISSUE_DEV_LINK, ISSUE_DEV_LINK.PROJECT_ID.eq(healthyProject)))
        .isEqualTo(1);
    var ok = syncRow(healthyProject);
    assertThat(ok.getLastSyncedAt()).isNotNull();
    assertThat(ok.getLastError()).isNull();
    var failed = syncRow(brokenProject);
    assertThat(failed.getLastSyncedAt()).isNull();
    assertThat(failed.getLastError()).contains("500").doesNotContain(TOKEN);
  }

  /** 활성 테넌트 전체를 도는 진입점도 두 프로젝트를 처리한다(다른 활성 테넌트가 있으면 그만큼 더 셀 수 있다). */
  @Test
  void pollOnce_walks_active_tenants() {
    assertThat(scheduler.pollOnce()).isGreaterThanOrEqualTo(2);

    assertThat(syncRow(healthyProject).getLastSyncedAt()).isNotNull();
    assertThat(syncRow(brokenProject).getLastError()).contains("500");
  }

  /** 프로젝트를 만들고 가짜 서버의 team/repo 를 저장소로 정한다. 토큰을 가진 AI 를 멤버로 둔다. */
  private long project(long owner, long agent, String key, FakeGitLab server) {
    projectService.create(owner, new CreateProjectRequest(key, "조회기 " + key, "x"));
    projectService.addMember(owner, key, new AddMemberRequest(agent, "MEMBER"));
    long id = dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID);
    dsl.update(PROJECT)
        .set(PROJECT.REPOSITORY_URL, server.baseUrl() + "/team/repo.git")
        .where(PROJECT.ID.eq(id))
        .execute();
    return id;
  }

  private com.workplace.jooq.tables.records.ProjectDevSyncRecord syncRow(long projectId) {
    return dsl.selectFrom(PROJECT_DEV_SYNC)
        .where(PROJECT_DEV_SYNC.PROJECT_ID.eq(projectId))
        .fetchOne();
  }
}
