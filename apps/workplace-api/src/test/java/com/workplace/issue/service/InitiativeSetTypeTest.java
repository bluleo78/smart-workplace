package com.workplace.issue.service;

import static com.workplace.jooq.Tables.ISSUE_RELATION;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.issue.domain.ChildLevel;
import com.workplace.issue.domain.IssueRelationBuiltIns;
import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.exception.InvalidParentException;
import com.workplace.issue.exception.ParentNotAllowedException;
import com.workplace.issue.repository.IssueRelationTypeRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * 이니셔티브 유형 바꾸기 규칙(WP-2510) 통합 테스트 — 유형의 단계(이니셔티브·에픽·일반·하위 태스크)가 바뀌면 상위를 떼고(하위 태스크로 가는 경우 제외), 담긴
 * 에픽이 있는 이니셔티브의 유형 바꾸기와 하위가 있는 이슈의 이니셔티브 전환을 막는다. 지금 갈래(하위 태스크 → 태스크, 태스크 → 에픽, 에픽 아래 태스크 → 버그)의
 * 결과가 그대로인지도 본다.
 *
 * <p>픽스처: owner 가 팀 프로젝트 PLN(이니셔티브 쪽)·CLA(에픽 쪽)를 가진다.
 */
@Transactional
class InitiativeSetTypeTest extends IntegrationTestBase {

  private static final String INITIATIVE_HAS_EPICS_MSG =
      "담긴 에픽이 있는 이니셔티브는 유형을 바꿀 수 없습니다. 에픽을 먼저 빼 주세요";
  private static final String HAS_CHILDREN_MSG =
      "하위 이슈가 있는 이슈는 이니셔티브로 바꿀 수 없습니다. 하위를 먼저 옮기거나 떼 주세요";
  private static final String INITIATIVE_NO_PARENT_MSG = "이니셔티브는 상위를 둘 수 없습니다";

  @Autowired DSLContext dsl;
  @Autowired IssueService issueService;
  @Autowired IssueTypeRepository typeRepository;
  @Autowired IssueRepository issueRepository;
  @Autowired IssueRelationTypeRepository relationTypeRepository;
  @Autowired ProjectService projectService;

  private Long owner;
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

  /** 생성 요청 — 유형·부모 번호·부모 키만 고른다. */
  private static CreateIssueRequest req(
      String title, Long typeId, Integer parentNumber, String parentKey) {
    return new CreateIssueRequest(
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
        parentKey);
  }

  /** owner 가 p 에 그 유형의 이슈를 부모 없이 만든다. */
  private IssueResponse issue(ProjectResponse p, String typeName, String title) {
    return issueService.create(owner, p.key(), req(title, typeId(p, typeName), null, null));
  }

  /** owner 가 p 에 그 유형의 이슈를 같은 프로젝트 부모 번호 아래에 만든다. */
  private IssueResponse child(ProjectResponse p, String typeName, IssueResponse parent) {
    return issueService.create(
        owner, p.key(), req("하위", typeId(p, typeName), parent.number(), null));
  }

  private static String key(ProjectResponse p, IssueResponse issue) {
    return p.key() + "-" + issue.number();
  }

  private IssueRow issueRow(ProjectResponse p, IssueResponse i) {
    return issueRepository.findByProjectAndNumber(p.id(), i.number()).orElseThrow();
  }

  /** 두 이슈 사이 RELATES 관계 행 수 — 방향 없는 유형이라 (작은 id, 큰 id) 로 정규화돼 저장된다. */
  private int relatesBetween(Long a, Long b) {
    long relates =
        relationTypeRepository.findByCode(IssueRelationBuiltIns.RELATES).orElseThrow().id();
    return dsl.selectCount()
        .from(ISSUE_RELATION)
        .where(ISSUE_RELATION.TYPE_ID.eq(relates))
        .and(ISSUE_RELATION.SOURCE_ISSUE_ID.eq(Math.min(a, b)))
        .and(ISSUE_RELATION.TARGET_ISSUE_ID.eq(Math.max(a, b)))
        .fetchOne(0, Integer.class);
  }

  @BeforeEach
  void seed() {
    owner = createUser("ist");
    pln = newProject("PLN");
    cla = newProject("CLA");
    initiative = issue(pln, "INITIATIVE", "PLN 이니셔티브");
  }

  // ── releasesParent 단계 판정 ─────────────────────────────────────────────────────────────

