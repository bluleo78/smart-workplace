package com.workplace.drive.service;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_UPLOAD_SESSION;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.drive.dto.CreateUploadLinkRequest;
import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.StartUploadSessionRequest;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.exception.DriveTransferLinkForbiddenException;
import com.workplace.drive.repository.DriveTransferLinkRepository.TransferLinkRow;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.BoundedBody;
import java.io.ByteArrayInputStream;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 폴더가 다른 공간으로 옮겨진 뒤의 업로드 완료(WP-3316) — 업로드 세션·업로드 링크는 폴더를 따라가고, 권한은 폴더가 지금 있는 공간으로 본다. 이동은 세션·링크 행의
 * space_id 도 바꾸지만 잠긴 행은 건너뛰므로(SKIP LOCKED), 여기서는 옛 space_id 를 가진 상태를 만들어 확인한다.
 */
class DriveSpaceTransferUploadTest extends DriveSpaceTransferTestSupport {

  @Autowired DriveUploadSessionService sessions;
  @Autowired DriveTransferLinkService links;

  @Test
  void sessionCompletesIntoMovedFolder() throws Exception {
    long mover = member("EDITOR", "EDITOR");
    long d = folder(source, null, "D");
    UUID id = session(mover, d);
    moveFolderLeavingStaleSession(d, id);

    DriveFileResponse saved = complete(mover, id);

    assertThat(filePlace(saved.id())).isEqualTo(new Place(target, d));
  }

  @Test
  void sessionRejectedWithoutTargetPermission() throws Exception {
    long mover = member("EDITOR", "VIEWER");
    long d = folder(source, null, "D");
    UUID id = session(mover, d);
    moveFolderLeavingStaleSession(d, id);

    assertThatThrownBy(() -> complete(mover, id)).isInstanceOf(DriveForbiddenException.class);
    assertThat(filesIn(d)).isEmpty();

    // 거절은 세션과 받은 바이트를 남긴다 — 권한을 받으면 이어서 완료된다.
    spaceService.removeMember(owner, target, mover);
    spaceService.addMember(owner, target, mover, "EDITOR");
    assertThat(filePlace(complete(mover, id).id())).isEqualTo(new Place(target, d));
  }

  /** 옮겨 간 공간의 구성원이 아니면 폴더가 보이지 않으므로 없는 폴더와 같은 응답(공간 오류가 아니다). */
  @Test
  void sessionForFolderMovedOutOfSightIsFolderNotFound() throws Exception {
    long mover = member("EDITOR", null);
    long d = folder(source, null, "D");
    UUID id = session(mover, d);
    moveFolderLeavingStaleSession(d, id);

    assertThatThrownBy(() -> complete(mover, id)).isInstanceOf(DriveFolderNotFoundException.class);
    assertThat(filesIn(d)).isEmpty();
  }

  /** 보통의 이동은 세션 행의 space_id 도 대상으로 바꾼다 — 그때도 없는 폴더와 같은 응답이어야 한다. */
  @Test
  void sessionForFolderMovedNormallyOutOfSightIsFolderNotFound() throws Exception {
    long mover = member("EDITOR", null);
    long d = folder(source, null, "D");
    UUID id = session(mover, d);
    transfers.moveFolder(owner, d, target, null);

    assertThatThrownBy(() -> complete(mover, id)).isInstanceOf(DriveFolderNotFoundException.class);
    assertThat(filesIn(d)).isEmpty();
  }

  @Test
  void folderUploadLinkFollowsFolder() throws Exception {
    long mover = member("EDITOR", "EDITOR");
    long d = folder(source, null, "D");
    TransferLinkRow link = consumedLink(mover, d);
    transfers.moveFolder(owner, d, target, null);

    links.requireIssuerCanUpload(link);
    DriveFileResponse saved = upload(link);

    assertThat(filePlace(saved.id())).isEqualTo(new Place(target, d));
    // 사용 감사의 공간은 실제로 저장된 공간
    assertThat(linkUseAudit(mover)).contains("\"spaceId\": " + target);
  }

  /** 파일 지정 업로드·다운로드 링크를 소비한 뒤 파일이 옮겨지면, 사용 감사에는 파일이 지금 있는 공간이 남는다. */
  @Test
  void fileLinkAuditUsesCurrentSpace() throws Exception {
    long uploader = member("EDITOR", "EDITOR");
    long downloader = member("EDITOR", "EDITOR");
    long f = file(source, null, "a.txt");
    TransferLinkRow up =
        consumed(
            links.issueFileUploadLink(uploader, f).url(), DriveTransferLinkService.KIND_UPLOAD);
    TransferLinkRow down =
        consumed(
            links.issueDownloadLink(downloader, f).url(), DriveTransferLinkService.KIND_DOWNLOAD);
    transfers.moveFile(owner, f, target, null).orElseThrow();

    upload(up);
    links.openDownloadAsIssuer(down, null, null);

    assertThat(linkUseAudit(uploader)).contains("\"spaceId\": " + target);
    assertThat(linkUseAudit(downloader)).contains("\"spaceId\": " + target);
  }

