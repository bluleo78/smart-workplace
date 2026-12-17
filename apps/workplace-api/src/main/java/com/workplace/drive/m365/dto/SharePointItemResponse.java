package com.workplace.drive.m365.dto;

import java.util.List;

/** 항목 한 개 조회 응답(WP-2991) — 항목 메타와 경로. */
public record SharePointItemResponse(
    String driveId, long accountId, SharePointItem item, List<PathSegment> path) {}
