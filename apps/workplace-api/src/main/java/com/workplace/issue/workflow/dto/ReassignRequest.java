package com.workplace.issue.workflow.dto;

import com.workplace.issue.dto.IssueTextLimits;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;

/**
 * 진행 중 노드의 담당 바꾸기 요청(WP-2242).
 *
 * <p>expectedRevision 은 필수다 — 남이 이미 바꾼 실행에 담당 변경이 겹치지 않게(이동·조치와 같은 규칙). 빈 담당 목록은 형식 오류(400)가 아니라
 * 서비스가 422 로 거절한다(「비울 수 없다」는 업무 규칙이라 다른 담당 거절과 같은 계약으로 알린다).
 *
 * @param nodeKey 요청자가 본 지금 노드 — 지금 노드가 아니면 409 STALE
 * @param expectedRevision 요청자가 본 실행 revision
 * @param assigneeIds 새 담당(그 노드 후보 안에서) — 이슈 담당과는 무관하다
 * @param comment 남길 말 — 있으면 이슈 댓글 「[담당 변경] …」 뒤에 붙는다(상한은 댓글과 같다)
 */
public record ReassignRequest(
    @NotBlank String nodeKey,
    @NotNull Integer expectedRevision,
    @NotNull List<Long> assigneeIds,
    @StorableText @Size(max = IssueTextLimits.BODY_MAX) String comment) {}
