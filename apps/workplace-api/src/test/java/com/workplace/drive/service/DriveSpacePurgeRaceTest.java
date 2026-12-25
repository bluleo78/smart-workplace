package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.DRIVE_TRANSFER_LINK;
import static com.workplace.jooq.Tables.FILE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doAnswer;

import com.workplace.drive.dto.BulkMoveRequest;
import com.workplace.drive.dto.CreateUploadLinkRequest;
import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.StartUploadSessionRequest;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveNotInTrashException;
import com.workplace.drive.exception.DriveSpaceNotFoundException;
import com.workplace.drive.exception.DriveTransferLinkForbiddenException;
import com.workplace.drive.exception.DriveTransferLinkNotFoundException;
import com.workplace.drive.repository.DriveFolderRepository;
import com.workplace.drive.repository.DriveTransferLinkRepository.TransferLinkRow;
import com.workplace.file.service.UploadSource;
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
import java.sql.Statement;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Consumer;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/**
 * 공간 영구 삭제와 겹친 쓰기(WP-3337). 영구 삭제는 공간 행을 쥔 채 연쇄 삭제로 폴더·파일 행을 기다린다 — 쓰기가 폴더 행을 먼저 잠그고 새 행을 넣으며 공간 행의
 * 외래 키 잠금을 기다리면 교착한다. 공간에 새 행을 넣는 쓰기가 공간 행을 가장 먼저 잠그는지 본다.
 *
 * <p>이미 있는 파일에 새 버전을 더하는 쓰기(WP-3382)도 같다 — 공간 행을 잠그지 않으면 영구 삭제가 모은 파일 목록에서 새 blob 이 빠져 저장 파일이 영영
 * 남는다.
 *
 * <p>있는 폴더·파일을 옮기거나 지우거나 되살리는 쓰기(WP-3382)는 여러 행을 차례로 잠근다 — 영구 삭제가 일부 행을 지운 채 멈춘 사이 남은 행을 먼저 잠그면 서로
 * 기다린다. 구조 잠금을 쓰는 쓰기는 영구 삭제가 그 잠금을 먼저 잡아, 나머지는 공간 행을 먼저 잠가 차례를 정한다.
 *
 * <p>전송 링크 발급(WP-3382)은 발급자의 만료 링크 행을 지우고(행 잠금) 새 행을 넣는다(공간 행 외래 키 잠금) — 연쇄 삭제가 그 만료 행을 기다리면 교착한다.
 */
class DriveSpacePurgeRaceTest extends DriveSpaceTransferTestSupport {

  /** 연쇄 삭제를 가운데에서 멈출 표 — {@link #whileStoppedAtMiddle} 에 넘긴다. */
  private static final String FOLDERS = "drive_folder";

  private static final String FILES = "drive_file";

  private static final String LINKS = "drive_transfer_link";

  @Autowired DriveUploadSessionService sessions;
  @Autowired DriveBulkService bulkService;
  @Autowired DriveSpaceMemberGroupService groupService;

  /** 사전 확인이 폴더의 공간을 읽은 직후에 영구 삭제를 끼워 넣는 데 쓴다. */
  @MockitoSpyBean DriveFolderRepository folderRepository;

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

  @Test
  void issueDownloadLinkIsNotFound() throws Exception {
    seedExpiredLink(original);

    assertPurged(
        whilePurging(() -> links.issueDownloadLink(owner, original)),
        DriveFileNotFoundException.class);
  }

  @Test
  void issueFileUploadLinkIsNotFound() throws Exception {
    seedExpiredLink(original);

    assertPurged(
        whilePurging(() -> links.issueFileUploadLink(owner, original)),
        DriveFileNotFoundException.class);
  }

  @Test
  void issueUploadLinkIsNotFound() throws Exception {
    seedExpiredLink(original);

    assertNotFoundWhilePurging(
        () -> links.issueUploadLink(owner, source, new CreateUploadLinkRequest(box, "u.txt")));
  }

