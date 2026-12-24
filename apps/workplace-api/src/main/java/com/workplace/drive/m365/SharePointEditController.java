package com.workplace.drive.m365;

import com.workplace.drive.m365.dto.SharePointCopyRequest;
import com.workplace.drive.m365.dto.SharePointCopyResponse;
import com.workplace.drive.m365.dto.SharePointFolderCreateRequest;
import com.workplace.drive.m365.dto.SharePointItem;
import com.workplace.drive.m365.dto.SharePointMoveRequest;
import com.workplace.drive.m365.dto.SharePointRenameRequest;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** SharePoint 라이브러리 정리 API — 새 폴더·이름 변경·삭제(WP-3356)·이동·복사(WP-3357). */
@RestController
@RequestMapping("/api/v1/drive/m365/drives/{driveId}")
@RequiredArgsConstructor
class SharePointEditController {

  private final SharePointEditService edits;

  /** 새 폴더. */
  @PostMapping("/folders")
  @ResponseStatus(HttpStatus.CREATED)
  public SharePointItem createFolder(
      @AuthenticationPrincipal Long callerId,
      @PathVariable String driveId,
      @Valid @RequestBody SharePointFolderCreateRequest req) {
    return edits.create(callerId, driveId, req);
  }

  /** 이름 변경. */
  @PatchMapping("/items/{itemId}")
  public SharePointItem rename(
      @AuthenticationPrincipal Long callerId,
      @PathVariable String driveId,
      @PathVariable String itemId,
      @Valid @RequestBody SharePointRenameRequest req) {
    return edits.rename(callerId, driveId, itemId, req);
  }

  /** 같은 라이브러리 안에서 이동. */
  @PostMapping("/items/{itemId}/move")
  public SharePointItem move(
      @AuthenticationPrincipal Long callerId,
      @PathVariable String driveId,
      @PathVariable String itemId,
      @Valid @RequestBody SharePointMoveRequest req) {
    return edits.move(callerId, driveId, itemId, req);
  }

  /** 복사 접수 — 다른 라이브러리·OneDrive 로도 된다. 결과는 {@link SharePointCopyController} 에 토큰으로 묻는다. */
  @PostMapping("/items/{itemId}/copy")
  @ResponseStatus(HttpStatus.ACCEPTED)
  public SharePointCopyResponse copy(
      @AuthenticationPrincipal Long callerId,
      @PathVariable String driveId,
      @PathVariable String itemId,
      @Valid @RequestBody SharePointCopyRequest req) {
    return new SharePointCopyResponse(edits.copy(callerId, driveId, itemId, req));
  }

  /** 삭제. */
  @DeleteMapping("/items/{itemId}")
  @ResponseStatus(HttpStatus.NO_CONTENT)
  public void delete(
      @AuthenticationPrincipal Long callerId,
      @PathVariable String driveId,
      @PathVariable String itemId,
      @RequestParam long accountId) {
    edits.delete(callerId, driveId, itemId, accountId);
  }
}
