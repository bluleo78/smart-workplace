package com.workplace.issue.service;

import static com.workplace.jooq.Tables.*;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.global.share.IssueCreationPort;
import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.exception.ProjectNotFoundException;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** WP-2391 — 이슈 생성 global 포트 어댑터. 멤버가 만들면 담당·마감·본문이 든 이슈가 생기고, 멤버가 아니면 이슈 서비스 예외가 그대로 난다. */
@Transactional
class IssueCreationAdapterTest extends IntegrationTestBase {

  @Autowired IssueCreationPort port;
  @Autowired ProjectService projectService;
  @Autowired IssueService issueService;
  @Autowired DSLContext dsl;

  private Long ownerId;
  private String projectKey;
  private Long projectId;

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    ownerId = createUser("creation-owner");
    projectKey = uniqueProjectKey("IC");
    projectId =
        projectService.create(ownerId, new CreateProjectRequest(projectKey, "Creation", "x")).id();
  }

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
    dsl.insertInto(MEMBERSHIP)
        .set(MEMBERSHIP.USER_ID, id)
        .set(MEMBERSHIP.TENANT_ID, 1L)
        .set(MEMBERSHIP.STATUS, "ACTIVE")
        .execute();
    grantUserRole(id);
    return id;
  }

  @Test
  void 멤버가_만들면_담당_마감_본문이_든_이슈가_생긴다() {
    var due = LocalDate.of(2026, 12, 31);

    var created = port.create(ownerId, projectKey, "계약서 회신", "메일 근거", due, List.of(ownerId));

    assertThat(created.projectId()).isEqualTo(projectId);
    assertThat(created.issueKey()).startsWith(projectKey + "-");
    int number = Integer.parseInt(created.issueKey().substring(projectKey.length() + 1));
    var detail = issueService.get(ownerId, projectKey, number).summary();
    assertThat(detail.id()).isEqualTo(created.id());
    assertThat(detail.title()).isEqualTo("계약서 회신");
    assertThat(detail.dueDate()).isEqualTo(due);
    assertThat(detail.assignees()).extracting(a -> a.id()).containsExactly(ownerId);
    String body =
        dsl.select(ISSUE.BODY)
            .from(ISSUE)
            .where(ISSUE.ID.eq(created.id()))
            .fetchOne(0, String.class);
    assertThat(body).isEqualTo("메일 근거");
  }

  @Test
  void 멤버가_아닌_프로젝트면_예외() {
    // 비멤버에게는 프로젝트 존재 자체를 숨기는 NotFound 가 난다(IssueService 규칙 그대로).
    Long outsiderId = createUser("creation-outsider");

    assertThatThrownBy(() -> port.create(outsiderId, projectKey, "제목", null, null, List.of()))
        .isInstanceOf(ProjectNotFoundException.class);
  }
}
