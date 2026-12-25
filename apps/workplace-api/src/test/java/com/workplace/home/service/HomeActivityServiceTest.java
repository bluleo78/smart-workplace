package com.workplace.home.service;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.ISSUE_WATCHER;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.chat.service.ChatFixtures;
import com.workplace.global.dto.UserSummary;
import com.workplace.home.dto.ActivityEntryResponse;
import com.workplace.issue.repository.IssueHistoryRepository;
import com.workplace.issue.service.IssueReporterService;
import com.workplace.support.IntegrationTestBase;
import java.time.OffsetDateTime;
import java.util.ArrayList;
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
  @Autowired IssueReporterService reporterService;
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
    assertThat(all).hasSize(3); // 이력 2건 + 이슈 생성 1건(WP-3531)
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

    // 워처 관점에서도 동일 이슈 history 2건과 생성 1건(WP-3531)이 보인다.
    List<ActivityEntryResponse> watched =
        activityService.recent(s.watcherId(), null, null, 20).items();
    assertThat(watched).hasSize(3);
  }

  /**
   * WP-2185 — 행위자 없는 이력(워크플로우 일정 등 시스템이 한 일)도 활동 피드에 「시스템」 주체로 보인다. 예전에는 사용자 안쪽 조인으로 빠졌다. 사람·AI
   * 거르기에는 들지 않고, SYSTEM 거르기로는 그것만 나온다.
   */
  @Test
  void activity_includesSystemHistoryWithoutActor() {
    ChatFixtures.Setup s = fx.setup();
    historyRepo.insert(s.issueId(), s.reporterId(), "STATUS", "TODO", "IN_PROGRESS"); // HUMAN
    historyRepo.insert(s.issueId(), null, "PRIORITY_CHANGED", null, null); // 시스템

    List<ActivityEntryResponse> all =
        activityService.recent(s.assigneeId(), null, null, 20).items();
    assertThat(all).hasSize(3); // 이력 2건 + 사람(보고자)의 이슈 생성 1건(WP-3531)
    ActivityEntryResponse system =
        all.stream().filter(a -> a.actorId() == null).findFirst().orElseThrow();
    assertThat(system.actorName()).isEqualTo(UserSummary.SYSTEM_NAME);
    assertThat(system.actorKind()).isEqualTo(UserSummary.SYSTEM_KIND);

    assertThat(activityService.recent(s.assigneeId(), "HUMAN", null, 20).items())
        .extracting(ActivityEntryResponse::actorKind)
        .containsExactly("HUMAN", "HUMAN");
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
    historyRepo.insert(s.issueId(), null, "PRIORITY_CHANGED", null, null); // 라벨 없음 — 「시스템」 그대로

    List<ActivityEntryResponse> all =
        activityService.recent(s.assigneeId(), null, null, 20).items();

    // 이슈 생성 행(WP-3531)은 보고자(사람) 이름으로 하나 더 나온다.
    assertThat(all)
        .extracting(ActivityEntryResponse::actorName)
        .containsExactlyInAnyOrder("GitLab 연동", UserSummary.SYSTEM_NAME, userName(s.reporterId()));
    assertThat(all)
        .extracting(ActivityEntryResponse::actorKind)
        .containsExactlyInAnyOrder(UserSummary.SYSTEM_KIND, UserSummary.SYSTEM_KIND, "HUMAN");
  }

  /** #622 — 이슈가 소프트삭제되면 해당 이슈의 history 는 활동 피드에서 제외된다(#618 알림·#621 채팅과 동일 패턴). */
  @Test
  void activity_excludesHistoryForSoftDeletedIssue() {
    ChatFixtures.Setup s = fx.setup();
    historyRepo.insert(s.issueId(), s.reporterId(), "STATUS", "TODO", "IN_PROGRESS");

    assertThat(activityService.recent(s.assigneeId(), null, null, 20).items())
        .hasSize(2); // 이력 1건 + 이슈 생성 1건(WP-3531)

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

    assertThat(activityService.recent(s.assigneeId(), null, null, 20).items())
        .hasSize(2); // 이력 1건 + 이슈 생성 1건(WP-3531)

    // 프로젝트 삭제는 프로젝트 행에만 deleted_at 을 찍는다 — 이슈·담당·구독 행은 그대로 남는다.
    dsl.update(PROJECT)
        .set(PROJECT.DELETED_AT, OffsetDateTime.now())
        .where(PROJECT.ID.eq(s.projectId()))
        .execute();

    assertThat(activityService.recent(s.assigneeId(), null, null, 20).items()).isEmpty();
    assertThat(activityService.recent(s.watcherId(), null, null, 20).items()).isEmpty();
  }

  /** WP-3531 — 이력이 하나도 없는 이슈도 생성 활동은 보인다(담당자·워처). 생성 행의 id 는 -issue.id, 시각은 issue.created_at 이다. */
  @Test
  void activity_includesIssueCreation() {
    ChatFixtures.Setup s = fx.setup();
    OffsetDateTime issueCreated =
        dsl.select(ISSUE.CREATED_AT)
            .from(ISSUE)
            .where(ISSUE.ID.eq(s.issueId()))
            .fetchOne(ISSUE.CREATED_AT);

    List<ActivityEntryResponse> all =
        activityService.recent(s.assigneeId(), null, null, 20).items();

    assertThat(all).hasSize(1);
    ActivityEntryResponse created = all.get(0);
    assertThat(created.id()).isEqualTo(-s.issueId());
    assertThat(created.issueId()).isEqualTo(s.issueId());
    assertThat(created.eventType()).isEqualTo("CREATED");
    assertThat(created.actorId()).isEqualTo(s.reporterId());
    assertThat(created.createdAt()).isEqualTo(issueCreated.toInstant());

    assertThat(activityService.recent(s.watcherId(), null, null, 20).items()).hasSize(1);
    assertThat(activityService.recent(s.outsiderId(), null, null, 20).items()).isEmpty();
  }

  /** WP-3531 — 담당자이면서 워처여도 생성은 한 번만 나온다. */
  @Test
  void activity_creationOnceWhenAssigneeAlsoWatches() {
    ChatFixtures.Setup s = fx.setup();
    dsl.insertInto(ISSUE_WATCHER)
        .set(ISSUE_WATCHER.ISSUE_ID, s.issueId())
        .set(ISSUE_WATCHER.USER_ID, s.assigneeId())
        .execute();

    assertThat(activityService.recent(s.assigneeId(), null, null, 20).items())
        .extracting(ActivityEntryResponse::id)
        .containsExactly(-s.issueId());
  }

  /** WP-3531 — 생성 행도 보고자의 종류로 거른다. 보고자가 없으면 시스템이 만든 것이다. */
  @Test
  void activity_creationFollowsActorKindFilter() {
    ChatFixtures.Setup s = fx.setup();
    long assignee = s.assigneeId();

    assertThat(activityService.recent(assignee, "HUMAN", null, 20).items()).hasSize(1);
    assertThat(activityService.recent(assignee, "AGENT", null, 20).items()).isEmpty();

    setReporter(s.issueId(), insertAgent("agent" + s.issueId()));
    assertThat(activityService.recent(assignee, "AGENT", null, 20).items()).hasSize(1);
    assertThat(activityService.recent(assignee, "HUMAN", null, 20).items()).isEmpty();

    setReporter(s.issueId(), null);
    List<ActivityEntryResponse> system =
        activityService.recent(assignee, "SYSTEM", null, 20).items();
    assertThat(system).hasSize(1);
    assertThat(system.get(0).actorId()).isNull();
    assertThat(system.get(0).actorName()).isEqualTo(UserSummary.SYSTEM_NAME);
    assertThat(system.get(0).actorKind()).isEqualTo(UserSummary.SYSTEM_KIND);
  }

  /** WP-3531 — 같은 시각의 이력과 생성이 페이지 경계에 걸려도 빠지거나 두 번 나오지 않고, 생성이 가장 뒤(오래된 일)다. */
  @Test
  void activity_pagesAcrossHistoryAndCreationWithoutGapOrDuplicate() {
    ChatFixtures.Setup s = fx.setup();
    // 테스트가 한 트랜잭션이라 이력의 now() 는 이슈 created_at 과 같지만, 전제를 분명히 하려 시각을 맞춘다.
    historyRepo.insert(s.issueId(), s.reporterId(), "PRIORITY_CHANGED", "LOW", "MID");
    historyRepo.insert(s.issueId(), s.reporterId(), "PRIORITY_CHANGED", "MID", "HIGH");
    List<Long> historyIds =
        dsl.select(ISSUE_HISTORY.ID)
            .from(ISSUE_HISTORY)
            .where(ISSUE_HISTORY.ISSUE_ID.eq(s.issueId()))
            .orderBy(ISSUE_HISTORY.ID.desc())
            .fetch(ISSUE_HISTORY.ID);
    dsl.update(ISSUE)
        .set(
            ISSUE.CREATED_AT,
            dsl.select(ISSUE_HISTORY.CREATED_AT)
                .from(ISSUE_HISTORY)
                .where(ISSUE_HISTORY.ID.eq(historyIds.get(0)))
                .fetchOne(ISSUE_HISTORY.CREATED_AT))
        .where(ISSUE.ID.eq(s.issueId()))
        .execute();

    List<Long> seen = new ArrayList<>();
    String cursor = null;
    do {
      HomeActivityService.Page page = activityService.recent(s.assigneeId(), null, cursor, 1);
      page.items().forEach(a -> seen.add(a.id()));
      cursor = page.nextCursor();
    } while (cursor != null && seen.size() < 10);

    assertThat(seen).containsExactly(historyIds.get(0), historyIds.get(1), -s.issueId());
  }

  /**
   * WP-3531 — 만든 뒤 나중에 보고자를 바꿔도 생성 행은 새 보고자가 만든 것으로 보이지 않는다. 만든 사람의 id 는 남아 있지 않아 비우고, 이름은 첫 변경 이력의
   * 이전 보고자 이름이다.
   */
  @Test
  void activity_creationKeepsOriginalNameWhenReporterChangedLater() {
    ChatFixtures.Setup s = fx.setup();
    createdYesterday(s.issueId());

    changeReporter(s, s.reporterId(), s.assigneeId());

    ActivityEntryResponse created = creationRow(s.assigneeId(), null);
    assertThat(created.actorName()).isEqualTo(userName(s.reporterId()));
    assertThat(created.actorName()).isNotEqualTo(userName(s.assigneeId()));
    assertThat(created.actorId()).isNull();
  }

  /**
   * WP-3531 — 메일 「보낸 사람」 승격처럼 만들면서 보고자를 바꾸면(같은 트랜잭션이라 이력 시각이 이슈 created_at 과 같다) 생성 행의 행위자는 바꾼 사람,
   * 곧 만든 사람이다.
   */
  @Test
  void activity_creationActorIsChangerWhenReporterChangedWhileCreating() {
    ChatFixtures.Setup s = fx.setup();

    changeReporter(s, s.reporterId(), s.assigneeId());

    ActivityEntryResponse created = creationRow(s.assigneeId(), "HUMAN");
    assertThat(created.actorId()).isEqualTo(s.reporterId());
    assertThat(created.actorName()).isEqualTo(userName(s.reporterId()));
  }

  /** WP-3531 — AI 가 만들면서 보고자를 사람으로 바꾼 이슈의 생성은 AGENT 거르기에 남는다. */
  @Test
  void activity_creationByAgentStaysAgentAfterReporterChange() {
    ChatFixtures.AgentSetup a = fx.setupWithAgent();
    ChatFixtures.Setup s = a.base();
    setReporter(s.issueId(), a.agentId());

    changeReporter(s, a.agentId(), s.assigneeId());

    assertThat(creationRow(s.assigneeId(), "AGENT").actorId()).isEqualTo(a.agentId());
    assertThat(activityService.recent(s.assigneeId(), "HUMAN", null, 20).items())
        .extracting(ActivityEntryResponse::eventType)
        .doesNotContain("CREATED");
  }

  /** WP-3531 — 보고자가 두 번 바뀌어도 생성 행은 첫 변경의 이전 보고자(처음 만든 사람) 이름이다. */
  @Test
  void activity_creationUsesFirstReporterChange() {
    ChatFixtures.Setup s = fx.setup();
    createdYesterday(s.issueId());

    changeReporter(s, s.reporterId(), s.assigneeId());
    changeReporter(s, s.assigneeId(), s.watcherId());

    ActivityEntryResponse created = creationRow(s.assigneeId(), null);
    assertThat(created.actorName()).isEqualTo(userName(s.reporterId()));
    assertThat(created.actorId()).isNull();
  }

  /** WP-3531 — 시스템이 만든 이슈의 보고자를 나중에 사람으로 바꿔도 생성은 「시스템」이고 SYSTEM 거르기에 든다. */
  @Test
  void activity_creationStaysSystemWhenReporterAssignedLater() {
    ChatFixtures.Setup s = fx.setup();
    createdYesterday(s.issueId());
    setReporter(s.issueId(), null);

    changeReporter(s, s.reporterId(), s.assigneeId()); // reporterId 는 프로젝트 소유자라 바꿀 수 있다

    ActivityEntryResponse created = creationRow(s.assigneeId(), "SYSTEM");
    assertThat(created.actorId()).isNull();
    assertThat(created.actorName()).isEqualTo(UserSummary.SYSTEM_NAME);
    assertThat(created.actorKind()).isEqualTo(UserSummary.SYSTEM_KIND);
  }

  /** 실제 서비스로 보고자를 바꿔 REPORTER_CHANGED 이력을 남긴다. */
  private void changeReporter(ChatFixtures.Setup s, long callerId, long newReporterId) {
    reporterService.change(callerId, s.projectKey(), s.issueNumber(), newReporterId);
  }

  /** 테스트가 한 트랜잭션이라 이력 시각 = 생성 시각이 되므로, 「나중에 바꿈」은 생성 시각을 하루 앞당겨 만든다. */
  private void createdYesterday(long issueId) {
    dsl.update(ISSUE)
        .set(ISSUE.CREATED_AT, OffsetDateTime.now().minusDays(1))
        .where(ISSUE.ID.eq(issueId))
        .execute();
  }

  private ActivityEntryResponse creationRow(long userId, String actorKind) {
    return activityService.recent(userId, actorKind, null, 20).items().stream()
        .filter(a -> a.eventType().equals("CREATED"))
        .findFirst()
        .orElseThrow();
  }

  private String userName(long userId) {
    return dsl.select(USER.NAME).from(USER).where(USER.ID.eq(userId)).fetchOne(USER.NAME);
  }

  private void setReporter(long issueId, Long reporterId) {
    dsl.update(ISSUE).set(ISSUE.REPORTER_ID, reporterId).where(ISSUE.ID.eq(issueId)).execute();
  }
}
