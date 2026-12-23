package com.workplace.drive.controller;

import com.workplace.drive.domain.DriveFileAction;
import com.workplace.drive.dto.CreateTextFileRequest;
import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.DriveFileVersionResponse;
import com.workplace.drive.dto.DriveMoveResult;
import com.workplace.drive.dto.FileSummaryResponse;
import com.workplace.drive.dto.RenameFileRequest;
import com.workplace.drive.dto.TargetFolderRequest;
import com.workplace.drive.dto.UpdateTextFileRequest;
import com.workplace.drive.service.DriveFileActivityRecorder;
import com.workplace.drive.service.DriveFileService;
import com.workplace.drive.service.DriveSpaceTransfers;
import com.workplace.drive.service.DriveStagedUpload;
import com.workplace.file.service.FileUploadService.FileContentResult;
import com.workplace.file.service.FileUploadService.ThumbnailLookup;
import com.workplace.file.service.UploadSource;
import com.workplace.fileai.controller.ViewImageResponses;
import com.workplace.fileai.dto.ExtractedTextSlice;
import com.workplace.fileai.security.FileSecurityCheckService;
import com.workplace.fileai.security.dto.SecurityCheckView;
import com.workplace.fileai.service.AttachmentViewService;
import com.workplace.filepreview.PreviewResponses;
import com.workplace.filepreview.service.FilePreviewService;
import com.workplace.global.util.SafeFileNames;
import jakarta.validation.Valid;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.core.io.Resource;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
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
import org.springframework.web.multipart.MultipartFile;

/** 드라이브 파일 업로드/다운로드/이름 변경/삭제 API. */
@RestController
@RequiredArgsConstructor
@RequestMapping("/api/v1/drive")
public class DriveFileController {
  private final DriveFileService fileService;

  /** 공간을 넘는 이동(WP-3316). */
  private final DriveSpaceTransfers spaceTransfers;

  /** blob 먼저 쓰기(WP-1519). */
  private final DriveStagedUpload stagedUpload;

  private final AttachmentViewService attachmentView;

  private final FilePreviewService previewService;

  private final FileSecurityCheckService securityChecks;

  /** 「최근」 기록(WP-1699) — 서비스 호출이 성공한 뒤 컨트롤러에서 부른다(트랜잭션 밖이라 바로 쓴다). */
  private final DriveFileActivityRecorder activity;

