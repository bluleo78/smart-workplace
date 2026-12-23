package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.FILE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.drive.dto.CreateUploadLinkRequest;
import com.workplace.drive.dto.StartUploadSessionRequest;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveSpaceNotFoundException;
import com.workplace.drive.exception.DriveTransferLinkForbiddenException;
import com.workplace.drive.exception.DriveTransferLinkNotFoundException;
import com.workplace.drive.repository.DriveTransferLinkRepository.TransferLinkRow;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.BoundedBody;
import com.workplace.support.RowLockWaits;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;

/**
 * 공간 영구 삭제와 겹친 쓰기(WP-3337). 영구 삭제는 공간 행을 쥔 채 연쇄 삭제로 폴더·파일 행을 기다린다 — 쓰기가 폴더 행을 먼저 잠그고 새 행을 넣으며 공간 행의
 * 외래 키 잠금을 기다리면 교착한다. 공간에 새 행을 넣는 쓰기가 공간 행을 가장 먼저 잠그는지 본다.
 */
class DriveSpacePurgeRaceTest extends DriveSpaceTransferTestSupport {

  @Autowired DriveUploadSessionService sessions;

  /** 원본 공간의 최상위 폴더 — 쓰기의 대상. */
  private long box;

  /** 복사할 원본 폴더와 그 하위 폴더. */
  private long origin;

  private long sub;

  /** 복사할 원본 파일(원본 공간 루트). */
  private long original;

  @BeforeEach
  void seedItems() throws Exception {
    box = folder(source, null, "대상");
    origin = folder(source, null, "원본");
    sub = folder(source, origin, "하위");
    original = file(source, null, "a.txt");
  }

  @Test
  void uploadIntoFolderIsNotFound() throws Exception {
    assertNotFoundWhilePurging(() -> file(source, box, "n.txt"));
  }

  @Test
  void uploadIntoRootIsNotFound() throws Exception {
    assertNotFoundWhilePurging(() -> file(source, null, "n.txt"));
  }

  @Test
  void createFolderIsNotFound() throws Exception {
    assertNotFoundWhilePurging(() -> folderService.create(owner, source, box, "새 폴더"));
  }

  @Test
  void createRootFolderIsNotFound() throws Exception {
    assertNotFoundWhilePurging(() -> folderService.create(owner, source, null, "새 폴더"));
  }

  @Test
  void resolveFolderIsNotFound() throws Exception {
    assertNotFoundWhilePurging(() -> folderService.resolveOrCreate(owner, source, box, "새 폴더"));
  }

  @Test
  void copyFolderIntoFolderIsNotFound() throws Exception {
    assertNotFoundWhilePurging(() -> folderService.copy(owner, origin, box));
  }

  @Test
  void copyFolderToRootIsNotFound() throws Exception {
    assertNotFoundWhilePurging(() -> folderService.copy(owner, sub, null));
  }

  @Test
  void copyFileIsNotFound() throws Exception {
    assertNotFoundWhilePurging(() -> fileService.copy(owner, original, box));
  }

  /** 나눠 올리기 완료는 폴더를 먼저 잠가 공간을 알아낸다 — 공간을 기다리지 않고 「폴더 없음」으로 끝난다. */
  @Test
  void completeSessionIsNotFound() throws Exception {
    UUID id = receivedSession(box);

    Object result = whilePurgingWithoutWait(() -> sessions.complete(owner, id));

    assertPurged(result, DriveFolderNotFoundException.class);
  }

  /** 공간 루트로 나눠 올리기는 잠글 폴더가 없어 공간을 기다렸다가 「공간 없음」으로 끝난다. */
  @Test
  void completeRootSessionIsNotFound() throws Exception {
    UUID id = receivedSession(null);

    assertNotFoundWhilePurging(() -> sessions.complete(owner, id));
  }

  /** 업로드 링크 사용도 같다 — 링크 쪽 응답은 내부 id 가 없는 「링크 대상 없음」이다. */
  @Test
  void transferLinkUploadIsNotFound() throws Exception {
    TransferLinkRow link = consumedUploadLink(box);

    try (BoundedBody.Received body = receivedBody(link)) {
      Object result = whilePurgingWithoutWait(() -> links.completeUpload(link, body, null, null));

      assertPurged(result, DriveTransferLinkNotFoundException.class);
    }
  }

