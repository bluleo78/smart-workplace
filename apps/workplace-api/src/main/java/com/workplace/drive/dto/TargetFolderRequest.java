package com.workplace.drive.dto;

/**
 * 파일 이동/복사 대상 폴더. targetFolderId null = 공간 루트. targetSpaceId 가 없으면(null) 지금 공간 안에서 처리한다 — 다른 공간이면 그
 * 공간의 폴더(또는 루트)로 옮기거나 복사한다(WP-3316).
 */
public record TargetFolderRequest(Long targetFolderId, Long targetSpaceId) {}
