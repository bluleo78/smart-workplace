package com.workplace.issue.dto;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.time.LocalDate;

/**
 * 작업 기록 고치기 요청(WP-2306) — null 칸은 그대로. 메모는 clearNote 로 지운다. remainingMinutes 를 주면 이슈의 남은 시간을 그 값으로
 * 저장한다(「남은 3h 로 고치기」). 주지 않으면 저장된 남은 값이 있을 때 분이 바뀐 만큼 따라 바뀐다(분이 늘면 줄고 줄면 늘어남, 분이 그대로면 그대로) — 기록
 * 추가·지우기와 같은 규칙.
 */
public record UpdateIssueWorklogRequest(
    LocalDate workDate,
    @Min(value = 1, message = "쓴 시간은 1분 이상이어야 합니다")
        @Max(value = IssueTimeLimits.MAX_WORKLOG_MINUTES, message = "한 기록은 7일(10080분)을 넘을 수 없습니다")
        Integer minutes,
    @Size(max = CreateIssueWorklogRequest.NOTE_MAX, message = "메모는 2000자까지 쓸 수 있습니다") String note,
    Boolean clearNote,
    @PositiveOrZero(message = "남은 시간은 0 이상이어야 합니다")
        @Max(value = IssueTimeLimits.MAX_ESTIMATE_MINUTES, message = "남은 시간은 9999시간 이하여야 합니다")
        Integer remainingMinutes) {}