  /** 발급 때의 만료 링크 정리는 공간을 가리지 않는다 — 공간 행을 잠가도 다른 공간의 만료 행까지 지운다. */
  @Test
  void issueCleansExpiredLinkOfOtherSpace() throws Exception {
    long expired = seedExpiredLink(file(target, null, "b.txt"));

    links.issueDownloadLink(owner, original);
    assertThat(linkCount(expired)).isZero();

    long again = seedExpiredLink(file(target, null, "c.txt"));
    links.issueFileUploadLink(owner, original);
    assertThat(linkCount(again)).isZero();

    long last = seedExpiredLink(file(target, null, "d.txt"));
    links.issueUploadLink(owner, source, new CreateUploadLinkRequest(box, "u.txt"));
    assertThat(linkCount(last)).isZero();
  }

  /**
   * 만료 링크 정리는 공간을 가리지 않는다(WP-3382) — 지워지는 다른 공간의 만료 링크를 연쇄 삭제가 잠그고 있어도 발급은 그 행을 기다리지 않는다. 기다리면 두
   * 삭제가 행을 다른 순서로 잠가 교착할 수 있다.
   */
  @Test
  void issueDoesNotWaitForLockedExpiredLink() throws Exception {
    List<Long> expired = seedExpiredLinks(file(source, null, "1.txt"), file(source, null, "2.txt"));
    long mine = file(target, null, "b.txt");

    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () ->
                baseDsl
                    .selectFrom(DRIVE_TRANSFER_LINK)
                    .where(DRIVE_TRANSFER_LINK.ID.eq(expired.get(0)))
                    .forUpdate()
                    .fetchOne(),
            () -> links.issueDownloadLink(owner, mine));

