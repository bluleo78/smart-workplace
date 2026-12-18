package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.service.IssueService;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2343 이슈 이력 행위자 라벨 테스트 — 행위자(actor_id)가 없는 이력에 라벨(actor_label)이 있으면 그 라벨이 행위자 이름으로 보이고(예:
 * 「GitLab 연동」), 없으면 기존처럼 「시스템」이다. 종류는 둘 다 SYSTEM. {@code @Transactional} 이라 끝나면 롤백된다.
 */
@Transactional
class IssueHistoryActorLabelTest extends IntegrationTestBase {

  @Autowired IssueHistoryRepository historyRepository;
  @Autowired ProjectService projectService;
  @Autowired IssueService issueService;
  @Autowired DSLContext dsl;

  private long issueId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    long owner = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, owner, "USER");
    String key = uniqueProjectKey("HL");
    projectService.create(owner, new CreateProjectRequest(key, "이력", "x"));
    int number =
        issueService
            .create(
                owner, key, new CreateIssueRequest("이슈", null, null, null, null, null, null, null))
            .number();
    long projectId =
        dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID);
    issueId =
        dsl.select(ISSUE.ID)
            .from(ISSUE)
            .where(ISSUE.PROJECT_ID.eq(projectId))
            .and(ISSUE.NUMBER.eq(number))
            .fetchOne(ISSUE.ID);
  }

  /**
   * 일반 INSERT 경로는 STATUS_CHANGED 를 거절한다 — 상태 id 가 빠진 행을 막고 insertStatusChanged 로 남기게 한다(WP-2985).
   */
  @Test
  void genericInsert_rejectsStatusChanged() {
    org.assertj.core.api.Assertions.assertThatThrownBy(
            () -> historyRepository.insert(issueId, null, "STATUS_CHANGED", "A", "B"))
        .isInstanceOf(IllegalArgumentException.class);
    org.assertj.core.api.Assertions.assertThatThrownBy(
            () -> historyRepository.insert(issueId, null, "라벨", "STATUS_CHANGED", "A", "B", null))
        .isInstanceOf(IllegalArgumentException.class);
    org.assertj.core.api.Assertions.assertThatThrownBy(
            () ->
                historyRepository.insertBatch(
                    java.util.List.of(issueId), null, "STATUS_CHANGED", "A", "B"))
        .isInstanceOf(IllegalArgumentException.class);
    org.assertj.core.api.Assertions.assertThatThrownBy(
            () ->
                historyRepository.insertRows(
                    java.util.List.of(issueId), java.util.List.of("B"), null, "STATUS_CHANGED"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void actorLabel_shownAsActorName_whenNoActor() {
    historyRepository.insert(issueId, null, "GitLab 연동", "STATUS", "TODO", "DONE", null);

    var entry =
        historyRepository.findByIssue(issueId).stream()
            .filter(e -> "STATUS".equals(e.eventType()))
            .findFirst()
            .orElseThrow();
    assertThat(entry.actorName()).isEqualTo("GitLab 연동");
    assertThat(entry.actorKind()).isEqualTo("SYSTEM");
    assertThat(entry.actorId()).isNull();
  }

  @Test
  void noActorNoLabel_isSystem() {
    historyRepository.insert(issueId, null, "STATUS", "TODO", "DONE");

    var entry =
        historyRepository.findByIssue(issueId).stream()
            .filter(e -> "STATUS".equals(e.eventType()))
            .findFirst()
            .orElseThrow();
    assertThat(entry.actorName()).isEqualTo("시스템");
    assertThat(entry.actorKind()).isEqualTo("SYSTEM");
  }
}
