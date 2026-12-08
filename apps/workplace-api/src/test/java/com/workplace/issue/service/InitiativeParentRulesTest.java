package com.workplace.issue.service;

import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueRow;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.dto.IssueTypeRow;
import com.workplace.issue.exception.InvalidParentException;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * 이니셔티브 부모 규칙(WP-2510) 통합 테스트 — 에픽의 상위는 이니셔티브만(같은·다른 팀 프로젝트), 이니셔티브는 상위 없음, 이니셔티브 아래에는 에픽만, 완료
 * 이니셔티브에는 미완료 에픽 불가를 다섯 경로(생성·부모 지정·유형 변경·시스템 생성·시스템 생성 사전 판정)에서 본다. 지금 규칙(다른 프로젝트 에픽 상위·개인 프로젝트
 * 거절)이 그대로인지도 본다.
 *
 * <p>픽스처: owner 가 팀 프로젝트 PLN(이니셔티브 쪽)·CLA(에픽 쪽)를 가진다. memberC 는 CLA 멤버일 뿐 PLN 은 읽을 수 없다.
 */
@Transactional
class InitiativeParentRulesTest extends IntegrationTestBase {

  private static final String EPIC_PARENT_MSG = "에픽의 상위는 이니셔티브만 둘 수 있습니다";
  private static final String INITIATIVE_NO_PARENT_MSG = "이니셔티브는 상위를 둘 수 없습니다";
  private static final String ONLY_EPIC_MSG = "이니셔티브 아래에는 에픽만 둘 수 있습니다";
  private static final String DONE_INITIATIVE_MSG =
      "완료된 이니셔티브에는 미완료 에픽을 넣을 수 없습니다. 이니셔티브를 먼저 다시 열어 주세요";

  @Autowired DSLContext dsl;
  @Autowired IssueService issueService;
  @Autowired IssueTypeRepository typeRepository;
  @Autowired IssueRepository issueRepository;
  @Autowired ProjectRepository projectRepository;
  @Autowired ProjectService projectService;

  private Long owner;
  private Long memberC;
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

