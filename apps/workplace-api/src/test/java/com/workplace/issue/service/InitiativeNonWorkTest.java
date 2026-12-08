package com.workplace.issue.service;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.dto.CreateIssueRequest;
import com.workplace.issue.repository.IssueAttentionConditions;
import com.workplace.issue.repository.IssueTypeRepository;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import java.util.HashMap;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 이니셔티브는 에픽처럼 일이 아닌 묶음이다 — 이슈 검색 excludeEpics 와 작업 범위(workScope)에서 빠진다(WP-2510). */
@Transactional
class InitiativeNonWorkTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired IssueService issueService;
  @Autowired IssueSearchService searchService;
  @Autowired IssueTypeRepository typeRepository;
  @Autowired ProjectService projectService;

  private Long createUser() {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "ini-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "ini")
            .set(USER.EMAIL, "ini-" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    return id;
  }

  @Test
  void initiative_is_excluded_by_excludeEpics_and_workScope() {
    Long owner = createUser();
    var p =
        projectService.create(
            owner, new CreateProjectRequest(uniqueProjectKey("INW"), "P-INW", "x", "TEAM"));
    Long iniType = typeRepository.findByProjectAndName(p.id(), "INITIATIVE").orElseThrow().id();
    issueService.create(
        owner, p.key(), new CreateIssueRequest("task", null, null, null, null, null, null, null));
    issueService.create(
        owner,
        p.key(),
        new CreateIssueRequest("initiative", null, null, null, null, iniType, null, null));

    var all = new HashMap<String, String>();
    var titlesAll =
        searchService.search(owner, p.key(), all).items().stream().map(i -> i.title()).toList();
    assertThat(titlesAll).containsExactlyInAnyOrder("task", "initiative");

    var excl = new HashMap<String, String>();
    excl.put("excludeEpics", "true");
    var titles =
        searchService.search(owner, p.key(), excl).items().stream().map(i -> i.title()).toList();
    assertThat(titles).containsExactly("task");

    // 내 일·주의·개요가 쓰는 작업 범위 — 이니셔티브는 세지 않는다.
    int work =
        dsl.fetchCount(
            ISSUE, ISSUE.PROJECT_ID.eq(p.id()).and(IssueAttentionConditions.workScope(p.id())));
    assertThat(work).isEqualTo(1);
  }
}