  @PostMapping(value = "/spaces/{id}/files", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
  public ResponseEntity<DriveFileResponse> upload(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long spaceId,
      @RequestParam(value = "folderId", required = false) Long folderId,
      @RequestParam("file") MultipartFile file)
      throws IOException {
    // 권한·폴더 사전 검사 뒤 blob 을 먼저 쓰고(트랜잭션·테넌트 잠금 밖) 저장 핵심을 부른다(WP-1519) — 1GB 동영상 복사 동안 잠금을 쥐지 않게.
    fileService.validateUploadTarget(callerId, spaceId, folderId);
    // WP-2704: 이름 "."·".." 는 blob 을 다 써 두기 전에 400 으로 거절한다(저장 핵심도 같은 검사를 하지만 그때는 이미 바이트를 받은 뒤다).
    SafeFileNames.requireNotReserved(file.getOriginalFilename(), "파일");
    DriveFileResponse saved =
        stagedUpload.run(
            UploadSource.of(file),
            staged -> fileService.upload(callerId, spaceId, folderId, staged));
    activity.recordSaved(callerId, saved);
    return ResponseEntity.status(HttpStatus.CREATED).body(saved);
  }

  /**
   * 텍스트로 파일 만들기(WP-369) — 본문의 content 를 UTF-8 파일로 저장한다(EDITOR 이상). 같은 이름이 있으면 새 버전. 201 + 업로드와 같은
   * DriveFileResponse.
   */
  @PostMapping("/spaces/{id}/files/text")
  public ResponseEntity<DriveFileResponse> createText(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long spaceId,
      @Valid @RequestBody CreateTextFileRequest req)
      throws IOException {
    DriveFileResponse saved =
        fileService.createTextFile(
            callerId, spaceId, req.folderId(), req.name(), req.content(), req.mimeType());
    activity.recordSaved(callerId, saved);
    return ResponseEntity.status(HttpStatus.CREATED).body(saved);
  }

  /**
   * 기존 파일을 텍스트 내용으로 갱신(WP-369) — 그 파일에 새 버전을 더한다(EDITOR 이상, 이름·폴더는 그대로). 텍스트 계열이 아닌 파일은 409. 200 +
   * versionCount 가 늘어난 DriveFileResponse(롤백과 같이 기존 자원 갱신이라 200).
   */
  @PostMapping("/files/{id}/text")
  public ResponseEntity<DriveFileResponse> updateText(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long driveFileId,
      @Valid @RequestBody UpdateTextFileRequest req)
      throws IOException {
    DriveFileResponse saved =
        fileService.updateTextFile(callerId, driveFileId, req.content(), req.mimeType());
    activity.recordSaved(callerId, saved);
    return ResponseEntity.ok(saved);
  }

  @GetMapping("/files/{id}/download")
  public ResponseEntity<Resource> download(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long driveFileId)
      throws IOException {
    FileContentResult c = fileService.download(callerId, driveFileId);
    activity.record(callerId, driveFileId, DriveFileAction.OPEN);
    HttpHeaders headers = new HttpHeaders();
    headers.setContentType(MediaType.parseMediaType(c.mimeType()));
    headers.setContentDisposition(
        ContentDisposition.attachment().filename(c.originalName(), StandardCharsets.UTF_8).build());
    headers.setContentLength(c.size());
    return ResponseEntity.ok().headers(headers).body(c.resource());
  }

  /**
   * 인라인 미리보기 — download 와 동일 콘텐츠를 inline disposition 으로 서빙.
   *
   * <p>WP-1323: AI 가 내용으로 만든 html·svg 도 저장 MIME 그대로 내주므로, 공개 링크 원본({@code
   * PublicDriveShareController})과 같게 {@code Content-Security-Policy: sandbox} 를 붙인다 — 직접 열어도 고유 출처
   * 없는 샌드박스라 이 출처의 스크립트로 돌지 않는다. 웹 뷰어는 blob 으로 받아 쓰므로 영향이 없다. nosniff 는 SecurityConfig 가 전역으로 붙인다.
   */
  @GetMapping("/files/{id}/content")
  public ResponseEntity<Resource> content(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long driveFileId)
      throws IOException {
    FileContentResult c = fileService.download(callerId, driveFileId);
    activity.record(callerId, driveFileId, DriveFileAction.OPEN);
    HttpHeaders headers = new HttpHeaders();
    headers.setContentType(MediaType.parseMediaType(c.mimeType()));
    headers.setContentDisposition(
        ContentDisposition.inline().filename(c.originalName(), StandardCharsets.UTF_8).build());
    headers.setContentLength(c.size());
    headers.set("Content-Security-Policy", "sandbox");
    return ResponseEntity.ok().headers(headers).body(c.resource());
  }

  /** 곧 만들어질 썸네일을 다시 물을 간격(초) — 재시도 스케줄러가 1분마다 돌므로 그 절반이면 만들어진 뒤 늦지 않게 보인다. */
  private static final String THUMBNAIL_RETRY_AFTER_SECONDS = "30";

  /** 썸네일 — 없으면 404(프론트가 아이콘으로 폴백). 곧 만들어질 것이면 Retry-After 를 실어 프론트가 그동안만 다시 묻게 한다(WP-3262). */
  @GetMapping("/files/{id}/thumbnail")
  public ResponseEntity<Resource> thumbnail(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long driveFileId)
      throws IOException {
    ThumbnailLookup found = fileService.thumbnail(callerId, driveFileId);
    if (found.content().isEmpty()) {
      return found.pending()
          ? ResponseEntity.notFound()
              .header(HttpHeaders.RETRY_AFTER, THUMBNAIL_RETRY_AFTER_SECONDS)
              .build()
          : ResponseEntity.notFound().build();
    }
    FileContentResult c = found.content().get();
    HttpHeaders headers = new HttpHeaders();
    headers.setContentType(MediaType.IMAGE_PNG);
    headers.setContentLength(c.size());
    return ResponseEntity.ok().headers(headers).body(c.resource());
  }

  @DeleteMapping("/files/{id}")
  public ResponseEntity<Void> delete(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long driveFileId) {
    fileService.delete(callerId, driveFileId);
    return ResponseEntity.noContent().build();
  }

  /** 파일 이름 변경(WP-335) — 같은 폴더 동명 활성 파일이 있으면 409. */
  @PatchMapping("/files/{id}")
  public ResponseEntity<DriveFileResponse> rename(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long driveFileId,
      @Valid @RequestBody RenameFileRequest req) {
    return ResponseEntity.ok(fileService.rename(callerId, driveFileId, req.name()));
  }

  /** 이동 — 같은 공간이면 204, 다른 공간(targetSpaceId)이면 200 + 끊긴 공유 링크 수(WP-3316). */
  @PatchMapping("/files/{id}/move")
  public ResponseEntity<DriveMoveResult> move(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long driveFileId,
      @RequestBody TargetFolderRequest req) {
    Optional<DriveMoveResult> moved =
        spaceTransfers.moveFile(callerId, driveFileId, req.targetSpaceId(), req.targetFolderId());
    if (moved.isPresent()) {
      return ResponseEntity.ok(moved.get());
    }
    // targetSpaceId 를 줬으면 그사이 다른 공간으로 옮겨진 파일은 404 다.
    fileService.move(callerId, driveFileId, req.targetFolderId(), true, req.targetSpaceId());
    return ResponseEntity.noContent().build();
  }

  /** 파일 콘텐츠 요약(#526) — 파이프라인이 저장한 요약·상태 조회. download 와 동일 게이트. */
  @GetMapping("/files/{id}/summary")
  public ResponseEntity<FileSummaryResponse> summary(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long driveFileId) {
    return ResponseEntity.ok(fileService.fileSummary(callerId, driveFileId));
  }

  /**
   * 파일 추출 텍스트 구간 읽기(WP-346) — 이슈 첨부 /text 와 같은 요청·응답 형식. 에이전트가 PDF·오피스 파일을 글자로 나눠 읽는다. limit 상한
   * 32,000자(초과분은 클램프). download 와 동일 게이트. 텍스트 파일(md·txt·csv·json·html·코드 등)은 추출본이 아니라 원본을 주고, 원본을
   * 읽을 수 없을 때만 추출 텍스트로 떨어진다(WP-1338·WP-1339).
   */
  @GetMapping("/files/{id}/text")
  public ResponseEntity<ExtractedTextSlice> readText(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long driveFileId,
      @RequestParam(defaultValue = "0") int offset,
      @RequestParam(defaultValue = "32000") int limit)
      throws IOException {
    ExtractedTextSlice slice = fileService.readText(callerId, driveFileId, offset, limit);
    // 긴 파일은 offset 을 올려 가며 여러 번 읽는다(AI·MCP). 첫 조각(offset 0)만 연 것으로 보아 조각마다 쓰기가 나가지 않게 한다.
    if (offset == 0) {
      activity.record(callerId, driveFileId, DriveFileAction.OPEN);
    }
    return ResponseEntity.ok(slice);
  }

  /** 첨부를 모델 입력용 이미지로 보여 준다(WP-250) — 규칙·권한·트랜잭션(R5)은 {@link AttachmentViewService} 참조. */
  @GetMapping("/files/{id}/view")
  public ResponseEntity<byte[]> view(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long driveFileId,
      @RequestParam(required = false) Integer page) {
    long fileId = fileService.resolveViewFileId(callerId, driveFileId);
    // 권한 판정(resolveViewFileId)을 통과했으면 연 것으로 본다. 이미지 변환 결과와는 무관하다.
    // 문서를 쪽 단위로 넘겨 보면 쪽마다 쓰기가 나가지 않게, 첫 쪽(page 없음·1)만 기록한다(/text 의 offset 0 규칙과 같다).
    if (page == null || page <= 1) {
      activity.record(callerId, driveFileId, DriveFileAction.OPEN);
    }
    return ViewImageResponses.of(attachmentView.view(fileId, page));
  }

  /**
   * 문서 미리보기(서버 변환 PDF, WP-431) — HWP·HWPX·PPTX·PPT·DOC·DOCX(WP-1457) 를 원래 모양 그대로 보여 준다. 권한은 /view 와
   * 같은 가드(VIEWER 이상, 비멤버는 존재 은닉 404)를 거친 현재 버전 core file.id 로 판정한다.
   *
   * <p>응답 계약(200·202·422·404 NOT_APPLICABLE, ETag·304)은 {@link PreviewResponses} 가 맡는다. ETag 는
   * {@code "<core file id>-<엔진 버전>-<PDF 수정 시각>"} — 원본 새 버전이면 drive 파일 id 가 같아도 달라진다. 휴지통·권한 없음·원본
   * 유실은 예외 봉투의 다른 404 다.
   *
   * @param start 시도의 첫 요청(뷰어 열기·[다시 시도])이면 true — 이때만 실패 행을 다시 선점한다. 폴링은 생략
   */
  @GetMapping("/files/{id}/preview")
  public ResponseEntity<?> preview(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long driveFileId,
      @RequestParam(defaultValue = "false") boolean start) {
    long fileId = fileService.resolveViewFileId(callerId, driveFileId);
    // 변환 중에는 뷰어가 폴링으로 다시 부른다 — 시도의 첫 요청(start=true: 뷰어 열기·다시 시도)만 연 것으로 기록한다.
    // 응답 코드(202·422 등)와 무관하게 권한 통과 시 기록한다.
    if (start) {
      activity.record(callerId, driveFileId, DriveFileAction.OPEN);
    }
    return PreviewResponses.of(previewService.open(fileId, start));
  }

  /** 버전 이력 목록(#79). */
  @GetMapping("/files/{id}/versions")
  public ResponseEntity<java.util.List<DriveFileVersionResponse>> versions(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long driveFileId) {
    return ResponseEntity.ok(fileService.listVersions(callerId, driveFileId));
  }

  /** 특정 버전 다운로드(#79). */
  @GetMapping("/files/{id}/versions/{versionNo}/download")
  public ResponseEntity<Resource> downloadVersion(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long driveFileId,
      @PathVariable("versionNo") int versionNo)
      throws IOException {
    FileContentResult c = fileService.downloadVersion(callerId, driveFileId, versionNo);
    activity.record(callerId, driveFileId, DriveFileAction.OPEN);
    HttpHeaders headers = new HttpHeaders();
    headers.setContentType(MediaType.parseMediaType(c.mimeType()));
    headers.setContentDisposition(
        ContentDisposition.attachment().filename(c.originalName(), StandardCharsets.UTF_8).build());
    headers.setContentLength(c.size());
    return ResponseEntity.ok().headers(headers).body(c.resource());
  }

  /** 특정 버전으로 롤백(#79) — 새 버전 생성. */
  @PostMapping("/files/{id}/versions/{versionNo}/rollback")
  public ResponseEntity<DriveFileResponse> rollback(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long driveFileId,
      @PathVariable("versionNo") int versionNo)
      throws IOException {
    DriveFileResponse saved = fileService.rollback(callerId, driveFileId, versionNo);
    activity.record(callerId, saved.id(), DriveFileAction.NEW_VERSION);
    return ResponseEntity.ok(saved);
  }

  @PostMapping("/files/{id}/copy")
  public ResponseEntity<DriveFileResponse> copy(
      @AuthenticationPrincipal Long callerId,
      @PathVariable("id") long driveFileId,
      @RequestBody TargetFolderRequest req)
      throws IOException {
    // 다른 공간(targetSpaceId)이면 공간 간 복사, 아니면 같은 공간 복사(WP-3316).
    Optional<DriveFileResponse> across =
        spaceTransfers.copyFile(callerId, driveFileId, req.targetSpaceId(), req.targetFolderId());
    DriveFileResponse copied =
        across.isPresent()
            ? across.get()
            : fileService.copy(callerId, driveFileId, req.targetFolderId(), req.targetSpaceId());
    // 복사본은 내가 올린 것으로 본다 — 같은 이름 파일에 새 판으로 흡수됐으면 새 버전으로(업로드와 같은 규칙, WP-1699 리뷰).
    activity.recordSaved(callerId, copied);
    return ResponseEntity.status(HttpStatus.CREATED).body(copied);
  }

  /**
   * HTML 보안 점검 상태(WP-1262) — /content 와 같은 보기 가드(없는·휴지통 404, VIEWER 미만 403)로 현재 버전 file id 를 푼다.
   */
  @GetMapping("/files/{id}/security-check")
  public SecurityCheckView securityCheck(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long driveFileId) {
    return securityChecks.view(fileService.resolveViewFileId(callerId, driveFileId));
  }

  /** HTML 보안 점검 요청(WP-1262) — 가드는 조회와 같다. */
  @PostMapping("/files/{id}/security-check")
  public SecurityCheckView requestSecurityCheck(
      @AuthenticationPrincipal Long callerId, @PathVariable("id") long driveFileId) {
    return securityChecks.request(fileService.resolveViewFileId(callerId, driveFileId));
  }
}
