package com.workplace.drive.dto;

/**
 * 파일·폴더의 지금 위치(WP-3317) — 옮긴 뒤 옛 주소를 지금 위치로 바꾸는 데 쓴다.
 *
 * @param spaceId 지금 있는 드라이브 공간
 * @param folderId 파일이면 파일이 든 폴더(루트면 null), 폴더면 그 폴더 자신
 */
public record DriveLocationResponse(long spaceId, Long folderId) {}