  @Test
  void releasesParentByLevel() {
    // 같은 단계면 떼지 않는다(태스크 → 버그).
    assertThat(IssueService.releasesParent(ChildLevel.NORMAL, ChildLevel.NORMAL)).isFalse();
    // 하위 태스크로 가는 경우는 지금 상위를 그대로 쓰므로 떼지 않는다.
    assertThat(IssueService.releasesParent(ChildLevel.NORMAL, ChildLevel.SUBTASK)).isFalse();
    assertThat(IssueService.releasesParent(ChildLevel.EPIC, ChildLevel.SUBTASK)).isFalse();
    // 그 밖에 단계가 달라지면 뗀다.
    assertThat(IssueService.releasesParent(ChildLevel.SUBTASK, ChildLevel.NORMAL)).isTrue();
    assertThat(IssueService.releasesParent(ChildLevel.NORMAL, ChildLevel.EPIC)).isTrue();
    assertThat(IssueService.releasesParent(ChildLevel.EPIC, ChildLevel.NORMAL)).isTrue();
    assertThat(IssueService.releasesParent(ChildLevel.NORMAL, ChildLevel.INITIATIVE)).isTrue();
    assertThat(IssueService.releasesParent(ChildLevel.EPIC, ChildLevel.INITIATIVE)).isTrue();
  }

  // ── 상위 해제 ──────────────────────────────────────────────────────────────────────────

  @Test
  void epicUnderInitiativeToTaskReleasesParent() {
    IssueResponse epic =
        issueService.create(
            owner, cla.key(), req("CLA 에픽", typeId(cla, "EPIC"), null, key(pln, initiative)));

    var response =
        issueService.setType(
            owner, cla.key(), epic.number(), typeId(cla, "TASK"), null, null, true);

    assertThat(response.summary().type().name()).isEqualTo("TASK");
    assertThat(response.summary().parent()).isNull();
    assertThat(response.releasedParentKey()).isEqualTo(key(pln, initiative));
    assertThat(relatesBetween(issueRow(cla, epic).id(), issueRow(pln, initiative).id()))
        .isEqualTo(1);
  }

  @Test
  void taskUnderEpicToInitiativeReleasesParent() {
    IssueResponse epic = issue(cla, "EPIC", "에픽");
    IssueResponse task = child(cla, "TASK", epic);

    var response = issueService.setType(owner, cla.key(), task.number(), typeId(cla, "INITIATIVE"));

    assertThat(response.summary().type().name()).isEqualTo("INITIATIVE");
    assertThat(response.summary().parent()).isNull();
    assertThat(response.releasedParentKey()).isEqualTo(key(cla, epic));
  }

  /** 이니셔티브 아래 에픽을 하위 태스크로 바꾸면 — 유지되는 상위(이니셔티브)가 하위 태스크의 상위로 맞지 않아 「에픽만」 문구로 막힌다. */
  @Test
  void epicUnderInitiativeToSubtaskRejected() {
    IssueResponse epic =
        issueService.create(
            owner, cla.key(), req("CLA 에픽", typeId(cla, "EPIC"), null, key(pln, initiative)));

    assertThatThrownBy(
            () -> issueService.setType(owner, cla.key(), epic.number(), typeId(cla, "SUBTASK")))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage("이니셔티브 아래에는 에픽만 둘 수 있습니다");
  }

  /** 일반 자식이 있는 에픽을 태스크로 바꾸면 자식 루프가 NOT_EPIC 으로 막는다. */
  @Test
  void epicWithNormalChildToTaskRejectedByChildLoop() {
    IssueResponse epic = issue(cla, "EPIC", "하위 있는 에픽");
    child(cla, "TASK", epic);

    assertThatThrownBy(
            () -> issueService.setType(owner, cla.key(), epic.number(), typeId(cla, "TASK")))
        .isInstanceOf(ParentNotAllowedException.class)
        .hasMessage("일반 이슈는 에픽 아래에만 둘 수 있습니다");
  }

  // ── 이니셔티브 유형 바꾸기 막기 ────────────────────────────────────────────────────────────

