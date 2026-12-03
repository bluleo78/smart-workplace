package com.workplace.issue.export;

import com.workplace.issue.dto.IssueResponse;
import java.util.List;

/**
 * 내보내기 대상 수집 결과(WP-2313).
 *
 * @param rows 목록 순서대로 모은 이슈(최대 {@link IssueExportService#LIMIT} 건)
 * @param truncated 상한 때문에 더 있는 이슈를 담지 못했으면 true
 */
public record IssueExportResult(List<IssueResponse> rows, boolean truncated) {}