    assertThat(result).isNotInstanceOf(Throwable.class);
    assertThat(linkCount(expired.get(0))).as("잠긴 행은 남는다").isOne();
    assertThat(linkCount(expired.get(1))).as("잠기지 않은 만료 행은 지운다").isZero();
  }

  /**
   * 지워지는 공간의 만료 링크가 여럿이면, 발급의 정리와 연쇄 삭제가 그 행들을 다른 순서로 잠가 교착할 수 있었다(WP-3382). 연쇄 삭제를 링크 행 가운데에서 멈춘 채
   * 다른 공간에 발급한다 — 발급은 기다리지 않고 끝나고, 영구 삭제도 정상 완료한다.
   */
  @Test
  void issueDuringPurgeOfOtherSpaceWithExpiredLinksDoesNotWait() throws Exception {
    List<Long> expired =
        seedExpiredLinks(
            file(source, null, "1.txt"), file(source, null, "2.txt"), file(source, null, "3.txt"));
    long mine = file(target, null, "b.txt");

    Object result =
        whileStoppedAtMiddle(LINKS, expired, () -> links.issueDownloadLink(owner, mine), true);

    assertThat(result).isNotInstanceOf(Throwable.class);
  }

  /** 사전 확인이 폴더의 공간을 읽은 직후 공간이 영구 삭제되면 권한 상실(403)이 아니라 「링크 대상 없음」(404)이다. */
  @Test
  void folderTransferLinkPrecheckIsNotFound() throws Exception {
    TransferLinkRow link = consumedUploadLink(box);
    AtomicBoolean purged = new AtomicBoolean();
    doAnswer(
            invocation -> {
              Object spaceId = invocation.callRealMethod();
              if (purged.compareAndSet(false, true)) {
                runElsewhere(() -> spaceService.purgeSpace(source, owner));
              }
              return spaceId;
            })
        .when(folderRepository)
        .findSpaceId(box);

    assertThatThrownBy(() -> links.requireIssuerCanUpload(link))
        .isInstanceOf(DriveTransferLinkNotFoundException.class)
        .hasMessageContaining("폴더");
    assertThat(purged).isTrue();
  }

  /** 폴더가 살아 있는데 발급자만 공간에서 빠졌으면 사전 확인은 권한 상실(403)이다. */
  @Test
  void folderTransferLinkPrecheckAfterIssuerRemovedIsForbidden() throws Exception {
    TransferLinkRow link = consumedUploadLink(box);
    removeSourceMembers();

    assertThatThrownBy(() -> links.requireIssuerCanUpload(link))
        .isInstanceOf(DriveTransferLinkForbiddenException.class);
  }

  /** 본문을 받은 뒤의 저장도 같다 — 폴더가 살아 있으면 권한 상실이다. */
  @Test
  void folderTransferLinkUploadAfterIssuerRemovedIsForbidden() throws Exception {
    assertForbiddenAfterIssuerRemoved(consumedUploadLink(box));
  }

  /** 업로드가 먼저면 영구 삭제가 그 커밋을 기다려, 새 파일의 blob 까지 만료한다. */
  @Test
  void uploadFirstThenPurgeExpiresNewBlob() throws Exception {
    assertWriteFirstThenPurgeExpiresNewBlob(() -> uploadBlobId(box, "n.txt"));
  }

  @Test
  void addVersionFirstThenPurgeExpiresNewBlob() throws Exception {
    assertWriteFirstThenPurgeExpiresNewBlob(() -> addVersion(original).fileId());
  }

  @Test
  void updateTextFirstThenPurgeExpiresNewBlob() throws Exception {
    assertWriteFirstThenPurgeExpiresNewBlob(() -> updateText(original).fileId());
  }

  @Test
  void rollbackFirstThenPurgeExpiresNewBlob() throws Exception {
    addVersion(original);
    assertWriteFirstThenPurgeExpiresNewBlob(() -> rollbackToFirst(original).fileId());
  }

  @Test
  void addVersionIsNotFound() throws Exception {
    assertFileNotFoundWhilePurging(() -> addVersion(original));
  }

  @Test
  void updateTextIsNotFound() throws Exception {
    assertFileNotFoundWhilePurging(() -> updateText(original));
  }

  @Test
  void rollbackIsNotFound() throws Exception {
    addVersion(original);
    assertFileNotFoundWhilePurging(() -> rollbackToFirst(original));
  }

  /** 파일 지정 업로드 링크도 새 버전 추가를 탄다 — 공간이 지워졌으면 「링크 대상 없음」(404)이다. */
  @Test
  void fileTransferLinkUploadIsNotFound() throws Exception {
    TransferLinkRow link =
        consumed(
            links.issueFileUploadLink(owner, original).url(), DriveTransferLinkService.KIND_UPLOAD);

    try (BoundedBody.Received body = receivedBody(link)) {
      Object result = whilePurging(() -> links.completeUpload(link, body, null, null));

      assertPurged(result, DriveTransferLinkNotFoundException.class);
    }
  }

  @Test
  void moveFolderIsNotFound() throws Exception {
    long moved = folder(source, null, "옮길 폴더");
    long middle = folder(source, null, "가운데");
    long destination = folder(source, null, "받을 폴더");

    Object result =
        whilePurgingRows(
            FOLDERS,
            List.of(moved, middle, destination),
            () -> {
              folderService.move(owner, moved, destination);
              return "moved";
            });

    assertPurged(result, DriveFolderNotFoundException.class);
  }

  @Test
  void deleteFolderWithChildIsNotFound() throws Exception {
    long middle = folder(source, null, "가운데");

    Object result =
        whilePurgingRows(
            FOLDERS,
            List.of(sub, middle, origin),
            () -> {
              folderService.delete(owner, origin);
              return "deleted";
            });

    assertPurged(result, DriveFolderNotFoundException.class);
  }

  /** 복원은 살아 있는 부모를 먼저 잠그고 폴더를 되살린다. */
  @Test
  void restoreFolderIsNotFound() throws Exception {
    long middle = folder(source, null, "가운데");
    folderService.delete(owner, sub);

    Object result =
        whilePurgingRows(
            FOLDERS,
            List.of(sub, middle, origin),
            () -> {
              trashService.restoreFolder(owner, sub);
              return "restored";
            });

    assertPurged(result, DriveNotInTrashException.class);
  }

  /** 파일만 고르면 구조 잠금을 잡지 않는다 — 공간 행을 먼저 잠가 차례를 정한다. */
  @Test
  void bulkDeleteFilesIsNotFound() throws Exception {
    assertBulkFilesWhilePurging(
        files -> bulkService.bulkDelete(owner, source, files, List.of()),
        DriveSpaceNotFoundException.class);
  }

  /** 폴더와 파일을 함께 골라도 응답은 「공간 없음」이다 — 사라진 폴더는 건너뛰므로 공간 행 확인이 가른다. */
  @Test
  void bulkDeleteFolderAndFileIsNotFound() throws Exception {
    long middle = folder(source, null, "가운데");

    Object result =
        whilePurgingRows(
            FOLDERS,
            List.of(sub, middle, origin),
            () -> {
              bulkService.bulkDelete(owner, source, List.of(original), List.of(origin));
              return "deleted";
            });

    assertPurged(result, DriveSpaceNotFoundException.class);
  }

  /** 출발 폴더를 확인하지 않는 일괄 이동은 단건 이동을 차례로 부른다 — 응답도 단건과 같은 「파일 없음」이다. */
  @Test
  void bulkMoveFilesToRootIsNotFound() throws Exception {
    assertBulkFilesWhilePurging(
        files -> bulkService.bulkMove(owner, source, files, List.of(), null),
        DriveFileNotFoundException.class);
  }

  /** 출발 폴더를 확인하는 일괄 이동(되돌리기)은 옮기기 전에 파일 행을 모두 잠근다. */
  @Test
  void bulkMoveFilesFromExpectedSourceIsNotFound() throws Exception {
    assertBulkFilesWhilePurging(
        files ->
            bulkService.bulkMove(
                owner, source, files, List.of(), null, new BulkMoveRequest.ExpectedSource(box)),
        DriveSpaceNotFoundException.class);
  }

  @Test
  void moveFileIsNotFound() throws Exception {
    assertPurged(
        whilePurging(
            () -> {
              fileService.move(owner, original, box);
              return "moved";
            }),
        DriveFileNotFoundException.class);
  }

  /**
   * 영구 삭제와 겹친 멤버 추가의 응답(WP-3403). 잠금 순서(공간 행 → 소유자 행)는 여기서 드러나지 않는다 — 밖에서 멤버 행을 잠가 두어 순서가 틀려도 같은
   * 404 다. 순서는 {@link DriveOwnerWaitPermissionRaceTest} 가 본다.
   */
  @ParameterizedTest
  @ValueSource(strings = {"EDITOR", "OWNER"})
  @DisplayName("영구 삭제와 겹친 멤버 추가는 404")
  void memberAddWhilePurgingIsNotFound(String role) throws Exception {
    long newcomer = user();

    assertNotFoundWhilePurging(
        () -> {
          spaceService.addMember(owner, source, newcomer, role);
          return "added";
        });
  }

  @Test
  @DisplayName("영구 삭제와 겹친 부서 추가는 404")
  void departmentAddWhilePurgingIsNotFound() throws Exception {
    long group = department();

    assertNotFoundWhilePurging(() -> groupService.add(owner, source, group, "VIEWER"));
  }

  @Test
  @DisplayName("영구 삭제와 겹친 이름 변경은 404")
  void renameWhilePurgingIsNotFound() throws Exception {
    assertNotFoundWhilePurging(() -> spaceService.renameTeamSpace(owner, source, "새 이름"));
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

  /** 쓰기가 먼저면 영구 삭제가 그 커밋을 기다려, 새 blob 까지 만료한다. write 는 새 blob 의 id 를 돌려준다. */
  private void assertWriteFirstThenPurgeExpiresNewBlob(Callable<Long> write) throws Exception {
    AtomicLong blob = new AtomicLong();

    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> {
              try {
                blob.set(write.call());
              } catch (Exception e) {
                throw new IllegalStateException(e);
              }
              // 새 blob 은 만료가 없다 — 아래의 만료가 영구 삭제의 결과임을 보인다.
              assertThat(expiresAt(blob.get())).isNull();
            },
            () -> {
              spaceService.purgeSpace(source, owner);
              return "purged";
            });

    assertThat(result).isEqualTo("purged");
    assertThat(callInTenant(1L, () -> expiresAt(blob.get()))).isNotNull();
  }

  /** 영구 삭제와 겹친 새 버전 write 는 「파일 없음」으로 끝나고(파일 id 로 들어온 요청, WP-1424), 요청이 만든 blob 행이 만료 없이 남지 않는다. */
  private void assertFileNotFoundWhilePurging(Callable<Object> write) throws Exception {
    assertPurged(whilePurging(write), DriveFileNotFoundException.class);
    assertThat(
            callInTenant(
                1L,
                () ->
                    baseDsl.fetchCount(
                        FILE, FILE.UPLOADED_BY.eq(owner).and(FILE.EXPIRES_AT.isNull()))))
        .isZero();
  }

  /**
   * 한 폴더의 파일 둘을 함께 바꾸는 write 가 영구 삭제와 겹쳐도 교착하지 않고 expected 로 끝난다. 일괄 작업은 파일을 id 순으로 잠그므로 영구 삭제가 지우는
   * 순서를 그 반대로 둔다.
   */
  private void assertBulkFilesWhilePurging(
      Consumer<List<Long>> write, Class<? extends Exception> expected) throws Exception {
    long low = file(source, box, "1.txt");
    long middle = file(source, box, "2.txt");
    long high = file(source, box, "3.txt");

    Object result =
        whilePurgingRows(
            FILES,
            List.of(high, middle, low),
            () -> {
              write.accept(List.of(low, high));
              return "done";
            });

    assertPurged(result, expected);
  }

  private DriveFileResponse addVersion(long driveFileId) throws IOException {
    return fileService.addVersion(
        owner, driveFileId, UploadSource.ofBytes("a.txt", "text/plain", "v2".getBytes()));
  }

  private DriveFileResponse updateText(long driveFileId) throws IOException {
    return fileService.updateTextFile(owner, driveFileId, "새 내용", null);
  }

  private DriveFileResponse rollbackToFirst(long driveFileId) throws IOException {
    return fileService.rollback(owner, driveFileId, 1);
  }

  /** 발급자를 공간에서 뺀 뒤 받아 둔 본문을 저장하면 권한 상실로 끝난다. */
  private void assertForbiddenAfterIssuerRemoved(TransferLinkRow link) throws Exception {
    try (BoundedBody.Received body = receivedBody(link)) {
      removeSourceMembers();

      // 운영 커넥션에는 세션 테넌트가 없다 — 테스트 기반 클래스가 심어 둔 값을 비워 트랜잭션 밖 조회가 실제처럼 아무 행도 못 보게 한다.
      baseDsl.execute("SELECT set_config('app.tenant_id', '', false)");

      assertThatThrownBy(() -> links.completeUpload(link, body, null, null))
          .isInstanceOf(DriveTransferLinkForbiddenException.class);
    }
  }

  /** 원본 공간의 멤버를 모두 뺀다 — 발급자가 권한을 잃는다. */
  private void removeSourceMembers() {
    callInTenant(
        1L,
        () ->
            baseDsl
                .deleteFrom(DRIVE_SPACE_MEMBER)
                .where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(source))
                .execute());
  }

  /** 그 파일에 owner 의 만료 뒤 하루 넘게 지난 링크를 커밋해 두고 행 id 를 돌려준다 — 다음 발급이 지울 행이다. */
  private long seedExpiredLink(long driveFileId) throws IOException {
    return seedExpiredLinks(driveFileId).get(0);
  }

  /**
   * {@link #seedExpiredLink} 의 여러 행판. 발급이 앞의 만료 행을 지우지 않게 모두 발급한 뒤 만료시킨다. 돌려주는 id 는 driveFileIds
   * 순서, 만료 시각은 그 반대(뒤 파일일수록 오래됨)다. 지우는 순서가 필요한 테스트의 저장 위치는 {@link #whileStoppedAtMiddle} 이 맞춘다.
   */
  private List<Long> seedExpiredLinks(long... driveFileIds) throws IOException {
    for (long driveFileId : driveFileIds) {
      links.issueDownloadLink(owner, driveFileId);
    }
    List<Long> ids = new ArrayList<>();
    for (int i = 0; i < driveFileIds.length; i++) {
      var expiresAt = OffsetDateTime.now().minusDays(2 + i);
      var match = DRIVE_TRANSFER_LINK.DRIVE_FILE_ID.eq(driveFileIds[i]);
      List<Long> updated =
          callInTenant(
              1L,
              () ->
                  baseDsl
                      .update(DRIVE_TRANSFER_LINK)
                      .set(DRIVE_TRANSFER_LINK.EXPIRES_AT, expiresAt)
                      .where(match)
                      .returningResult(DRIVE_TRANSFER_LINK.ID)
                      .fetch(DRIVE_TRANSFER_LINK.ID));
      assertThat(updated).hasSize(1);
      ids.add(updated.get(0));
    }
    return ids;
  }

  private int linkCount(long linkId) {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(DRIVE_TRANSFER_LINK, DRIVE_TRANSFER_LINK.ID.eq(linkId)));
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
    return whilePurging(this::lockMembers, () -> {}, write, withoutWait);
  }

  /**
   * {@link #whilePurging(Callable)} 과 같되 영구 삭제가 폴더·파일 행을 <b>일부만 지운 채</b> 멈춘다. write 는 영구 삭제와 함께 잠금을
   * 기다려야 한다({@link #whileStoppedAtMiddle}).
   *
   * @param table {@link #FOLDERS} 또는 {@link #FILES}
   * @param rows 지워질 순서의 id 셋(첫 행, 밖에서 잠글 행, 마지막 행)
   */
  private Object whilePurgingRows(String table, List<Long> rows, Callable<Object> write)
      throws Exception {
    return whileStoppedAtMiddle(table, rows, write, false);
  }

  /**
   * 영구 삭제가 rows(지워질 순서의 id 셋)의 첫 행만 지우고 가운데 행에서 멈춘 것을 확인한 뒤 write 를 보낸다. 먼저 rows 의 순서로 지우게 저장 위치를
   * 맞춘다 — 표 배타 잠금이 필요해 잠금용 커넥션과 영구 삭제가 행을 잠그기 전에 해야 한다.
   */
  private Object whileStoppedAtMiddle(
      String table, List<Long> rows, Callable<Object> write, boolean withoutWait) throws Exception {
    placeInOrder(table, rows);
    return whilePurging(
        blocker -> assertThat(lockRows(blocker, table, List.of(rows.get(1)))).hasSize(1),
        () -> {
          try (Connection probe = RowLockWaits.ownerConnection()) {
            assertThat(lockRows(probe, table, List.of(rows.get(0), rows.get(2))))
                .as("영구 삭제가 첫 행만 지운 채 멈춰 있다")
                .containsExactly(rows.get(2));
          }
        },
        write,
        withoutWait);
  }

  /** 잠그거나 확인하는 JDBC 작업. */
  @FunctionalInterface
  private interface BlockerStep {
    void run(Connection blocker) throws Exception;
  }

  /** 예외를 던질 수 있는 확인. */
  @FunctionalInterface
  private interface Check {
    void run() throws Exception;
  }

  /**
   * 영구 삭제를 멈추고 write 를 보내는 공용 몸체.
   *
   * @param block 영구 삭제를 멈출 행을 밖의 커넥션에서 잠근다
   * @param whenStopped 영구 삭제가 멈춘 뒤, write 를 보내기 전의 확인
   */
  private Object whilePurging(
      BlockerStep block, Check whenStopped, Callable<Object> write, boolean withoutWait)
      throws Exception {
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      Future<?> purge;
      Future<Object> written;
      try (Connection blocker = RowLockWaits.ownerConnection()) {
        blocker.setAutoCommit(false);
        try {
          block.run(blocker);
          purge = pool.submit(() -> inTenant(() -> spaceService.purgeSpace(source, owner)));
          RowLockWaits.awaitLockWaiter(purge);
          whenStopped.run();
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

  /** 잠글 수 있는 행만 기다리지 않고 배타 잠금해 그 id 를 돌려준다. 자동 커밋 커넥션이면 곧바로 놓는다. */
  private static List<Long> lockRows(Connection c, String table, List<Long> ids)
      throws SQLException {
    try (PreparedStatement ps =
        c.prepareStatement(
            "select id from " + table + " where id = any(?) for update skip locked")) {
      ps.setArray(1, c.createArrayOf("bigint", ids.toArray()));
      return ids(ps);
    }
  }

  /**
   * 행의 저장 위치를 ids 순서로 맞춘다 — 연쇄 삭제는 저장 위치 순서로 지운다. 배열 속 위치로 만든 임시 색인으로 CLUSTER 해 표를 그 순서로 다시 쓴다(목록
   * 밖의 행은 뒤로 간다). 행을 되풀이해 고쳐 쓰는 방법은 안 된다 — 그 페이지에 자리가 있으면 새 버전을 같은 페이지에 다시 써서 뒤 페이지로 넘어가지 않는다.
   * CLUSTER 는 배타 잠금이 필요해 처음부터 잡는다 — 색인 생성의 약한 잠금을 쥔 채 올리면 그 사이 낀 세션과 교착할 수 있다. 남은 세션이 표를 쥐고 있으면 멈추지
   * 않고 lock_timeout 으로 실패한다.
   */
  private static void placeInOrder(String table, List<Long> ids) throws Exception {
    // DDL 은 bind 값을 받지 않아 id(long)를 글자로 넣는다.
    String array = ids.stream().map(String::valueOf).collect(Collectors.joining(","));
    try (Connection c = RowLockWaits.ownerConnection()) {
      c.setAutoCommit(false);
      try (Statement s = c.createStatement()) {
        s.execute("set local lock_timeout = '10s'");
        s.execute("lock table " + table + " in access exclusive mode");
        s.execute(
            "create index tmp_purge_race_order on "
                + table
                + " (array_position(array["
                + array
                + "]::bigint[], id))");
        s.execute("cluster " + table + " using tmp_purge_race_order");
        s.execute("drop index tmp_purge_race_order");
      }
      c.commit();
      try (PreparedStatement placed =
          c.prepareStatement("select id from " + table + " where id = any(?) order by ctid")) {
        placed.setArray(1, c.createArrayOf("bigint", ids.toArray()));
        assertThat(ids(placed)).as("행의 저장 위치").isEqualTo(ids);
      }
    }
  }

  /** 조회 결과의 첫 열(id)을 모은다. */
  private static List<Long> ids(PreparedStatement ps) throws SQLException {
    List<Long> ids = new ArrayList<>();
    try (ResultSet rs = ps.executeQuery()) {
      while (rs.next()) {
        ids.add(rs.getLong(1));
      }
    }
    return ids;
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
