package com.workplace.devlink.service;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_DEV_LINK;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.agentruntime.repository.AgentRepoCredentialRepository;
import com.workplace.devlink.FakeGitLab;
import com.workplace.devlink.repository.DevLinkRepository;
import com.workplace.devlink.service.DevLinkSyncService.SyncOutcome;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.repository.IssueHistoryRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.repository.ProjectStatusRepository;
import com.workplace.issue.service.IssueService;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.Instant;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2343 상태 자동 변경 통합 테스트 — 프로젝트의 autoStatus 가 켜져 있을 때 MR 이 「열림」으로 보이면 할 일(TODO) 이슈가 진행 중으로 옮겨지고,
 * 행위자 「GitLab 연동」의 STATUS_CHANGED 이력이 남는지 본다. 가짜 GitLab({@link FakeGitLab})과 시드는 {@link
 * DevLinkSyncServiceTest} 와 같은 방식이다.
 *
 * <p>핵심은 「열림으로 전이될 때 한 번만, 할 일인 이슈만」 바꾸고 그 밖에는 손대지 않는 것이다 — 이미 진행 중·완료·취소인 이슈, 처음 본 MR 이 이미 머지된 경우,
 * 머지 때(DONE 으로 옮기지 않음), 사람이 되돌린 뒤 같은 MR 을 다시 조회한 경우.
 */
@Transactional
class DevLinkAutoStatusTest extends IntegrationTestBase {

  private static final String TOKEN = "glpat-" + "A".repeat(30);
  private static final String API = "/api/v4/projects/team%2Frepo";
  private static final Instant NOW = Instant.parse("2026-12-04T03:00:00Z");

  @Autowired DSLContext dsl;
  @Autowired ProjectService projectService;
  @Autowired IssueService issueService;
  @Autowired AgentRepoCredentialRepository credentialRepository;
  @Autowired EncryptionService encryptionService;
  @Autowired DevLinkSyncService syncService;
  @Autowired DevLinkRepository devLinkRepository;
  @Autowired ProjectStatusRepository statusRepository;
  @Autowired IssueRepository issueRepository;
  @Autowired IssueHistoryRepository historyRepository;

