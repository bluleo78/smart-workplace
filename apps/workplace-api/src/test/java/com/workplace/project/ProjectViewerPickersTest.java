package com.workplace.project;

import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.component.service.ComponentService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.MemberResponse;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * 보기 전용(VIEWER) 멤버를 사람 고르기 후보에서 빼는지 검증한다(WP-3065 Task 3).
 *
 * <p>무엇을·왜: 멤버 목록 응답의 {@code assignable}(담당자 picker 가 쓴다)과 구성요소 기본 담당 유효성이 VIEWER 를 후보로 보지 않아야, 쓰기를
 * 못 하는 사람이 담당으로 지정되는 일이 없다. MEMBER 행은 그대로 true 다.
 */
@Transactional
class ProjectViewerPickersTest extends IntegrationTestBase {

  @Autowired ProjectService projectService;
  @Autowired ComponentService componentService;
  @Autowired DSLContext dsl;

  private long owner;
  private long member;
  private long viewer;
  private ProjectResponse team;

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    owner = human();
    member = human();
    viewer = human();
    team =
        projectService.create(
            owner, new CreateProjectRequest(uniqueProjectKey("VP"), "팀", null, "TEAM"));
    projectService.addMember(owner, team.key(), new AddMemberRequest(member, "MEMBER"));
    projectService.addMember(owner, team.key(), new AddMemberRequest(viewer, "VIEWER"));
  }

  @AfterEach
  void tearDown() {
    TenantContext.clear();
  }

  private long human() {
    return withMembership(TestFixtures.createHuman(dsl));
  }

  /** 멤버 목록 응답 — VIEWER 행만 assignable=false, MEMBER·OWNER 행은 true. */
  @Test
  void memberListMarksViewerNotAssignable() {
    List<MemberResponse> members = projectService.listMembers(owner, team.key());
    assertThat(members)
        .filteredOn(m -> m.userId() == viewer)
        .singleElement()
        .satisfies(m -> assertThat(m.assignable()).isFalse());
    assertThat(members)
        .filteredOn(m -> m.userId() == member)
        .singleElement()
        .satisfies(m -> assertThat(m.assignable()).isTrue());
    assertThat(members)
        .filteredOn(m -> m.userId() == owner)
        .singleElement()
        .satisfies(m -> assertThat(m.assignable()).isTrue());
  }

  /** 구성요소 기본 담당 유효성 — VIEWER 는 유효한 담당자가 아니다. */
  @Test
  void componentAssigneeExcludesViewer() {
    var valid = componentService.validAssignees(team.id(), List.of(member, viewer));
    assertThat(valid).containsKey(member).doesNotContainKey(viewer);
  }
}
