package com.workplace.issue.service;

import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.UpdateIssueRequest;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.project.exception.ProjectAccessDeniedException;
import com.workplace.project.repository.ProjectIssueSequenceRepository;
import com.workplace.support.IntegrationTestBase;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * OPEN 프로젝트 "내용 vs 워크플로" 필드 게이트 통합 테스트.
 *
 * <p>OPEN 이슈의 reporter(비멤버)는 제목/본문(내용)만 수정 가능하고, 상태·우선순위·시작일·마감일·마일스톤·예상/남은 시간(워크플로)은 처리팀(멤버)만 변경
 * 가능함을 검증한다. @Transactional 롤백 격리 + TenantContext 를 테넌트 1로 고정해 RLS GUC 주입을 보장한다.
 */
@Transactional
class OpenIssueEditTest extends IntegrationTestBase {

  @Autowired IssueService issueService;
  @Autowired ObjectMapper objectMapper;
  @Autowired IssueTypeService issueTypeService;
  @Autowired IssueRepository issueRepository;
  @Autowired ProjectIssueSequenceRepository sequenceRepository;
  @Autowired DSLContext dsl;

  @BeforeEach
  void setTenant() {
    TenantContext.set(1L);
  }

  private OpenScenario.Result openScenario() {
    return OpenScenario.create(dsl, issueTypeService, issueRepository, sequenceRepository, 1L);
  }

  /** OPEN reporter(비멤버)는 제목(내용) 수정 성공 — 워크플로 필드는 건드리지 않음. */
  @Test
  void open_reporter_edits_content_only() {
    var s = openScenario();
    var titleReq =
        new UpdateIssueRequest(
            // WP-2113: 제목 변경은 version 을 싣는다 — 새 이슈라 version 1.
            "제목수정", null, null, null, null, false, null, false, null, false, 1, null, null);
    var updated = issueService.update(s.reporterId(), s.projectKey(), s.issueNumber(), titleReq);
    assertThat(updated.summary().title()).isEqualTo("제목수정");
  }

  /** WP-3300: OPEN reporter 가 막히는 항목을 하나씩 보내도 403 문구는 같고, 막는 항목을 모두 말한다. */
  @Test
  void open_reporter_denied_message_names_every_workflow_field() {
    var s = openScenario();
    var done =
        dsl.select(PROJECT_STATUS.ID, PROJECT_STATUS.NAME)
            .from(PROJECT_STATUS)
            .where(PROJECT_STATUS.PROJECT_ID.eq(s.project().id()))
            .and(PROJECT_STATUS.CATEGORY.eq("DONE"))
            .fetchOne();
    LocalDate date = LocalDate.of(2026, 12, 31);
    // 상태는 이름·id 로 지정해도(WP-807) 막히고, 제목(내용)을 함께 보내도 요청 전체가 막힌다.
    List<Map<String, Object>> blocked =
        List.of(
            Map.of("status", "DONE"),
            Map.of("statusId", done.get(PROJECT_STATUS.ID)),
            Map.of("statusName", done.get(PROJECT_STATUS.NAME)),
            Map.of("priority", "HIGH"),
            Map.of("dueDate", date),
            Map.of("clearDueDate", true),
            Map.of("startDate", date),
            Map.of("clearStartDate", true),
            Map.of("milestoneId", 1L),
            Map.of("clearMilestone", true),
            Map.of("estimateMinutes", 60),
            Map.of("clearEstimate", true),
            Map.of("remainingMinutes", 30),
            Map.of("clearRemaining", true),
            Map.of("title", "제목수정", "version", 1, "startDate", date));

    for (var fields : blocked) {
      assertThatThrownBy(
              () ->
                  issueService.update(
                      s.reporterId(), s.projectKey(), s.issueNumber(), requestOf(fields)))
          .as(fields.toString())
          .isInstanceOf(ProjectAccessDeniedException.class)
          .hasMessage("상태·우선순위·일정·마일스톤·예상/남은 시간은 처리팀(멤버)만 변경할 수 있습니다");
    }

    var after = issueService.get(s.memberId(), s.projectKey(), s.issueNumber());
    assertThat(after.summary().title()).isEqualTo("접수 문의");
  }

  /** 지정한 필드만 채운 수정 요청. 실제 요청 본문과 같은 방식으로 읽는다. */
  private UpdateIssueRequest requestOf(Map<String, Object> fields) {
    return objectMapper.convertValue(fields, UpdateIssueRequest.class);
  }

  /** 비멤버·비reporter stranger 는 내용조차 수정 불가 — 403. */
  @Test
  void open_stranger_cannot_edit_content() {
    var s = openScenario();
    var titleReq =
        new UpdateIssueRequest(
            "해킹", null, null, null, null, false, null, false, null, false, null, null, null);
    assertThatThrownBy(
            () -> issueService.update(s.strangerId(), s.projectKey(), s.issueNumber(), titleReq))
        .isInstanceOf(ProjectAccessDeniedException.class);
    // WP-3300: 워크플로 항목을 보내도 내용 수정 자격 거절이 워크플로 문구보다 먼저다.
    assertThatThrownBy(
            () ->
                issueService.update(
                    s.strangerId(),
                    s.projectKey(),
                    s.issueNumber(),
                    requestOf(Map.of("priority", "HIGH"))))
        .isInstanceOf(ProjectAccessDeniedException.class)
        .hasMessage("이 이슈를 수정할 권한이 없습니다");
  }

  /** 처리팀 MEMBER 는 워크플로(상태) 변경 성공. */
  @Test
  void member_edits_workflow() {
    var s = openScenario();
    var statusReq =
        new UpdateIssueRequest(
            null,
            null,
            "IN_PROGRESS",
            null,
            null,
            false,
            null,
            false,
            null,
            false,
            null,
            null,
            null);
    var updated = issueService.update(s.memberId(), s.projectKey(), s.issueNumber(), statusReq);
    assertThat(updated.summary().status()).isEqualTo("IN_PROGRESS");
  }
}