  @Test
  void initiativeWithEpicsCannotChangeType() {
    issueService.create(
        owner, cla.key(), req("담긴 에픽", typeId(cla, "EPIC"), null, key(pln, initiative)));

    assertThatThrownBy(
            () -> issueService.setType(owner, pln.key(), initiative.number(), typeId(pln, "EPIC")))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(INITIATIVE_HAS_EPICS_MSG);
    assertThatThrownBy(
            () -> issueService.setType(owner, pln.key(), initiative.number(), typeId(pln, "TASK")))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(INITIATIVE_HAS_EPICS_MSG);
  }

  @Test
  void issueWithChildrenCannotBecomeInitiative() {
    IssueResponse epic = issue(cla, "EPIC", "하위 있는 에픽");
    IssueResponse task = child(cla, "TASK", epic);
    child(cla, "SUBTASK", task);

    assertThatThrownBy(
            () -> issueService.setType(owner, cla.key(), epic.number(), typeId(cla, "INITIATIVE")))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(HAS_CHILDREN_MSG);
    assertThatThrownBy(
            () -> issueService.setType(owner, cla.key(), task.number(), typeId(cla, "INITIATIVE")))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(HAS_CHILDREN_MSG);
  }

  @Test
  void childlessEpicAndTaskBecomeInitiative() {
    IssueResponse epic = issue(cla, "EPIC", "빈 에픽");
    IssueResponse task = issue(cla, "TASK", "빈 태스크");

    issueService.setType(owner, cla.key(), epic.number(), typeId(cla, "INITIATIVE"));
    issueService.setType(owner, cla.key(), task.number(), typeId(cla, "INITIATIVE"));

    assertThat(issueService.get(owner, cla.key(), epic.number()).summary().type().name())
        .isEqualTo("INITIATIVE");
    assertThat(issueService.get(owner, cla.key(), task.number()).summary().type().name())
        .isEqualTo("INITIATIVE");
  }

  @Test
  void emptyInitiativeToEpic() {
    issueService.setType(owner, pln.key(), initiative.number(), typeId(pln, "EPIC"));

    assertThat(issueService.get(owner, pln.key(), initiative.number()).summary().type().name())
        .isEqualTo("EPIC");
    assertThat(issueRow(pln, initiative).epicColor()).isNotNull();
  }

  @Test
  void toInitiativeWithParentTargetRejected() {
    IssueResponse task = issue(cla, "TASK", "태스크");
    IssueResponse other = issue(pln, "INITIATIVE", "다른 이니셔티브");

    assertThatThrownBy(
            () ->
                issueService.setType(
                    owner,
                    cla.key(),
                    task.number(),
                    typeId(cla, "INITIATIVE"),
                    null,
                    key(pln, other)))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(INITIATIVE_NO_PARENT_MSG);
  }

  // ── 회귀: 지금 갈래 ────────────────────────────────────────────────────────────────────

  @Test
  void subtaskToTaskReleasesParent() {
    IssueResponse task = issue(cla, "TASK", "부모 태스크");
    IssueResponse subtask = child(cla, "SUBTASK", task);

    var response = issueService.setType(owner, cla.key(), subtask.number(), typeId(cla, "TASK"));

    assertThat(response.summary().parent()).isNull();
    assertThat(response.releasedParentKey()).isEqualTo(key(cla, task));
  }

  @Test
  void taskToEpicReleasesParentAndConvertsSubtasks() {
    IssueResponse epic = issue(cla, "EPIC", "에픽");
    IssueResponse task = child(cla, "TASK", epic);
    IssueResponse subtask = child(cla, "SUBTASK", task);

    var response =
        issueService.setType(
            owner,
            cla.key(),
            task.number(),
            typeId(cla, "EPIC"),
            null,
            null,
            false,
            typeId(cla, "TASK"));

    assertThat(response.summary().type().name()).isEqualTo("EPIC");
    assertThat(response.summary().parent()).isNull();
    var converted = issueService.get(owner, cla.key(), subtask.number()).summary();
    assertThat(converted.type().name()).isEqualTo("TASK");
    assertThat(converted.parent().number()).isEqualTo(task.number());
  }

  @Test
  void taskUnderEpicToBugKeepsParent() {
    IssueResponse epic = issue(cla, "EPIC", "에픽");
    IssueResponse task = child(cla, "TASK", epic);

    var response = issueService.setType(owner, cla.key(), task.number(), typeId(cla, "BUG"));

    assertThat(response.summary().type().name()).isEqualTo("BUG");
    assertThat(response.summary().parent().number()).isEqualTo(epic.number());
    assertThat(response.releasedParentKey()).isNull();
  }
}
