package com.workplace.approval.dto;

import java.util.List;

/** 결재 목록 한 쪽(WP-3190) — page 는 0부터, total 은 함 전체 건수. */
public record ApprovalDocumentPage(
    List<ApprovalDocumentSummary> items, long total, int page, int size) {}