  /** 공간 루트 업로드 링크는 공간을 기다린다 — 지워졌으면 권한 상실(403)이 아니라 「링크 대상 없음」(404)이다. */
  @Test
  void rootTransferLinkUploadIsNotFound() throws Exception {
    TransferLinkRow link = consumedUploadLink(null);

    try (BoundedBody.Received body = receivedBody(link)) {
      Object result = whilePurging(() -> links.completeUpload(link, body, null, null));

      assertPurged(result, DriveTransferLinkNotFoundException.class);
    }
  }

  /** 공간은 그대로인데 발급자가 공간에서 빠졌으면, 본문을 받은 뒤라도 「없음」이 아니라 권한 상실(403)이다. */
  @Test
  void rootTransferLinkUploadAfterIssuerRemovedIsForbidden() throws Exception {
    assertForbiddenAfterIssuerRemoved(consumedUploadLink(null));
  }

  /** 파일 지정 링크도 같다 — 파일이 살아 있으므로 「파일 없음」이 아니라 권한 상실이다. */
  @Test
  void fileTransferLinkUploadAfterIssuerRemovedIsForbidden() throws Exception {
    assertForbiddenAfterIssuerRemoved(
        consumed(
            links.issueFileUploadLink(owner, original).url(),
            DriveTransferLinkService.KIND_UPLOAD));
  }

  /** 업로드가 먼저면 영구 삭제가 그 커밋을 기다려, 새 파일의 blob 까지 만료한다. */
  @Test
  void uploadFirstThenPurgeExpiresNewBlob() throws Exception {
    AtomicLong blob = new AtomicLong();

    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> {
              blob.set(uploadBlobId(box, "n.txt"));
              // 올린 blob 은 만료가 없다 — 아래의 만료가 영구 삭제의 결과임을 보인다.
              assertThat(expiresAt(blob.get())).isNull();
            },
            () -> {
              spaceService.purgeSpace(source, owner);
              return "purged";
            });

