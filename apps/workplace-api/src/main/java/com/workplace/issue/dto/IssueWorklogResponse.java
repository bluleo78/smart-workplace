package com.workplace.issue.dto;

import com.workplace.global.dto.UserSummary;
import java.time.Instant;
import java.time.LocalDate;

/**
 * 이슈 작업 기록 한 줄(WP-2306) — 누가(author) 어느 날(workDate) 몇 분(minutes) 일했는지와 메모. canEdit·canDelete 는 조회자
 * 기준 플래그로, 서버 가드(고치기 = 남긴 사람, 지우기 = 남긴 사람 또는 프로젝트 관리자)와 같은 판정이다.
 */
public record IssueWorklogResponse(
    long id,
    UserSummary author,
    LocalDate workDate,
    int minutes,
    String note,
    Instant createdAt,
    boolean canEdit,
    boolean canDelete) {}
