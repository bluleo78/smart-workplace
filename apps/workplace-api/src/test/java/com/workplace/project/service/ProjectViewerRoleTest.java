package com.workplace.project.service;

import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.MemberResponse;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.dto.UpdateMemberRoleRequest;
import com.workplace.support.IntegrationTestBase;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 프로젝트 멤버 역할 VIEWER(보기 전용) 추가·변경·요청 검증(WP-3065). */
@Transactional
class ProjectViewerRoleTest extends IntegrationTestBase {

  @Autowired private ProjectService projectService;
  @Autowired private DSLContext dsl;

  private Long owner;
  private Long human;
  private ProjectResponse team;

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    owner = human("owner");
    human = human("human");
    team =
        projectService.create(
            owner, new CreateProjectRequest(uniqueProjectKey("VR"), "팀", null, "TEAM"));
  }

  /** 테넌트 멤버십이 있는 사람 시드. */
  private Long human(String prefix) {
    String s = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + s)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + s + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    return withMembership(id);
  }

  private String roleOf(Long userId) {
    return dsl.select(PROJECT_MEMBER.ROLE)
        .from(PROJECT_MEMBER)
        .where(PROJECT_MEMBER.PROJECT_ID.eq(team.id()))
        .and(PROJECT_MEMBER.USER_ID.eq(userId))
        .fetchOne(PROJECT_MEMBER.ROLE);
  }

  /** 사람을 VIEWER 로 추가하면 응답·DB 모두 VIEWER. */
  @Test
  void addViewer() {
    MemberResponse m =
        projectService.addMember(owner, team.key(), new AddMemberRequest(human, "VIEWER"));
    assertThat(m.role()).isEqualTo("VIEWER");
    assertThat(roleOf(human)).isEqualTo("VIEWER");
  }

  /** MEMBER 를 VIEWER 로 바꿀 수 있다. */
  @Test
  void changeMemberToViewer() {
    projectService.addMember(owner, team.key(), new AddMemberRequest(human, "MEMBER"));
    projectService.updateMemberRole(
        owner, team.key(), human, new UpdateMemberRoleRequest("VIEWER"));
    assertThat(roleOf(human)).isEqualTo("VIEWER");
  }

  /** AI 에게는 VIEWER 를 줄 수 없다(추가·변경·사전검증 모두 400). */
  @Test
  void agentCannotBeViewer() {
    Long agent = createAgentUserWithMembership("bot-viewer");
    assertThatThrownBy(
            () ->
                projectService.addMember(owner, team.key(), new AddMemberRequest(agent, "VIEWER")))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("AI 와 개인 프로젝트 멤버는 보기 전용으로 둘 수 없습니다");
    assertThatThrownBy(
            () ->
                projectService.validateAddMember(
                    owner, team.key(), new AddMemberRequest(agent, "VIEWER")))
        .isInstanceOf(IllegalArgumentException.class);

    projectService.addMember(owner, team.key(), new AddMemberRequest(agent, "MEMBER"));
    assertThatThrownBy(
            () ->
                projectService.updateMemberRole(
                    owner, team.key(), agent, new UpdateMemberRoleRequest("VIEWER")))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(
            () ->
                projectService.validateUpdateMemberRole(
                    owner, team.key(), agent, new UpdateMemberRoleRequest("VIEWER")))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** 개인 프로젝트에는 AI 도 사람도 VIEWER 로 둘 수 없다(400). */
  @Test
  void personalProjectRejectsViewer() {
    ProjectResponse personal =
        projectService.create(owner, new CreateProjectRequest(null, "개인", null, "PERSONAL"));
    Long agent = createAgentUserWithMembership("bot-pv");
    assertThatThrownBy(
            () ->
                projectService.addMember(
                    owner, personal.key(), new AddMemberRequest(agent, "VIEWER")))
        .isInstanceOf(IllegalArgumentException.class);
    projectService.addMember(owner, personal.key(), new AddMemberRequest(agent, "MEMBER"));
    assertThatThrownBy(
            () ->
                projectService.updateMemberRole(
                    owner, personal.key(), agent, new UpdateMemberRoleRequest("VIEWER")))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** DTO 는 정해진 세 역할만 받는다 — GUEST 는 검증 위반. */
  @Test
  void dtoRejectsUnknownRole() {
    var validator = jakarta.validation.Validation.buildDefaultValidatorFactory().getValidator();
    assertThat(validator.validate(new AddMemberRequest(1L, "GUEST"))).isNotEmpty();
    assertThat(validator.validate(new UpdateMemberRoleRequest("GUEST"))).isNotEmpty();
    assertThat(validator.validate(new AddMemberRequest(1L, "VIEWER"))).isEmpty();
    assertThat(validator.validate(new UpdateMemberRoleRequest("VIEWER"))).isEmpty();
  }
}