    assertThat(result).isEqualTo("purged");
    assertThat(callInTenant(1L, () -> expiresAt(blob.get()))).isNotNull();
  }

  /** 공간 행 잠금이 참조 잠금이라, 새 행을 넣는 쓰기가 끝나기 전에도 공간 이름을 바꿀 수 있다. */
  @Test
  void renameSpaceDoesNotWaitForInsert() throws Exception {
    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> folderService.create(owner, source, box, "새 폴더"),
            () -> spaceService.renameTeamSpace(owner, source, "새이름_" + UUID.randomUUID()));

    assertThat(result).isNotInstanceOf(Throwable.class);
  }

  /** 영구 삭제와 겹친 write 는 「공간 없음」으로 끝나고 공간은 지워진다. */
  private void assertNotFoundWhilePurging(Callable<Object> write) throws Exception {
    assertPurged(whilePurging(write), DriveSpaceNotFoundException.class);
  }

  /** 발급자를 공간에서 뺀 뒤 받아 둔 본문을 저장하면 권한 상실로 끝난다. */
  private void assertForbiddenAfterIssuerRemoved(TransferLinkRow link) throws Exception {
    try (BoundedBody.Received body = receivedBody(link)) {
      callInTenant(
          1L,
          () ->
              baseDsl
                  .deleteFrom(DRIVE_SPACE_MEMBER)
                  .where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(source))
                  .execute());

      // 운영 커넥션에는 세션 테넌트가 없다 — 테스트 기반 클래스가 심어 둔 값을 비워 트랜잭션 밖 조회가 실제처럼 아무 행도 못 보게 한다.
      baseDsl.execute("SELECT set_config('app.tenant_id', '', false)");

      assertThatThrownBy(() -> links.completeUpload(link, body, null, null))
          .isInstanceOf(DriveTransferLinkForbiddenException.class);
    }
  }

  /** write 가 expected 예외로 끝났고 공간은 지워졌는지 본다. */
  private void assertPurged(Object result, Class<? extends Exception> expected) {
    assertThat(result).isInstanceOf(expected);
    assertThat(callInTenant(1L, () -> baseDsl.fetchCount(DRIVE_SPACE, DRIVE_SPACE.ID.eq(source))))
        .isZero();
  }

  /**
   * 원본 공간의 영구 삭제가 공간 행을 쥔 채 연쇄 삭제에서 멈춘 동안 write 를 보낸다. 멤버 행을 밖에서 잠가 연쇄 삭제를 폴더·파일 행에 닿기 전에 멈추고,
   * write 도 잠금을 기다리는 것을 확인한 뒤 놓는다. 영구 삭제가 정상 완료했는지 단언하고 write 의 결과(값 또는 예외)를 돌려준다.
   */
  Object whilePurging(Callable<Object> write) throws Exception {
    return whilePurging(write, false);
  }

  /**
   * {@link #whilePurging} 과 같되 영구 삭제가 멈춰 있는 동안 write 가 끝나야 한다 — 폴더를 먼저 잠그는 업로드가 지워지는 공간을 기다리면
   * 교착하므로, 기다리는 것 자체가 실패다.
   */
  private Object whilePurgingWithoutWait(Callable<Object> write) throws Exception {
    return whilePurging(write, true);
  }

  private Object whilePurging(Callable<Object> write, boolean withoutWait) throws Exception {
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      Future<?> purge;
      Future<Object> written;
      try (Connection blocker = RowLockWaits.ownerConnection()) {
        blocker.setAutoCommit(false);
        try {
          lockMembers(blocker);
          purge = pool.submit(() -> inTenant(() -> spaceService.purgeSpace(source, owner)));
          RowLockWaits.awaitLockWaiter(purge);
          written =
              pool.submit(
                  () -> {
                    TenantContext.set(1L);
                    try {
                      return write.call();
                    } catch (Exception e) {
                      return e;
                    } finally {
                      TenantContext.clear();
                    }
                  });
          if (withoutWait) {
            written.get(10, TimeUnit.SECONDS);
          } else {
            RowLockWaits.awaitLockWaiters(2, written);
          }
        } finally {
          // 실패해도 먼저 놓아야 두 요청이 끝난다.
          blocker.rollback();
        }
      }
      assertThatCode(() -> purge.get(20, TimeUnit.SECONDS)).doesNotThrowAnyException();
      return written.get(20, TimeUnit.SECONDS);
    } finally {
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
  }

  /** 원본 공간의 멤버 행을 배타 잠금한다 — 잠근 행이 없으면 영구 삭제가 멈추지 않아 테스트가 뜻을 잃는다. */
  private void lockMembers(Connection blocker) throws SQLException {
    try (PreparedStatement ps =
        blocker.prepareStatement(
            "select 1 from drive_space_member where space_id = ? for update")) {
      ps.setLong(1, source);
      try (ResultSet rs = ps.executeQuery()) {
        assertThat(rs.next()).isTrue();
      }
    }
  }

  /** 본문을 다 받은 나눠 올리기 세션 — 완료만 남았다. */
  private UUID receivedSession(Long folderId) throws Exception {
    UUID id =
        UUID.fromString(
            sessions
                .start(owner, source, new StartUploadSessionRequest(folderId, "s.txt", null, 5L))
                .id());
    sessions.receiveChunk(owner, id, 0, 5, new ByteArrayInputStream("hello".getBytes()));
    return id;
  }

  /** 원본 공간의 폴더(null 이면 루트)로 올리는 링크를 발급해 소비한다. */
  private TransferLinkRow consumedUploadLink(Long folderId) {
    return consumed(
        links.issueUploadLink(owner, source, new CreateUploadLinkRequest(folderId, "u.txt")).url(),
        DriveTransferLinkService.KIND_UPLOAD);
  }

  /** 링크로 올릴 본문을 다 받아 둔다 — 저장만 남았다. */
  private BoundedBody.Received receivedBody(TransferLinkRow link) {
    return links.receiveBody(link, new ByteArrayInputStream(new byte[] {'x'}), "text/plain");
  }

  /** blob 의 만료 시각 — null 이면 쓰이는 중이라 정리되지 않는다. */
  private Object expiresAt(long blobId) {
    return baseDsl
        .select(FILE.EXPIRES_AT)
        .from(FILE)
        .where(FILE.ID.eq(blobId))
        .fetchOne(FILE.EXPIRES_AT);
  }

  /** 파일을 올리고 새 blob(file.id)을 돌려준다 — drive_file 행은 영구 삭제의 연쇄 삭제로 사라진다. */
  private long uploadBlobId(long folderId, String name) {
    try {
      return fileService
          .upload(
              owner,
              source,
              folderId,
              new MockMultipartFile("file", name, "text/plain", "x".getBytes()))
          .fileId();
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }
}