  @Test
  void folderUploadLinkRejectedWithoutTargetPermission() throws Exception {
    long mover = member("EDITOR", "VIEWER");
    long d = folder(source, null, "D");
    TransferLinkRow link = consumedLink(mover, d);
    transfers.moveFolder(owner, d, target, null);

    assertThatThrownBy(() -> links.requireIssuerCanUpload(link))
        .isInstanceOf(DriveTransferLinkForbiddenException.class);
    // 재확인 뒤에 옮겨지는 경우를 위해 저장 단계도 스스로 거절해야 한다.
    assertThatThrownBy(() -> upload(link)).isInstanceOf(DriveTransferLinkForbiddenException.class);
    assertThat(filesIn(d)).isEmpty();
  }

  /** 원본·대상 공간 역할을 가진 구성원(null = 구성원 아님). */
  private long member(String sourceRole, String targetRole) {
    long id = user();
    spaceService.addMember(owner, source, id, sourceRole);
    if (targetRole != null) {
      spaceService.addMember(owner, target, id, targetRole);
    }
    return id;
  }

  /** 다 받았고 완료만 남은 세션. */
  private UUID session(long userId, long folderId) {
    UUID id =
        UUID.fromString(
            sessions
                .start(userId, source, new StartUploadSessionRequest(folderId, "s.txt", null, 1L))
                .id());
    sessions.receiveChunk(userId, id, 0, 1, new ByteArrayInputStream(new byte[] {'x'}));
    return id;
  }

  /** 폴더를 옮기되 세션 행은 옛 공간에 남긴다 — 조각 받기가 행을 잠근 사이 이동이 그 행을 건너뛴 결과와 같다. */
  private void moveFolderLeavingStaleSession(long folderId, UUID sessionId) {
    transfers.moveFolder(owner, folderId, target, null);
    callInTenant(
        1L,
        () ->
            baseDsl
                .update(DRIVE_UPLOAD_SESSION)
                .set(DRIVE_UPLOAD_SESSION.SPACE_ID, source)
                .where(DRIVE_UPLOAD_SESSION.ID.eq(sessionId))
                .execute());
  }

  private DriveFileResponse complete(long userId, UUID id) {
    try {
      return sessions.complete(userId, id);
    } catch (java.io.IOException e) {
      throw new java.io.UncheckedIOException(e);
    }
  }

  /** 폴더 업로드 링크를 발급해 소비까지 한다 — 이 시점의 행을 쥔 채 본문을 받는 상황. */
  private TransferLinkRow consumedLink(long userId, long folderId) {
    return consumed(
        links.issueUploadLink(userId, source, new CreateUploadLinkRequest(folderId, "u.txt")).url(),
        DriveTransferLinkService.KIND_UPLOAD);
  }

  /** 공개 주소의 토큰을 공개 경로처럼(테넌트 컨텍스트 없이) 소비한다. */
  private TransferLinkRow consumed(String url, String kind) {
    TenantContext.clear();
    TransferLinkRow link = links.consume(url.substring(url.lastIndexOf('/') + 1), kind);
    TenantContext.set(1L);
    return link;
  }

  /** 그 사용자의 링크 사용 감사 메타(JSON). */
  private String linkUseAudit(long userId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(AUDIT_LOG.METADATA)
                .from(AUDIT_LOG)
                .where(AUDIT_LOG.USER_ID.eq(userId))
                .and(AUDIT_LOG.ACTION_TYPE.eq(DriveTransferLinkService.AUDIT_LINK_USE))
                .fetchOne(AUDIT_LOG.METADATA)
                .data());
  }

  private DriveFileResponse upload(TransferLinkRow link) {
    try (BoundedBody.Received body =
        links.receiveBody(link, new ByteArrayInputStream(new byte[] {'x'}), "text/plain")) {
      return links.completeUpload(link, body, null, null);
    }
  }

  /** 그 폴더에 있는 파일 id. */
  private List<Long> filesIn(long folderId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(DRIVE_FILE.ID)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.FOLDER_ID.eq(folderId))
                .fetch(DRIVE_FILE.ID));
  }
}
