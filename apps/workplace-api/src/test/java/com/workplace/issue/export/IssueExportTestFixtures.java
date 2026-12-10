package com.workplace.issue.export;

import com.workplace.global.dto.UserSummary;
import com.workplace.issue.dto.IssueFieldDefResponse;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.issue.dto.IssueTypeSummary;
import com.workplace.issue.dto.ParentRef;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import tools.jackson.databind.json.JsonMapper;

/** 내보내기 단위 테스트용 IssueResponse·필드 정의 조립 도우미. */
final class IssueExportTestFixtures {

  private IssueExportTestFixtures() {}

  static final JsonMapper JSON = JsonMapper.builder().build();

  /** 값이 모두 비어 있는 이슈(WP-number). */
  static IssueResponse issue(int number, String title) {
    return full(number, title, null, null, null, List.of(), null, null, List.of());
  }

  /** 우선순위·마감·생성일·담당자·부모·커스텀 필드 값을 지정한 이슈. */
  static IssueResponse full(
      int number,
      String title,
      String priority,
      LocalDate due,
      Instant created,
      List<UserSummary> assignees,
      ParentRef parent,
      IssueTypeSummary type,
      List<com.workplace.issue.dto.IssueFieldEntry> customFields) {
    return build(
        number,
        title,
        priority,
        due,
        created,
        assignees,
        parent,
        type,
        customFields,
        null,
        null,
        0);
  }

  /** 예상·남은(표시값)·쓴 시간만 정한 이슈(WP-2307). */
  static IssueResponse timed(int number, Integer estimate, Integer remaining, int spent) {
    return build(
        number, "t", null, null, null, List.of(), null, null, List.of(), estimate, remaining,
        spent);
  }

  /** 모든 칸을 받는 조립 — full·timed 가 함께 쓴다. */
  private static IssueResponse build(
      int number,
      String title,
      String priority,
      LocalDate due,
      Instant created,
      List<UserSummary> assignees,
      ParentRef parent,
      IssueTypeSummary type,
      List<com.workplace.issue.dto.IssueFieldEntry> customFields,
      Integer estimate,
      Integer remaining,
      int spent) {
    return new IssueResponse(
        (long) number,
        "WP",
        number,
        title,
        "TODO",
        1L,
        "할 일",
        null,
        priority,
        due,
        null,
        null,
        null,
        null,
        created,
        null,
        null,
        List.of(),
        0,
        type,
        assignees,
        parent,
        0,
        0,
        List.of(),
        List.of(),
        false,
        customFields,
        0,
        List.of(),
        null,
        null,
        null,
        null,
        List.of(),
        List.of(),
        List.of(),
        List.of(),
        null,
        null,
        null,
        null,
        estimate,
        remaining,
        spent);
  }

  static IssueFieldDefResponse def(long id, String name, String type, int position) {
    return new IssueFieldDefResponse(id, 1L, name, type, null, position, 1, null, null);
  }
}
