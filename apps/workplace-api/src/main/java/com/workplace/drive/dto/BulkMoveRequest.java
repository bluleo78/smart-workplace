package com.workplace.drive.dto;

import jakarta.validation.constraints.NotNull;
import java.util.List;

/**
 * 벌크 이동 요청 — 파일/폴더 id 목록을 같은 공간 내 targetFolderId(null=루트)로 이동. expectedSource 가 있으면 모든 항목이 그
 * 폴더(folderId null=루트)에 있을 때만 옮긴다(되돌리기가 그사이 다른 곳으로 옮겨진 항목을 덮지 않게, WP-2522). targetSpaceId 가 있고 경로
 * 공간과 다르면 그 공간의 targetFolderId 로 옮긴다(WP-3316).
 */
// 원소 null 은 400 — 서비스의 long 언박싱에서 NPE(500)가 났다(WP-743).
public record BulkMoveRequest(
    List<@NotNull Long> fileIds,
    List<@NotNull Long> folderIds,
    Long targetFolderId,
    ExpectedSource expectedSource,
    Long targetSpaceId) {

  /** 기대 출발 폴더 — folderId null 은 루트. */
  public record ExpectedSource(Long folderId) {}
}
