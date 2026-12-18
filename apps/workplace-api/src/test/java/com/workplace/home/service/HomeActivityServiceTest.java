package com.workplace.home.service;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.chat.service.ChatFixtures;
import com.workplace.global.dto.UserSummary;
import com.workplace.home.dto.ActivityEntryResponse;
import com.workplace.issue.repository.IssueHistoryRepository;
import com.workplace.support.IntegrationTestBase;
import java.time.OffsetDateTime;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 내 담당/워치 이슈의 history 교차 조회 + actorKind 필터 + 소유 범위 검증. */
@Transactional
class HomeActivityServiceTest extends IntegrationTestBase {

  @Autowired HomeActivityService activityService;
  @Autowired IssueHistoryRepository historyRepo;
  @Autowired ChatFixtures fx;
  @Autowired DSLContext dsl;

  private long insertAgent(String username) {
    return dsl.insertInto(USER)
        .set(USER.USERNAME, username)
        .set(USER.PASSWORD, "pw")
        .set(USER.NAME, username)
        .set(USER.EMAIL, username + "@example.com")
        .set(USER.KIND, "AGENT")
        .returning(USER.ID)
        .fetchOne()
        .getId();
  }

  @Test
  void activity_assignee_seesHistory_filteredByActorKind() {
    ChatFixtures.Setup s = fx.setup(); // 이슈는 assignee 배정됨
    long agentId = insertAgent("agent" + s.issueId());

    historyRepo.insert(s.issueId(), s.reporterId(), "STATUS", "TODO", "IN_PROGRESS"); // HUMAN
    historyRepo.insert(s.issueId(), agentId, "COMMENT", null, null); // AGENT

    List<ActivityEntryResponse> all =
        activityService.recent(s.assigneeId(), null, null, 20).items();
    assertThat(all).hasSize(2);
    assertThat(all.get(0).createdAt()).isAfterOrEqualTo(all.get(1).createdAt());

    List<ActivityEntryResponse> agentOnly =
        activityService.recent(s.assigneeId(), "AGENT", null, 20).items();
    assertThat(agentOnly).hasSize(1);
    assertThat(agentOnly.get(0).actorKind()).isEqualTo("AGENT");

    assertThat(activityService.recent(s.outsiderId(), null, null, 20).items()).isEmpty();
  }

  @Test
  void activity_watcher_seesHistory() {
    ChatFixtures.Setup s = fx.setup(); // 이슈는 watcher 도 워치 등록됨
    long agentId = insertAgent("agent" + s.issueId());

    historyRepo.insert(s.issueId(), s.reporterId(), "STATUS", "TODO", "IN_PROGRESS"); // HUMAN
    historyRepo.insert(s.issueId(), agentId, "COMMENT", null, null); // AGENT

    // 워처 관점에서도 동일 이슈 history 2건이 보인다.
    List<ActivityEntryResponse> watched =
        activityService.recent(s.watcherId(), null, null, 20).items();
    assertThat(watched).hasSize(2);
  }

  /**
   * WP-2185 — 행위자 없는 이력(워크플로우 일정 등 시스템이 한 일)도 활동 피드에 「시스템」 주체로 보인다. 예전에는 사용자 안쪽 조인으로 빠졌다. 사람·AI
   * 거르기에는 들지 않고, SYSTEM 거르기로는 그것만 나온다.
   */
  @Test
  void activity_includesSystemHistoryWithoutActor() {
    ChatFixtures.Setup s = fx.setup();
    historyRepo.insert(s.issueId(), s.reporterId(), "STATUS", "TODO", "IN_PROGRESS"); // HUMAN
    historyRepo.insert(s.issueId(), null, "CREATED", null, null); // 시스템

    List<ActivityEntryResponse> all =
        activityService.recent(s.assigneeId(), null, null, 20).items();
    assertThat(all).hasSize(2);
    ActivityEntryResponse system =
        all.stream().filter(a -> a.actorId() == null).findFirst().orElseThrow();
    assertThat(system.actorName()).isEqualTo(UserSummary.SYSTEM_NAME);
    assertThat(system.actorKind()).isEqualTo(UserSummary.SYSTEM_KIND);

    assertThat(activityService.recent(s.assigneeId(), "HUMAN", null, 20).items())
        .extracting(ActivityEntryResponse::actorKind)
        .containsExactly("HUMAN");
    assertThat(activityService.recent(s.assigneeId(), "SYSTEM", null, 20).items())
        .extracting(ActivityEntryResponse::actorId)
        .containsExactly((Long) null);
  }

  /**
   * 행위자 없는 이력에 라벨(actor_label, 「GitLab 연동」, WP-2343)이 있으면 홈 활동도 「시스템」 대신 그 라벨을 이름으로 보인다(종류는
   * SYSTEM).
   */
  @Test
  void activity_systemHistoryWithLabelShowsLabel() {
    ChatFixtures.Setup s = fx.setup();
    historyRepo.insertStatusChanged(
        s.issueId(), null, "GitLab 연동", "TODO", "IN_PROGRESS", null, null);
    historyRepo.insert(s.issueId(), null, "CREATED", null, null); // 라벨 없음 — 「시스템」 그대로

    List<ActivityEntryResponse> all =
        activityService.recent(s.assigneeId(), null, null, 20).items();

    assertThat(all)
        .extracting(ActivityEntryResponse::actorName)
        .containsExactlyInAnyOrder("GitLab 연동", UserSummary.SYSTEM_NAME);
    assertThat(all)
        .extracting(ActivityEntryResponse::actorKind)
        .containsOnly(UserSummary.SYSTEM_KIND);
  }

  /** #622 — 이슈가 소프트삭제되면 해당 이슈의 history 는 활동 피드에서 제외된다(#618 알림·#621 채팅과 동일 패턴). */
  @Test
  void activity_excludesHistoryForSoftDeletedIssue() {
    ChatFixtures.Setup s = fx.setup();
    historyRepo.insert(s.issueId(), s.reporterId(), "STATUS", "TODO", "IN_PROGRESS");

    assertThat(activityService.recent(s.assigneeId(), null, null, 20).items()).hasSize(1);

    dsl.update(ISSUE)
        .set(ISSUE.DELETED_AT, OffsetDateTime.now())
        .where(ISSUE.ID.eq(s.issueId()))
        .execute();

    assertThat(activityService.recent(s.assigneeId(), null, null, 20).items()).isEmpty();
  }

  /** WP-1158 — 프로젝트가 삭제되면 그 프로젝트 이슈의 history 도 활동 피드에서 빠진다(이슈는 열 수 없어 404, 알림 WP-563 과 같다). */
  @Test
  void activity_excludesHistoryForDeletedProject() {
    ChatFixtures.Setup s = fx.setup();
    historyRepo.insert(s.issueId(), s.reporterId(), "STATUS", "TODO", "IN_PROGRESS");

    assertThat(activityService.recent(s.assigneeId(), null, null, 20).items()).hasSize(1);

    // 프로젝트 삭제는 프로젝트 행에만 deleted_at 을 찍는다 — 이슈·담당·구독 행은 그대로 남는다.
    dsl.update(PROJECT)
        .set(PROJECT.DELETED_AT, OffsetDateTime.now())
        .where(PROJECT.ID.eq(s.projectId()))
        .execute();

    assertThat(activityService.recent(s.assigneeId(), null, null, 20).items()).isEmpty();
    assertThat(activityService.recent(s.watcherId(), null, null, 20).items()).isEmpty();
  }
}
