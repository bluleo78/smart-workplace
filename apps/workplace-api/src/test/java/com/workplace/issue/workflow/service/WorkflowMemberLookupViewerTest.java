package com.workplace.issue.workflow.service;

import static com.workplace.support.ProjectDepartmentFixtures.addToDepartment;
import static com.workplace.support.ProjectDepartmentFixtures.attachDepartment;
import static com.workplace.support.ProjectDepartmentFixtures.department;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.workflow.domain.ActiveMember;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectResponse;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 워크플로우 노드 담당 후보(활성 구성원)에서 보기 전용(VIEWER)을 빼는지 검증한다(WP-3065 Task 3). 재배분 후보도 같은 구성원 조회를 쓴다. */
@Transactional
class WorkflowMemberLookupViewerTest extends IntegrationTestBase {

  @Autowired WorkflowMemberLookup lookup;
  @Autowired ProjectService projectService;
  @Autowired DSLContext dsl;

  @AfterEach
  void tearDown() {
    TenantContext.clear();
  }

  @Test
  void activeMembersExcludeViewer() {
    TenantContext.set(1L);
    long owner = withMembership(TestFixtures.createHuman(dsl));
    long member = withMembership(TestFixtures.createHuman(dsl));
    long viewer = withMembership(TestFixtures.createHuman(dsl));
    ProjectResponse p =
        projectService.create(
            owner, new CreateProjectRequest(uniqueProjectKey("WV"), "팀", null, "TEAM"));
    projectService.addMember(owner, p.key(), new AddMemberRequest(member, "MEMBER"));
    projectService.addMember(owner, p.key(), new AddMemberRequest(viewer, "VIEWER"));

    List<Long> ids = lookup.activeMembersOf(p.id()).stream().map(ActiveMember::id).toList();
    assertThat(ids).contains(owner, member).doesNotContain(viewer);
    assertThat(lookup.snapshotOf(p.id()).active().stream().map(ActiveMember::id).toList())
        .doesNotContain(viewer);
  }

  /** 조직 보기 전용으로만 걸린 사람은 노드 담당 후보가 아니다 — 멤버 조직으로 걸린 사람은 후보다(WP-3225). */
  @Test
  void departmentViewer_notNodeCandidate() {
    TenantContext.set(1L);
    long owner = withMembership(TestFixtures.createHuman(dsl));
    long deptMember = withMembership(TestFixtures.createHuman(dsl));
    long deptViewer = withMembership(TestFixtures.createHuman(dsl));
    ProjectResponse p =
        projectService.create(
            owner, new CreateProjectRequest(uniqueProjectKey("WD"), "팀", null, "TEAM"));
    long memberDept = department(dsl, "멤버조직", null);
    long viewerDept = department(dsl, "보기조직", null);
    addToDepartment(dsl, memberDept, deptMember);
    addToDepartment(dsl, viewerDept, deptViewer);
    attachDepartment(dsl, p.id(), memberDept, "MEMBER");
    attachDepartment(dsl, p.id(), viewerDept, "VIEWER");

    List<Long> ids = lookup.activeMembersOf(p.id()).stream().map(ActiveMember::id).toList();
    assertThat(ids).contains(owner, deptMember).doesNotContain(deptViewer);
  }
}
