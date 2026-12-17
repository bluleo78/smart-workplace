package com.workplace.messaging.dto;

import com.workplace.global.time.SupportedDateTime;
import com.workplace.global.util.Texts;
import com.workplace.global.validation.ShowAs;
import com.workplace.issue.dto.IssuePriorities;
import com.workplace.issue.dto.IssueTextLimits;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;
import java.util.List;

/**
 * AI 가 채널에 올리는 쓰기 행동 제안 요청(내부 on-behalf). actionType: "CREATE_ISSUE" 또는 "calendar.create_event".
 * proposedByUserId = 위임자(트리거 actor) — 승인 권한자. parentMessageId = 스레드 미러(인라인이면 null).
 *
 * <p>이슈 전용: body·priority·projectKey. 일정 전용:
 * startsAt·endsAt·allDay·location·reminderMinutes·recurrenceRule·conflicts·attendeeUserIds·showAs.
 * title 은 두 actionType 공용(필수). attendeeUserIds 는 ai-agent 가 username 을 해석한 초대 참석자 id(#852) — 서버가
 * 테넌트 구성원인지 다시 검증한다.
 */
public record CreateProposalRequest(
    // WP-726: 처리할 수 있는 두 종류만 — 임의 값(DELETE_ALL 등)이 이슈 생성 제안으로 저장·승인됐다.
    @NotBlank
        @Pattern(
            regexp = "CREATE_ISSUE|calendar\\.create_event",
            message = "제안 종류는 CREATE_ISSUE 또는 calendar.create_event 만 쓸 수 있습니다")
        String actionType,
    @NotBlank @Size(max = 200) String title,
    // --- 이슈 전용(CREATE_ISSUE) ---
    @Size(max = IssueTextLimits.BODY_MAX) String body,
    @Pattern(regexp = IssuePriorities.REGEX) String priority,
    String projectKey,
    @NotNull Long proposedByUserId,
    Long parentMessageId,
    // --- 일정 전용(calendar.create_event) ---
    @SupportedDateTime OffsetDateTime startsAt,
    @SupportedDateTime OffsetDateTime endsAt,
    Boolean allDay,
    @Size(max = 200) String location,
    // 일정 만들기와 같은 4주 상한 — 승인하면 이 값으로 일정이 만들어진다(WP-799).
    @Min(0) @Max(value = 40320, message = "리마인더는 일정 4주 전까지만 설정할 수 있습니다") Integer reminderMinutes,
    @Size(max = 500) String recurrenceRule,
    List<EventConflictDto> conflicts,
    List<Long> attendeeUserIds,
    // WP-2928: 표시 형식 — 승인하면 이 값으로 일정이 만들어진다. 없으면 기본(busy).
    @Pattern(regexp = ShowAs.PATTERN, message = ShowAs.MESSAGE) String showAs) {

  /** WP-2966: 반복 규칙의 앞뒤 공백을 떼고 공백뿐이면 null(반복 없음) — 제안 payload 와 사전검증이 같은 정리된 값을 쓰게 한다. */
  public CreateProposalRequest {
    recurrenceRule = Texts.stripToNull(recurrenceRule);
  }

  /** 표시 형식 없이 만드는 생성자(WP-2928) — showAs 를 모르는 기존 호출자(테스트 등)용. showAs=null 이라 승인 시 기본(busy)이다. */
  public CreateProposalRequest(
      String actionType,
      String title,
      String body,
      String priority,
      String projectKey,
      Long proposedByUserId,
      Long parentMessageId,
      OffsetDateTime startsAt,
      OffsetDateTime endsAt,
      Boolean allDay,
      String location,
      Integer reminderMinutes,
      String recurrenceRule,
      List<EventConflictDto> conflicts,
      List<Long> attendeeUserIds) {
    this(
        actionType,
        title,
        body,
        priority,
        projectKey,
        proposedByUserId,
        parentMessageId,
        startsAt,
        endsAt,
        allDay,
        location,
        reminderMinutes,
        recurrenceRule,
        conflicts,
        attendeeUserIds,
        null);
  }
}