  private ProjectResponse newProject(String prefix, String type) {
    return projectService.create(
        owner, new CreateProjectRequest(uniqueProjectKey(prefix), "P-" + prefix, "x", type));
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

  private static String key(ProjectResponse p, IssueResponse issue) {
    return p.key() + "-" + issue.number();
  }

  private ProjectRow row(ProjectResponse p) {
    return projectRepository.findByKey(p.key()).orElseThrow();
  }

  private IssueRow issueRow(ProjectResponse p, IssueResponse i) {
    return issueRepository.findByProjectAndNumber(p.id(), i.number()).orElseThrow();
  }

  private IssueTypeRow type(ProjectResponse p, String name) {
    return typeRepository.findByProjectAndName(p.id(), name).orElseThrow();
  }

  @BeforeEach
  void seed() {
    owner = createUser("io");
    memberC = createUser("ic");
    pln = newProject("PLN", "TEAM");
    cla = newProject("CLA", "TEAM");
    projectService.addMember(owner, cla.key(), new AddMemberRequest(memberC, "MEMBER"));
    initiative = issue(pln, "INITIATIVE", "PLN 이니셔티브");
  }

  // ── 네 경로 성공 ──────────────────────────────────────────────────────────────────────

  @Test
  void setParentEpicUnderInitiativeCrossProject() {
    IssueResponse epic = issue(cla, "EPIC", "CLA 에픽");

    issueService.setParent(owner, cla.key(), epic.number(), null, key(pln, initiative));

    var detail = issueService.get(owner, cla.key(), epic.number());
    assertThat(detail.summary().parent()).isNotNull();
    assertThat(detail.summary().parent().projectKey()).isEqualTo(pln.key());
    assertThat(detail.summary().parent().number()).isEqualTo(initiative.number());
  }

  @Test
  void createEpicWithInitiativeParent() {
    // 같은 프로젝트(번호)와 다른 프로젝트(키) 모두 된다.
    IssueResponse same =
        issueService.create(
            owner, pln.key(), req("같은 프로젝트 에픽", typeId(pln, "EPIC"), initiative.number(), null));
    IssueResponse cross =
        issueService.create(
            owner, cla.key(), req("다른 프로젝트 에픽", typeId(cla, "EPIC"), null, key(pln, initiative)));

    assertThat(issueService.get(owner, pln.key(), same.number()).summary().parent().number())
        .isEqualTo(initiative.number());
    var crossParent = issueService.get(owner, cla.key(), cross.number()).summary().parent();
    assertThat(crossParent.projectKey()).isEqualTo(pln.key());
    assertThat(crossParent.number()).isEqualTo(initiative.number());
  }

  @Test
  void setTypeToEpicWithInitiativeParent() {
    IssueResponse task = issue(cla, "TASK", "태스크");

    issueService.setType(
        owner, cla.key(), task.number(), typeId(cla, "EPIC"), null, key(pln, initiative));

    var detail = issueService.get(owner, cla.key(), task.number());
    assertThat(detail.summary().type().name()).isEqualTo("EPIC");
    assertThat(detail.summary().parent().projectKey()).isEqualTo(pln.key());
    assertThat(detail.summary().parent().number()).isEqualTo(initiative.number());
  }

  @Test
  void createBySystemEpicUnderInitiative() {
    IssueRow created =
        issueService.createBySystem(
            row(pln), "시스템 에픽", typeId(pln, "EPIC"), issueRow(pln, initiative).id(), null);

    assertThat(created.parentIssueId()).isEqualTo(issueRow(pln, initiative).id());
  }

  // ── 네 경로 거절: 에픽의 상위가 이니셔티브가 아니다 ─────────────────────────────────────────────

  @Test
  void epicParentMustBeInitiative_allPaths() {
    IssueResponse otherEpic = issue(pln, "EPIC", "다른 에픽");
    IssueResponse task = issue(pln, "TASK", "일반 이슈");
    for (IssueResponse bad : new IssueResponse[] {otherEpic, task}) {
      // 생성
      assertThatThrownBy(
              () ->
                  issueService.create(
                      owner, pln.key(), req("e", typeId(pln, "EPIC"), bad.number(), null)))
          .isInstanceOf(InvalidParentException.class)
          .hasMessage(EPIC_PARENT_MSG);
      // 부모 지정 — 같은 프로젝트·다른 프로젝트
      IssueResponse epic = issue(pln, "EPIC", "에픽");
      assertThatThrownBy(
              () -> issueService.setParent(owner, pln.key(), epic.number(), bad.number()))
          .isInstanceOf(InvalidParentException.class)
          .hasMessage(EPIC_PARENT_MSG);
      IssueResponse claEpic = issue(cla, "EPIC", "CLA 에픽");
      assertThatThrownBy(
              () -> issueService.setParent(owner, cla.key(), claEpic.number(), null, key(pln, bad)))
          .isInstanceOf(InvalidParentException.class)
          .hasMessage(EPIC_PARENT_MSG);
      // 유형 변경
      IssueResponse t = issue(pln, "TASK", "바꿀 태스크");
      assertThatThrownBy(
              () ->
                  issueService.setType(
                      owner, pln.key(), t.number(), typeId(pln, "EPIC"), bad.number()))
          .isInstanceOf(InvalidParentException.class)
          .hasMessage(EPIC_PARENT_MSG);
      // 시스템 생성
      long badId = issueRow(pln, bad).id();
      assertThatThrownBy(
              () -> issueService.createBySystem(row(pln), "s", typeId(pln, "EPIC"), badId, null))
          .isInstanceOf(InvalidParentException.class)
          .hasMessage(EPIC_PARENT_MSG);
    }
  }

  // ── 이니셔티브는 상위가 없다 ────────────────────────────────────────────────────────────

  @Test
  void initiativeCannotHaveParent() {
    IssueResponse other = issue(pln, "INITIATIVE", "다른 이니셔티브");
    IssueResponse epic = issue(pln, "EPIC", "에픽");

    assertThatThrownBy(
            () -> issueService.setParent(owner, pln.key(), initiative.number(), other.number()))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(INITIATIVE_NO_PARENT_MSG);
    assertThatThrownBy(
            () -> issueService.setParent(owner, pln.key(), initiative.number(), epic.number()))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(INITIATIVE_NO_PARENT_MSG);
    assertThatThrownBy(
            () ->
                issueService.create(
                    owner, pln.key(), req("i", typeId(pln, "INITIATIVE"), other.number(), null)))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(INITIATIVE_NO_PARENT_MSG);
    long otherId = issueRow(pln, other).id();
    assertThatThrownBy(
            () ->
                issueService.createBySystem(
                    row(pln), "s", typeId(pln, "INITIATIVE"), otherId, null))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(INITIATIVE_NO_PARENT_MSG);
  }

  // ── 이니셔티브 아래에는 에픽만 ─────────────────────────────────────────────────────────

  @Test
  void onlyEpicUnderInitiative() {
    IssueResponse task = issue(pln, "TASK", "태스크");
    assertThatThrownBy(
            () -> issueService.setParent(owner, pln.key(), task.number(), initiative.number()))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(ONLY_EPIC_MSG);
    assertThatThrownBy(
            () ->
                issueService.create(
                    owner, pln.key(), req("t", typeId(pln, "TASK"), initiative.number(), null)))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(ONLY_EPIC_MSG);
    // 하위 태스크(같은 프로젝트)
    assertThatThrownBy(
            () ->
                issueService.create(
                    owner, pln.key(), req("s", typeId(pln, "SUBTASK"), initiative.number(), null)))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(ONLY_EPIC_MSG);
    // 다른 프로젝트 태스크·하위 태스크도 같은 문구
    IssueResponse claTask = issue(cla, "TASK", "CLA 태스크");
    assertThatThrownBy(
            () ->
                issueService.setParent(
                    owner, cla.key(), claTask.number(), null, key(pln, initiative)))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(ONLY_EPIC_MSG);
    assertThatThrownBy(
            () ->
                issueService.create(
                    owner, cla.key(), req("s", typeId(cla, "SUBTASK"), null, key(pln, initiative))))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(ONLY_EPIC_MSG);
  }

  // ── 완료 이니셔티브에는 미완료 에픽 불가 ─────────────────────────────────────────────────────

  @Test
  void doneInitiativeRejectsOpenEpic() {
    issueService.updateStatus(owner, pln.key(), initiative.number(), IssueStatuses.DONE);
    IssueResponse openEpic = issue(cla, "EPIC", "미완료 에픽");
    IssueResponse doneEpic = issue(cla, "EPIC", "완료 에픽");
    issueService.updateStatus(owner, cla.key(), doneEpic.number(), IssueStatuses.DONE);

    assertThatThrownBy(
            () ->
                issueService.setParent(
                    owner, cla.key(), openEpic.number(), null, key(pln, initiative)))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(DONE_INITIATIVE_MSG);
    assertThatThrownBy(
            () ->
                issueService.create(
                    owner, pln.key(), req("e", typeId(pln, "EPIC"), initiative.number(), null)))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage(DONE_INITIATIVE_MSG);

    issueService.setParent(owner, cla.key(), doneEpic.number(), null, key(pln, initiative));
    assertThat(issueService.get(owner, cla.key(), doneEpic.number()).summary().parent().number())
        .isEqualTo(initiative.number());
  }

  // ── 읽을 수 없는 프로젝트의 이니셔티브 ───────────────────────────────────────────────────────

  @Test
  void crossProjectUnreadableInitiativeNotFound() {
    IssueResponse epic = issue(cla, "EPIC", "CLA 에픽");

    assertThatThrownBy(
            () ->
                issueService.setParent(
                    memberC, cla.key(), epic.number(), null, key(pln, initiative)))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage("부모로 지정한 이슈를 찾을 수 없습니다");
  }

  // ── 시스템 생성 사전 판정 ────────────────────────────────────────────────────────────

  @Test
  void checkSystemCreateEpicUnderInitiativeOk() {
    IssueResponse otherEpic = issue(pln, "EPIC", "다른 에픽");

    assertThat(
            IssueService.checkSystemCreate(
                row(pln),
                type(pln, "EPIC"),
                issueRow(pln, initiative),
                type(pln, "INITIATIVE"),
                IssueStatuses.TODO))
        .isEmpty();
    var violation =
        IssueService.checkSystemCreate(
            row(pln), type(pln, "EPIC"), issueRow(pln, otherEpic), type(pln, "EPIC"), "TODO");
    assertThat(violation).isPresent();
    assertThat(violation.get().rule()).isEqualTo(IssueService.SystemCreateRule.PARENT_NOT_ALLOWED);
    assertThat(violation.get().message()).isEqualTo(EPIC_PARENT_MSG);
    // 이니셔티브 아래 태스크도 같은 칸
    var taskUnder =
        IssueService.checkSystemCreate(
            row(pln),
            type(pln, "TASK"),
            issueRow(pln, initiative),
            type(pln, "INITIATIVE"),
            "TODO");
    assertThat(taskUnder.orElseThrow().rule())
        .isEqualTo(IssueService.SystemCreateRule.PARENT_NOT_ALLOWED);
    assertThat(taskUnder.get().message()).isEqualTo(ONLY_EPIC_MSG);
  }

  // ── 회귀: 지금 규칙 그대로 ────────────────────────────────────────────────────────────

  @Test
  void regression_taskUnderCrossProjectEpic_andPersonalRejected() {
    IssueResponse plnEpic = issue(pln, "EPIC", "PLN 에픽");
    IssueResponse claTask = issue(cla, "TASK", "CLA 태스크");

    issueService.setParent(owner, cla.key(), claTask.number(), null, key(pln, plnEpic));
    assertThat(issueService.get(owner, cla.key(), claTask.number()).summary().parent().projectKey())
        .isEqualTo(pln.key());

    ProjectResponse personal = newProject("PSN", "PERSONAL");
    IssueResponse personalTask =
        issueService.create(owner, personal.key(), req("개인", null, null, null));
    assertThatThrownBy(
            () ->
                issueService.setParent(
                    owner, personal.key(), personalTask.number(), null, key(pln, plnEpic)))
        .isInstanceOf(InvalidParentException.class)
        .hasMessage("개인 프로젝트는 다른 프로젝트와 부모 관계를 맺을 수 없습니다");
  }
}