  private FakeGitLab gitlab;
  private long owner;
  private String key;
  private long projectId;
  private long issue1;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    gitlab = new FakeGitLab();
    owner = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, owner, "USER");
    long agent = createAgentUserWithMembership("gl-auto");
    key = uniqueProjectKey("AS");
    projectService.create(owner, new CreateProjectRequest(key, "자동 상태", "x"));
    projectService.addMember(owner, key, new AddMemberRequest(agent, "MEMBER"));
    projectId =
        dsl.select(PROJECT.ID).from(PROJECT).where(PROJECT.KEY.eq(key)).fetchOne(PROJECT.ID);
    dsl.update(PROJECT)
        .set(PROJECT.REPOSITORY_URL, gitlab.baseUrl() + "/team/repo.git")
        .where(PROJECT.ID.eq(projectId))
        .execute();
    issue1 =
        issueId(
            issueService
                .create(
                    owner,
                    key,
                    new CreateIssueRequest("첫째", null, null, null, null, null, null, null))
                .number());
    credentialRepository.insert(
        agent, "GITLAB", "127.0.0.1", encryptionService.encrypt(TOKEN), owner);
  }

  @AfterEach
  void stop() {
    gitlab.close();
  }

  /** 켬 + 할 일 이슈에 열린 MR → 진행 중으로 옮기고, 행위자 「GitLab 연동」의 STATUS_CHANGED(이름 → 이름)를 남긴다. */
  @Test
  void opened_mr_moves_todo_issue_to_in_progress() {
    autoStatus(true);
    String todoName = statusName(issue1);
    var inProgress =
        statusRepository.findDefault(projectId, IssueStatuses.IN_PROGRESS).orElseThrow();
    serve(mr(7, "opened"));
    // 테스트는 한 트랜잭션이라 now() 가 같다 — updated_at 을 옛 시각으로 되돌려 두어 갱신 여부를 가린다.
    dsl.update(ISSUE)
        .set(ISSUE.UPDATED_AT, java.time.OffsetDateTime.parse("2020-01-01T00:00:00Z"))
        .where(ISSUE.ID.eq(issue1))
        .execute();
    var before = issueRepository.findById(issue1).orElseThrow();

    assertThat(syncService.syncProject(projectId, NOW)).isEqualTo(SyncOutcome.SYNCED);

    assertThat(category(issue1)).isEqualTo("IN_PROGRESS");
    assertThat(statusId(issue1)).isEqualTo(inProgress.id());
    // 진행 중으로 옮기면 version 이 오르고 updated_at 이 갱신되며, 열림 범주끼리의 이동이라 closed_at 은 비어 있다.
    var after = issueRepository.findById(issue1).orElseThrow();
    assertThat(after.version()).isEqualTo(before.version() + 1);
    assertThat(after.updatedAt()).isAfter(before.updatedAt());
    assertThat(after.closedAt()).isNull();
    var changed = statusChanges(issue1);
    assertThat(changed).hasSize(1);
    var h = changed.get(0);
    assertThat(h.getFromValue()).isEqualTo(todoName);
    assertThat(h.getToValue()).isEqualTo(inProgress.name());
    assertThat(h.getActorId()).isNull();
    assertThat(h.getActorLabel()).isEqualTo("GitLab 연동");
    // 화면·API 가 읽는 형태 — 행위자 없는 시스템 이력이 「GitLab 연동」 이름으로 보인다.
    var entry =
        historyRepository.findByIssue(issue1).stream()
            .filter(e -> "STATUS_CHANGED".equals(e.eventType()))
            .toList();
    assertThat(entry).hasSize(1);
    assertThat(entry.get(0).actorName()).isEqualTo("GitLab 연동");
    assertThat(entry.get(0).actorKind()).isEqualTo("SYSTEM");
    assertThat(entry.get(0).actorId()).isNull();
    assertThat(entry.get(0).fromValue()).isEqualTo(todoName);
    assertThat(entry.get(0).toValue()).isEqualTo(inProgress.name());
  }

  /** 끔(기본) → 이슈는 그대로 할 일이고 상태 이력이 없다. */
  @Test
  void off_by_default_keeps_todo() {
    serve(mr(7, "opened"));

    sync(NOW);

    assertThat(category(issue1)).isEqualTo("TODO");
    assertThat(statusChanges(issue1)).isEmpty();
  }

  /** 이미 진행 중·완료·취소인 이슈는 열린 MR 이 와도 바뀌지 않고 이력도 늘지 않는다. */
  @Test
  void non_todo_issues_are_untouched() {
    autoStatus(true);
    int n = 7;
    for (String category : List.of("IN_PROGRESS", "DONE", "CANCELED")) {
      long issue = newIssueIn(category);
      serve(mrFor(n, "opened", issue));
      sync(NOW.plusSeconds(n));
      assertThat(category(issue)).as(category).isEqualTo(category);
      assertThat(statusChanges(issue)).as(category).isEmpty();
      n++;
    }
  }

  /** 처음 본 MR 이 이미 머지돼 있으면 이슈 상태를 건드리지 않는다. */
  @Test
  void first_seen_merged_mr_does_not_start() {
    autoStatus(true);
    serve(mr(7, "merged"));

    sync(NOW);

    assertThat(category(issue1)).isEqualTo("TODO");
    assertThat(statusChanges(issue1)).isEmpty();
  }

  /** 열림 → 머지 — 이슈가 할 일인 채 머지돼도 완료로 바꾸지 않는다(머지는 자동 변경 대상이 아니다). */
  @Test
  void merge_does_not_change_status() {
    serve(mr(7, "opened")); // 꺼 둔 채 열림을 먼저 본다 — 이슈는 할 일로 남는다
    sync(NOW);
    assertThat(category(issue1)).isEqualTo("TODO");

    autoStatus(true);
    serve(mr(7, "merged"));
    sync(NOW.plusSeconds(120));

    assertThat(category(issue1)).isEqualTo("TODO");
    assertThat(statusChanges(issue1)).isEmpty();
  }

  /** 닫힘 → 다시 열림 + 그 사이 사람이 할 일로 돌려 둔 이슈 → 다시 진행 중이 되고 이력은 두 건이다. */
  @Test
  void reopened_mr_moves_todo_issue_again() {
    autoStatus(true);
    serve(mr(7, "opened"));
    sync(NOW);
    serve(mr(7, "closed"));
    sync(NOW.plusSeconds(120));
    assertThat(category(issue1)).isEqualTo("IN_PROGRESS");
    setStatus(issue1, "TODO");

    serve(mr(7, "opened"));
    sync(NOW.plusSeconds(240));

    assertThat(category(issue1)).isEqualTo("IN_PROGRESS");
    assertThat(statusChanges(issue1)).hasSize(2);
  }

  /** 같은 열린 MR 을 두 번 조회해도 이력은 1건이다(멱등). */
  @Test
  void same_open_mr_twice_is_idempotent() {
    autoStatus(true);
    serve(mr(7, "opened"));

    sync(NOW);
    sync(NOW.plusSeconds(120));

    // 이력은 상태 변경 1건(행위자 없음·「GitLab 연동」)과 MR 열림 1건 — 두 번째 조회가 아무것도 더하지 않는다.
    var changed = statusChanges(issue1);
    assertThat(changed).hasSize(1);
    assertThat(changed.get(0).getActorId()).isNull();
    assertThat(changed.get(0).getActorLabel()).isEqualTo("GitLab 연동");
    assertThat(
            dsl.fetchCount(
                ISSUE_HISTORY,
                ISSUE_HISTORY.ISSUE_ID.eq(issue1).and(ISSUE_HISTORY.EVENT_TYPE.eq("MR_OPENED"))))
        .isEqualTo(1);
    assertThat(category(issue1)).isEqualTo("IN_PROGRESS");
  }

  /**
   * startIfTodo 는 할 일 이슈만 바꾼다 — 읽은 뒤 사람이 먼저 진행 중·완료로 바꾼 이슈(동시 변경)는 false 를 돌려주고
   * status·status_id·version·closed_at 이 그대로다.
   */
  @Test
  void start_if_todo_is_conditional_on_todo() {
    var inProgress =
        statusRepository.findDefault(projectId, IssueStatuses.IN_PROGRESS).orElseThrow();

    // 진행 중 — 바뀌지 않는다.
    setStatus(issue1, "IN_PROGRESS");
    var ipBefore = issueRepository.findById(issue1).orElseThrow();
    assertThat(issueRepository.startIfTodo(issue1, inProgress.id())).isFalse();
    assertThat(issueRepository.findById(issue1).orElseThrow()).isEqualTo(ipBefore);

    // 완료(closed_at 있음) — 바뀌지 않고 closed_at 도 그대로다.
    setStatus(issue1, "DONE");
    dsl.update(ISSUE)
        .set(ISSUE.CLOSED_AT, java.time.OffsetDateTime.now())
        .where(ISSUE.ID.eq(issue1))
        .execute();
    var doneBefore = issueRepository.findById(issue1).orElseThrow();
    assertThat(doneBefore.closedAt()).isNotNull();
    assertThat(issueRepository.startIfTodo(issue1, inProgress.id())).isFalse();
    assertThat(issueRepository.findById(issue1).orElseThrow()).isEqualTo(doneBefore);

    // 할 일 — 바뀐다.
    setStatus(issue1, "TODO");
    var todoBefore = issueRepository.findById(issue1).orElseThrow();
    assertThat(issueRepository.startIfTodo(issue1, inProgress.id())).isTrue();
    var after = issueRepository.findById(issue1).orElseThrow();
    assertThat(after.status()).isEqualTo("IN_PROGRESS");
    assertThat(after.statusId()).isEqualTo(inProgress.id());
    assertThat(after.version()).isEqualTo(todoBefore.version() + 1);
  }

  /** 사람이 진행 중 → 할 일로 되돌린 뒤 같은 MR 을 다시 조회해도 다시 옮기지 않는다. */
  @Test
  void human_revert_is_not_overwritten_by_same_mr() {
    autoStatus(true);
    serve(mr(7, "opened"));
    sync(NOW);
    setStatus(issue1, "TODO");

    sync(NOW.plusSeconds(120));

    assertThat(category(issue1)).isEqualTo("TODO");
    assertThat(statusChanges(issue1)).hasSize(1);
  }

  /** 연결 직후의 첫 조회에서는 이미 열려 있던 MR 의 이슈를 진행 중으로 바꾸지 않는다 — 연결만 저장하고, 다음 회차에 새로 열린 MR 부터 시작한다. */
  @Test
  void first_sync_after_connect_does_not_start_but_next_new_mr_does() {
    devLinkRepository.upsertSettings(projectId, null, true); // 켜기만 — 아직 조회한 적 없음
    long issue2 = newIssueIn("TODO");
    serve(mr(7, "opened"));

    sync(NOW);

    assertThat(category(issue1)).isEqualTo("TODO");
    assertThat(statusChanges(issue1)).isEmpty();
    assertThat(dsl.fetchCount(ISSUE_DEV_LINK, ISSUE_DEV_LINK.ISSUE_ID.eq(issue1))).isEqualTo(1);

    // 다음 회차 — 새로 열린 MR 의 이슈만 시작하고, 첫 조회에서 본 MR 의 이슈는 그대로다.
    serve(mr(7, "opened"), mrFor(8, "opened", issue2));
    sync(NOW.plusSeconds(120));

    assertThat(category(issue2)).isEqualTo("IN_PROGRESS");
    assertThat(statusChanges(issue2)).hasSize(1);
    assertThat(category(issue1)).isEqualTo("TODO");
    assertThat(statusChanges(issue1)).isEmpty();
  }

  /** 저장소 주소를 바꾼 뒤의 첫 조회도 같다 — 옛 연결을 버리고 다시 읽을 때 열려 있던 MR 이 한꺼번에 진행 중으로 바뀌지 않는다. */
  @Test
  void first_sync_after_repository_change_does_not_start() {
    autoStatus(true); // 기준 조회까지 — 이미 한 번 조회한 저장소
    long issue2 = newIssueIn("TODO");
    // 같은 가짜 GitLab 을 가리키는 다른 표기의 주소 — 저장된 주소와 달라 「저장소가 바뀜」으로 본다.
    dsl.update(PROJECT)
        .set(PROJECT.REPOSITORY_URL, gitlab.baseUrl() + "/team/repo")
        .where(PROJECT.ID.eq(projectId))
        .execute();
    serve(mr(7, "opened"));

    sync(NOW);

    assertThat(category(issue1)).isEqualTo("TODO");
    assertThat(statusChanges(issue1)).isEmpty();
    assertThat(dsl.fetchCount(ISSUE_DEV_LINK, ISSUE_DEV_LINK.ISSUE_ID.eq(issue1))).isEqualTo(1);

    // 주소가 저장됐으니 다음 회차는 보통 회차다 — 새 MR 은 시작한다.
    serve(mr(7, "opened"), mrFor(8, "opened", issue2));
    sync(NOW.plusSeconds(120));

    assertThat(category(issue2)).isEqualTo("IN_PROGRESS");
    assertThat(category(issue1)).isEqualTo("TODO");
  }

  /**
   * 「이슈 자동 연결」을 끈 동안 열린 MR 은 다시 켠 뒤 첫 조회에서도 처음 본 MR 이라 상태를 바꾸지 않는다 — 꺼 둔 사이 낡은 커서로 보통 회차가 되어 한꺼번에
   * 진행 중으로 바뀌지 않게, 켤 때 커서를 비워 첫 조회로 다룬다. 그 다음 회차의 새 MR 은 시작한다.
   */
  @Test
  void first_sync_after_reenable_does_not_start_but_next_new_mr_does() {
    autoStatus(true); // 기준 조회까지 — 이미 한 번 조회한 저장소
    long issue2 = newIssueIn("TODO");
    devLinkRepository.upsertSettings(projectId, false, null); // 끔
    serve(mr(7, "opened")); // 꺼 둔 사이 열린 MR — 끈 동안은 조회가 돌지 않는다
    assertThat(syncService.syncProject(projectId, NOW.minusSeconds(1800)))
        .isEqualTo(SyncOutcome.SKIPPED);

    devLinkRepository.upsertSettings(projectId, true, null); // 켬 — 커서가 비워진다
    assertThat(devLinkRepository.findSync(projectId).orElseThrow().lastSyncedAt()).isNull();

    sync(NOW); // 첫 조회 — 연결만 저장

    assertThat(category(issue1)).isEqualTo("TODO");
    assertThat(statusChanges(issue1)).isEmpty();
    assertThat(dsl.fetchCount(ISSUE_DEV_LINK, ISSUE_DEV_LINK.ISSUE_ID.eq(issue1))).isEqualTo(1);

    // 다음 회차는 보통 회차다 — 새로 열린 MR 의 이슈는 시작하고 꺼 둔 사이 열린 MR 의 이슈는 그대로다.
    serve(mr(7, "opened"), mrFor(8, "opened", issue2));
    sync(NOW.plusSeconds(120));

    assertThat(category(issue2)).isEqualTo("IN_PROGRESS");
    assertThat(category(issue1)).isEqualTo("TODO");
    assertThat(statusChanges(issue1)).isEmpty();
  }

  /** 설정을 다른 값으로 저장해도(이미 켜 둔 채 상태 자동 변경만 바꿈) 커서는 그대로다 — 켜는 전환(꺼짐 → 켬)일 때만 비운다. */
  @Test
  void settings_save_keeps_cursor_unless_reenabling() {
    autoStatus(true);
    Instant cursor = devLinkRepository.findSync(projectId).orElseThrow().lastSyncedAt();
    assertThat(cursor).isNotNull();

    devLinkRepository.upsertSettings(projectId, true, false); // 이미 켠 채 저장
    devLinkRepository.upsertSettings(projectId, null, true);

    assertThat(devLinkRepository.findSync(projectId).orElseThrow().lastSyncedAt())
        .isEqualTo(cursor);
  }

  /** 프로젝트에 진행 중 범주 상태가 없으면 변경만 건너뛰고 동기화(연결 저장)는 성공한다. */
  @Test
  void missing_in_progress_status_skips_without_failing() {
    autoStatus(true);
    dsl.deleteFrom(PROJECT_STATUS)
        .where(PROJECT_STATUS.PROJECT_ID.eq(projectId))
        .and(PROJECT_STATUS.CATEGORY.eq("IN_PROGRESS"))
        .execute();
    serve(mr(7, "opened"));

    assertThat(syncService.syncProject(projectId, NOW)).isEqualTo(SyncOutcome.SYNCED);

    assertThat(category(issue1)).isEqualTo("TODO");
    assertThat(statusChanges(issue1)).isEmpty();
    assertThat(dsl.fetchCount(ISSUE_DEV_LINK, ISSUE_DEV_LINK.ISSUE_ID.eq(issue1))).isEqualTo(1);
  }

  // ---- 도우미 ----

  /** 동기화를 돌리고 성공했는지까지 확인한다 — 실패한 회차로 「바뀌지 않음」 단언이 우연히 통과하지 않게. */
  private void sync(Instant now) {
    assertThat(syncService.syncProject(projectId, now)).isEqualTo(SyncOutcome.SYNCED);
  }

  /**
   * 상태 자동 변경을 켜거나 끈다. 켤 때는 아직 한 번도 조회하지 않았으면 열린 MR 이 없는 기준 조회를 한 번 먼저 돌려 커서를 세운다 — 연결 직후의 첫 조회는 상태를
   * 바꾸지 않으므로(WP-2343), 그 뒤 회차부터 자동 변경을 확인하려는 것이다. 첫 조회 자체는 별도 테스트가 본다.
   */
  private void autoStatus(boolean on) {
    devLinkRepository.upsertSettings(projectId, null, on);
    if (on
        && devLinkRepository.findSync(projectId).map(s -> s.lastSyncedAt() == null).orElse(true)) {
      serve();
      sync(NOW.minusSeconds(3600));
    }
  }

  /** MR 한 건(첫째 이슈 키가 든 제목) — 목록·단건 응답을 정한다. */
  private String[] mr(long iid, String state) {
    return mrFor(iid, state, issue1);
  }

  private String[] mrFor(long iid, String state, long issueId) {
    int number =
        dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issueId)).fetchOne(ISSUE.NUMBER);
    String json =
        "\"iid\":"
            + iid
            + ",\"title\":\""
            + key
            + "-"
            + number
            + " 기능\",\"state\":\""
            + state
            + "\",\"source_branch\":\"feat/x\",\"target_branch\":\"main\",\"web_url\":\"https://gl/mr/"
            + iid
            + "\",\"author\":{\"name\":\"개발자\"},\"created_at\":\"2026-12-01T00:00:00Z\""
            + ",\"updated_at\":\"2026-12-03T02:00:00Z\",\"merged_at\":null,\"closed_at\":null";
    return new String[] {String.valueOf(iid), "{" + json + "}", "{" + json + "}"};
  }

  private void serve(String[]... mrs) {
    List<String> list = new java.util.ArrayList<>();
    for (String[] m : mrs) {
      list.add(m[1]);
      gitlab.json(API + "/merge_requests/" + m[0], m[2]);
    }
    gitlab.json(API + "/merge_requests", "[" + String.join(",", list) + "]");
    gitlab.json(API + "/repository/branches", "[]");
    gitlab.json(API + "/repository/commits", "[]");
  }

  /** 새 이슈를 만들어 그 범주의 기본 상태로 둔다. */
  private long newIssueIn(String category) {
    long id =
        issueId(
            issueService
                .create(
                    owner,
                    key,
                    new CreateIssueRequest(category, null, null, null, null, null, null, null))
                .number());
    setStatus(id, category);
    return id;
  }

  /** 이슈를 그 범주의 기본 상태로 바꾼다(서비스를 거치지 않는 직접 갱신 — 사람이 바꾼 상황을 만든다). */
  private void setStatus(long issueId, String category) {
    var status = statusRepository.findDefault(projectId, category).orElseThrow();
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, category)
        .set(ISSUE.STATUS_ID, status.id())
        .where(ISSUE.ID.eq(issueId))
        .execute();
  }

  private long issueId(int number) {
    return dsl.select(ISSUE.ID)
        .from(ISSUE)
        .where(ISSUE.PROJECT_ID.eq(projectId))
        .and(ISSUE.NUMBER.eq(number))
        .fetchOne(ISSUE.ID);
  }

  private String category(long issueId) {
    return dsl.select(ISSUE.STATUS).from(ISSUE).where(ISSUE.ID.eq(issueId)).fetchOne(ISSUE.STATUS);
  }

  private long statusId(long issueId) {
    return dsl.select(ISSUE.STATUS_ID)
        .from(ISSUE)
        .where(ISSUE.ID.eq(issueId))
        .fetchOne(ISSUE.STATUS_ID);
  }

  private String statusName(long issueId) {
    return dsl.select(PROJECT_STATUS.NAME)
        .from(PROJECT_STATUS)
        .where(PROJECT_STATUS.ID.eq(statusId(issueId)))
        .fetchOne(PROJECT_STATUS.NAME);
  }

  private List<com.workplace.jooq.tables.records.IssueHistoryRecord> statusChanges(long issueId) {
    return dsl.selectFrom(ISSUE_HISTORY)
        .where(ISSUE_HISTORY.ISSUE_ID.eq(issueId))
        .and(ISSUE_HISTORY.EVENT_TYPE.eq("STATUS_CHANGED"))
        .orderBy(ISSUE_HISTORY.ID)
        .fetch();
  }
}
