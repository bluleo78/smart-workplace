package com.workplace.issue.export;

import com.fasterxml.jackson.annotation.JsonInclude;

/**
 * 내보내기를 내 드라이브에 저장한 결과(WP-2315) — 웹 대화상자·MCP 도구가 「열기」 링크와 개수·잘림 안내를 만들 때 쓴다.
 *
 * @param path 드라이브 화면 상대 경로(미리보기 열림)
 * @param url 공개 웹 주소(workplace.public-base-url)가 있을 때만 절대 주소, 없으면 null 이라 JSON 에서 빠진다 — 웹은 path 를
 *     쓴다
 */
public record SavedIssueExport(
    long driveFileId,
    long spaceId,
    long folderId,
    String name,
    @JsonInclude(JsonInclude.Include.NON_NULL) String url,
    String path,
    int count,
    boolean truncated) {}
