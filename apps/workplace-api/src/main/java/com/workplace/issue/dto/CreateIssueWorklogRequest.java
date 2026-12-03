package com.workplace.issue.dto;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.time.LocalDate;

/**
 * 작업 기록 남기기 요청(WP-2306). minutes 는 1 ~ {@link IssueTimeLimits#MAX_WORKLOG_MINUTES}(한 기록 최대 7일).
 * remainingMinutes 를 주면 이슈의 남은 시간을 그 값으로 저장하고, 없으면 저장된 남은 값이 있을 때만 이번 분만큼 줄인다.
 */
public record CreateIssueWorklogRequest(
    @NotNull(message = "일한 날짜를 골라 주세요") LocalDate workDate,
    @NotNull(message = "쓴 시간을 입력해 주세요")
        @Min(value = 1, message = "쓴 시간은 1분 이상이어야 합니다")
        @Max(value = IssueTimeLimits.MAX_WORKLOG_MINUTES, message = "한 기록은 7일(10080분)을 넘을 수 없습니다")
        Integer minutes,
    @Size(max = CreateIssueWorklogRequest.NOTE_MAX, message = "메모는 2000자까지 쓸 수 있습니다") String note,
    @PositiveOrZero(message = "남은 시간은 0 이상이어야 합니다")
        @Max(value = IssueTimeLimits.MAX_ESTIMATE_MINUTES, message = "남은 시간은 9999시간 이하여야 합니다")
        Integer remainingMinutes) {

  /** 메모 최대 길이. */
  public static final int NOTE_MAX = 2000;
}
