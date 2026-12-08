package com.workplace.issue.service;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.CreateProjectStatusRequest;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.dto.ProjectStatusResponse;
import com.workplace.issue.dto.UpdateIssueRequest;
import com.workplace.issue.exception.EpicHasIncompleteChildrenException;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * 이니셔티브 완료·삭제·재열기(WP-2510) 통합 테스트 — 에픽 규칙(#710 완료 차단, WP-1038 삭제 시 떼기, WP-689 재열기 연쇄)이 이니셔티브에도 그대로
 * 적용되는지 본다. 이니셔티브는 다른 팀 프로젝트 에픽도 담으므로, 키 노출·연쇄 재열기가 프로젝트를 넘는 경우를 함께 본다.
 *
 * <p>픽스처: owner 가 팀 프로젝트 PLN(이니셔티브 쪽)·CLA(에픽 쪽)를 가진다. memberP 는 PLN 멤버일 뿐 CLA 는 읽을 수 없다.
 */
@Transactional
class InitiativeDoneDeleteTest extends IntegrationTestBase {

  private static final String INITIATIVE_BLOCK_PREFIX = "미완료 에픽이 2건 있어 완료로 변경할 수 없습니다: ";

  @Autowired DSLContext dsl;
  @Autowired IssueService issueService;
  @Autowired IssueTypeRepository typeRepository;
  @Autowired ProjectService projectService;
  @Autowired ProjectStatusService statusService;
  @Autowired ProjectStatusDeletionService deletionService;

  private Long owner;
  private Long memberP;
  private ProjectResponse pln;
  private ProjectResponse cla;
  private IssueResponse initiative;

  private Long createUser(String prefix) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, id)
        .set(MEMBERSHIP.TENANT_ID, 1L)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();
    return id;
  }

  private ProjectResponse newProject(String prefix) {
    return projectService.create(
        owner, new CreateProjectRequest(uniqueProjectKey(prefix), "P-" + prefix, "x", "TEAM"));
  }

  private long typeId(ProjectResponse p, String name) {
    return typeRepository.findByProjectAndName(p.id(), name).orElseThrow().id();
  }

  /** owner 가 p 에 이슈를 만든다 — 유형(null 이면 기본)·부모 번호·부모 키만 고른다. */
  private IssueResponse create(
      ProjectResponse p, String title, Long typeId, Integer parentNumber, String parentKey) {
    return issueService.create(
        owner,
        p.key(),
        new CreateIssueRequest(
            title,
            null,
            null,
            null,
            null,
            typeId,
            parentNumber,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            parentKey));
  }

  /** 이니셔티브 아래 에픽 — 같은 프로젝트면 번호, 다른 프로젝트면 키로 이니셔티브를 가리킨다. */
  private IssueResponse epicUnderInitiative(ProjectResponse p, String title) {
    return p.id().equals(pln.id())
        ? create(p, title, typeId(p, "EPIC"), initiative.number(), null)
        : create(p, title, typeId(p, "EPIC"), null, key(pln, initiative));
  }

  private static String key(ProjectResponse p, IssueResponse issue) {
    return p.key() + "-" + issue.number();
  }

  /** DB 의 지금 상태 범주. */
  private String status(IssueResponse issue) {
    return dsl.select(ISSUE.STATUS)
        .from(ISSUE)
        .where(ISSUE.ID.eq(issue.id()))
        .fetchOne(ISSUE.STATUS);
  }

  private long statusId(ProjectResponse p, String name) {
    return statusService.list(owner, p.key()).stream()
        .filter(s -> s.name().equals(name))
        .findFirst()
        .map(ProjectStatusResponse::id)
        .orElseThrow();
  }

  private org.jooq.Record row(long id) {
    return dsl.select(ISSUE.PARENT_ISSUE_ID, ISSUE.DELETED_AT)
        .from(ISSUE)
        .where(ISSUE.ID.eq(id))
        .fetchOne();
  }

  private List<String> parentHistory(long issueId) {
    return dsl.select(ISSUE_HISTORY.TO_VALUE)
        .from(ISSUE_HISTORY)
        .where(ISSUE_HISTORY.ISSUE_ID.eq(issueId))
        .and(ISSUE_HISTORY.EVENT_TYPE.eq("PARENT_CHANGED"))
        .orderBy(ISSUE_HISTORY.ID.asc())
        .fetch(ISSUE_HISTORY.TO_VALUE);
  }

  @BeforeEach
  void seed() {
    owner = createUser("ido");
    memberP = createUser("idp");
    pln = newProject("PLN");
    cla = newProject("CLA");
    projectService.addMember(owner, pln.key(), new AddMemberRequest(memberP, "MEMBER"));
    initiative = create(pln, "이니셔티브", typeId(pln, "INITIATIVE"), null, null);
  }

  // ── 완료 차단 ────────────────────────────────────────────────────────────────────────────

  @Test
  void initiativeWithOpenEpicCannotComplete() {
    var plnEpic = epicUnderInitiative(pln, "PLN 에픽");
    var claEpic = epicUnderInitiative(cla, "CLA 에픽");

    // owner 는 두 프로젝트를 모두 읽는다 — 두 키 모두 적힌다.
    assertThatThrownBy(
            () -> issueService.updateStatus(owner, pln.key(), initiative.number(), "DONE"))
        .isInstanceOf(EpicHasIncompleteChildrenException.class)
        .hasMessageStartingWith(INITIATIVE_BLOCK_PREFIX)
        .hasMessageContaining(key(pln, plnEpic))
        .hasMessageContaining(key(cla, claEpic));

    // memberP 는 CLA 를 읽을 수 없다 — CLA 에픽은 키 없이 건수에만 들어간다.
    assertThatThrownBy(
            () -> issueService.updateStatus(memberP, pln.key(), initiative.number(), "DONE"))
        .isInstanceOf(EpicHasIncompleteChildrenException.class)
        .hasMessage(INITIATIVE_BLOCK_PREFIX + key(pln, plnEpic) + " 외 1건");
    assertThat(status(initiative)).isEqualTo(IssueStatuses.TODO);
  }

  @Test
  void initiativeWithDoneEpicsCompletes() {
    var plnEpic = epicUnderInitiative(pln, "PLN 에픽");
    var claEpic = epicUnderInitiative(cla, "CLA 에픽");
    issueService.updateStatus(owner, pln.key(), plnEpic.number(), "DONE");
    issueService.updateStatus(owner, cla.key(), claEpic.number(), "CANCELED");

    issueService.updateStatus(owner, pln.key(), initiative.number(), "DONE");

    assertThat(status(initiative)).isEqualTo(IssueStatuses.DONE);
  }

  @Test
  void statusDeletionBlocksInitiativeWithOpenEpic() {
    // 이니셔티브를 사용자 상태 「검토 중」(진행 중 범주)에 두고, 그 상태를 지우며 「완료」로 옮기려 한다.
    long review =
        statusService
            .create(
                owner,
                pln.key(),
                new CreateProjectStatusRequest("검토 중", IssueStatuses.IN_PROGRESS, null, null))
            .id();
    issueService.update(
        owner, pln.key(), initiative.number(), UpdateIssueRequest.statusOnly(null, review, null));
    epicUnderInitiative(cla, "CLA 에픽");

    assertThatThrownBy(() -> deletionService.delete(owner, pln.key(), review, statusId(pln, "완료")))
        .isInstanceOf(EpicHasIncompleteChildrenException.class);
    assertThat(status(initiative)).isEqualTo(IssueStatuses.IN_PROGRESS);
  }

  // ── 삭제 ─────────────────────────────────────────────────────────────────────────────────

  @Test
  void deleteInitiativeDetachesEpics() {
    var plnEpic = epicUnderInitiative(pln, "PLN 에픽");
    var claEpic = epicUnderInitiative(cla, "CLA 에픽");

    issueService.softDelete(owner, pln.key(), initiative.number());

    assertThat(row(initiative.id()).get(ISSUE.DELETED_AT)).isNotNull();
    for (var epic : List.of(plnEpic, claEpic)) {
      assertThat(row(epic.id()).get(ISSUE.DELETED_AT)).isNull();
      assertThat(row(epic.id()).get(ISSUE.PARENT_ISSUE_ID)).isNull();
      // 마지막 부모 변경 이력(값 JSON)에 from=지운 이니셔티브, to 없음.
      assertThat(parentHistory(epic.id()))
          .last()
          .asString()
          .contains("\"number\":" + initiative.number())
          .contains("\"projectKey\":\"" + pln.key() + "\"")
          .doesNotContain("\"to\":{");
    }
  }

  @Test
  void deletingProjectDetachesOtherProjectEpics() {
    var claEpic = epicUnderInitiative(cla, "CLA 에픽");

    projectService.softDelete(owner, pln.key());

    assertThat(row(claEpic.id()).get(ISSUE.DELETED_AT)).isNull();
    assertThat(row(claEpic.id()).get(ISSUE.PARENT_ISSUE_ID)).isNull();
    assertThat(issueService.get(owner, cla.key(), claEpic.number()).summary().parent()).isNull();
  }

  // ── 재열기 연쇄 ─────────────────────────────────────────────────────────────────────────────

  @Test
  void reopenEpicUnderDoneInitiativeReopensInitiative() {
    var claEpic = epicUnderInitiative(cla, "CLA 에픽");
    issueService.updateStatus(owner, cla.key(), claEpic.number(), "DONE");
    issueService.updateStatus(owner, pln.key(), initiative.number(), "DONE");

    issueService.updateStatus(owner, cla.key(), claEpic.number(), "IN_PROGRESS");

    assertThat(status(claEpic)).isEqualTo(IssueStatuses.IN_PROGRESS);
    assertThat(status(initiative)).isEqualTo(IssueStatuses.IN_PROGRESS);
  }

  @Test
  void reopenTaskUnderDoneEpicUnderDoneInitiativeReopensBoth() {
    var claEpic = epicUnderInitiative(cla, "CLA 에픽");
    var task = create(cla, "태스크", null, claEpic.number(), null);
    issueService.updateStatus(owner, cla.key(), task.number(), "DONE");
    issueService.updateStatus(owner, cla.key(), claEpic.number(), "DONE");
    issueService.updateStatus(owner, pln.key(), initiative.number(), "DONE");

    issueService.updateStatus(owner, cla.key(), task.number(), "TODO");

    assertThat(status(task)).isEqualTo(IssueStatuses.TODO);
    assertThat(status(claEpic)).isEqualTo(IssueStatuses.IN_PROGRESS);
    assertThat(status(initiative)).isEqualTo(IssueStatuses.IN_PROGRESS);
  }

  @Test
  void statusDeletionReopeningTaskReopensDoneEpicAndInitiative() {
    // CLA 의 완료 범주 사용자 상태 「배포됨」에 하위를 두고 완료 → 그 상태를 지우며 「진행 중」으로 옮기면 하위가 다시 열린다.
    long deployed =
        statusService
            .create(
                owner,
                cla.key(),
                new CreateProjectStatusRequest("배포됨", IssueStatuses.DONE, null, null))
            .id();
    var claEpic = epicUnderInitiative(cla, "CLA 에픽");
    var task = create(cla, "태스크", null, claEpic.number(), null);
    issueService.update(
        owner, cla.key(), task.number(), UpdateIssueRequest.statusOnly(null, deployed, null));
    issueService.updateStatus(owner, cla.key(), claEpic.number(), "DONE");
    issueService.updateStatus(owner, pln.key(), initiative.number(), "DONE");

    deletionService.delete(owner, cla.key(), deployed, statusId(cla, "진행 중"));

    assertThat(status(task)).isEqualTo(IssueStatuses.IN_PROGRESS);
    assertThat(status(claEpic)).isEqualTo(IssueStatuses.IN_PROGRESS);
    assertThat(status(initiative)).isEqualTo(IssueStatuses.IN_PROGRESS);
  }
}
