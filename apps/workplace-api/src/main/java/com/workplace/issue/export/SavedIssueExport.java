package com.workplace.issue.export;

/**
 * 내보내기를 내 드라이브에 저장한 결과(WP-2315) — 웹 대화상자·MCP 도구가 「열기」 링크와 개수·잘림 안내를 만들 때 쓴다.
 *
 * @param path 드라이브 화면 상대 경로(미리보기 열림)
 * @param url 공개 웹 주소가 있으면 절대 주소, 없으면 path 와 같다
 */
public record SavedIssueExport(
    long driveFileId,
    long spaceId,
    long folderId,
    String name,
    String url,
    String path,
    int count,
    boolean truncated) {}
