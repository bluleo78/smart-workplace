package com.workplace.drive.controller;

import com.workplace.drive.dto.CreateFolderRequest;
import com.workplace.drive.dto.DriveFolderPathSegment;
import com.workplace.drive.dto.DriveFolderResponse;
import com.workplace.drive.dto.DriveItemListResponse;
import com.workplace.drive.dto.DriveLocationResponse;
import com.workplace.drive.dto.DriveMoveResult;
import com.workplace.drive.dto.RenameFolderRequest;
import com.workplace.drive.dto.TargetParentRequest;
import com.workplace.drive.service.DriveFolderService;
import com.workplace.drive.service.DriveSpaceTransfers;
import jakarta.validation.Valid;
import java.io.IOException;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 드라이브 폴더/항목 API. */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/drive")
public class DriveFolderController {
  private final DriveFolderService folderService;

  /** 공간을 넘는 이동(WP-3316). */
  private final DriveSpaceTransfers spaceTransfers;

  /** 파일·폴더의 지금 위치(WP-3317) — 옮긴 뒤 옛 주소를 바꾸는 데 쓴다. 둘 중 하나를 주고, 둘 다면 파일 기준. */
  @GetMapping("/locations")
  public ResponseEntity<DriveLocationResponse> location(
      @AuthenticationPrincipal Long callerId,
      @RequestParam(value = "fileId", required = false) Long fileId,
      @RequestParam(value = "folderId", required = false) Long folderId) {
    return ResponseEntity.ok(folderService.location(callerId, fileId, folderId));
  }

  /** 폴더의 조상 경로(루트→대상) — breadcrumb 용. */
  @GetMapping("/folders/{id}/path")
  public ResponseEntity<List<DriveFolderPathSegment>> path(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long folderId) {
    return ResponseEntity.ok(folderService.path(callerId, folderId));
  }

  /**
   * 한 폴더(또는 루트, parentId 미지정)의 하위 폴더+파일 목록. limit 을 주면 폴더 먼저·파일 다음 순서에서 offset 부터 limit 개만(최대 1000)
   * 돌려준다. limit 이 없으면 전체(웹 브라우즈) — offset 만 줘도 페이지 없이 전체다(WP-352).
   */
  @GetMapping("/spaces/{id}/items")
  public ResponseEntity<DriveItemListResponse> items(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long spaceId,
      @RequestParam(value = "parentId", required = false) Long parentId,
      @RequestParam(value = "limit", required = false) Integer limit,
      @RequestParam(value = "offset", required = false) Integer offset) {
    return ResponseEntity.ok(folderService.listItems(callerId, spaceId, parentId, limit, offset));
  }

  @PostMapping("/spaces/{id}/folders")
  public ResponseEntity<DriveFolderResponse> create(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long spaceId,
      @Valid @RequestBody CreateFolderRequest req) {
    return ResponseEntity.status(HttpStatus.CREATED)
        .body(folderService.create(callerId, spaceId, req.parentId(), req.name()));
  }

  /** 폴더 merge 해석 — 같은 이름이 있으면 기존 폴더 반환, 없으면 생성. 폴더 업로드(구조 재생)용. */
  @PostMapping("/spaces/{id}/folders/resolve")
  public ResponseEntity<DriveFolderResponse> resolve(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long spaceId,
      @Valid @RequestBody CreateFolderRequest req) {
    return ResponseEntity.ok(
        folderService.resolveOrCreate(callerId, spaceId, req.parentId(), req.name()));
  }

  @PatchMapping("/folders/{id}")
  public ResponseEntity<DriveFolderResponse> rename(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long folderId,
      @Valid @RequestBody RenameFolderRequest req) {
    return ResponseEntity.ok(folderService.rename(callerId, folderId, req.name()));
  }

  @DeleteMapping("/folders/{id}")
  public ResponseEntity<Void> delete(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long folderId) {
    folderService.delete(callerId, folderId);
    return ResponseEntity.noContent().build();
  }

  /** 이동 — 같은 공간이면 204, 다른 공간(targetSpaceId)이면 200 + 끊긴 공유 링크 수(WP-3316). */
  @PatchMapping("/folders/{id}/move")
  public ResponseEntity<DriveMoveResult> move(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long folderId,
      @RequestBody TargetParentRequest req) {
    Optional<DriveMoveResult> moved =
        spaceTransfers.moveFolder(callerId, folderId, req.targetSpaceId(), req.targetParentId());
    if (moved.isPresent()) {
      return ResponseEntity.ok(moved.get());
    }
    // targetSpaceId 를 줬으면 그사이 다른 공간으로 옮겨진 폴더는 404 다.
    folderService.move(callerId, folderId, req.targetParentId(), true, req.targetSpaceId());
    return ResponseEntity.noContent().build();
  }

  @PostMapping("/folders/{id}/copy")
  public ResponseEntity<DriveFolderResponse> copy(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long folderId,
      @RequestBody TargetParentRequest req)
      throws IOException {
    // 다른 공간(targetSpaceId)이면 공간 간 복사, 아니면 같은 공간 복사(WP-3316).
    Optional<DriveFolderResponse> across =
        spaceTransfers.copyFolder(callerId, folderId, req.targetSpaceId(), req.targetParentId());
    DriveFolderResponse copied =
        across.isPresent()
            ? across.get()
            : folderService.copy(callerId, folderId, req.targetParentId(), req.targetSpaceId());
    return ResponseEntity.status(HttpStatus.CREATED).body(copied);
  }
}
