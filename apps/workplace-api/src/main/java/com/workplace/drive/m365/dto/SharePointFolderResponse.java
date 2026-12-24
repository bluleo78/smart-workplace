package com.workplace.drive.m365.dto;

import java.util.List;

/**
 * 폴더 목록 응답(WP-2991). 실제로 쓴 {@code accountId} 를 함께 돌려줘 accountId 없이 연 경우에도 웹이 이후 호출에 같은 계정을 쓰게 한다.
 *
 * @param oneDrive 연 드라이브가 OneDrive 면 true(SharePoint 라이브러리면 false) — 웹이 화면 문구를 고른다(WP-3354)
 * @param folder 연 폴더(루트면 라이브러리 루트)
 * @param path 루트를 뺀 조상 → 현재 폴더 순서(루트면 빈 목록)
 * @param truncated 항목 상한(1000)에 걸려 목록이 잘렸으면 true
 */
public record SharePointFolderResponse(
    String driveId,
    long accountId,
    boolean oneDrive,
    SharePointItem folder,
    List<PathSegment> path,
    List<SharePointItem> items,
    boolean truncated) {}
