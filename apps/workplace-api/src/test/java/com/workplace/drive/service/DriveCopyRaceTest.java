package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;

import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.DriveFolderResponse;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.exception.DriveQuotaExceededException;
import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.drive.repository.DriveFolderRepository;
import com.workplace.drive.repository.DriveQuotaRepository;
import com.workplace.drive.repository.DriveSpaceRepository;
import com.workplace.support.RowLockWaits;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 같은 공간 복사가 잠금을 기다리는 사이의 변경(WP-3342) — 권한을 잃었거나 원본이 사라졌으면 복사하지 않는다. 겹침은 테넌트 용량 잠금을 쥔 채 변경하고 복사가 그
 * 잠금을 기다리는 것을 확인해 강제한다. 폴더 복사가 크기를 센 뒤 옮겨 오는 파일은 크기 합 조회를 가로채 끼워 넣는다.
 */
class DriveCopyRaceTest extends DriveSpaceTransferTestSupport {

  @Autowired DriveQuotaService quota;
  @Autowired DriveSpaceRepository spaces;
  @Autowired DriveFolderRepository folderRepository;
  @Autowired DriveFileRepository fileRepository;
  @Autowired DriveQuotaRepository quotaRepository;

  /** 원본 공간의 EDITOR — 복사를 요청하는 사람. */
  private long editor;

  /** 복사할 원본 파일(원본 공간 루트). */
  private long file;

  /** 복사 대상 폴더(원본 공간). */
  private long box;

  @BeforeEach
  void seedCopy() throws Exception {
    editor = user();
    spaceService.addMember(owner, source, editor, "EDITOR");
    file = file(source, null, "a.txt");
    box = folder(source, null, "대상");
  }

  @Test
  void fileCopyRejectedWhenMemberRemovedWhileWaiting() throws Exception {
    Object result =
        whileCopyWaits(() -> spaceService.removeMember(owner, source, editor), this::copy);
    assertThat(result).isInstanceOf(DriveFileNotFoundException.class);
    assertThat(liveFiles(source)).isEqualTo(1);
  }

  @Test
  void fileCopyRejectedWhenDowngradedToViewerWhileWaiting() throws Exception {
    Object result =
        whileCopyWaits(() -> spaceService.changeRole(owner, source, editor, "VIEWER"), this::copy);
    assertThat(result).isInstanceOf(DriveForbiddenException.class);
    assertThat(liveFiles(source)).isEqualTo(1);
  }

  @Test
  void fileCopyRejectedWhenSpaceArchivedWhileWaiting() throws Exception {
    Object result = whileCopyWaits(() -> spaces.setArchived(source, true), this::copy);
    assertThat(result).isInstanceOf(DriveForbiddenException.class);
    assertThat(liveFiles(source)).isEqualTo(1);
  }

  @Test
  void fileCopyIsNotFoundWhenTrashedWhileWaiting() throws Exception {
    Object result = whileCopyWaits(() -> fileService.delete(owner, file), this::copy);
    assertThat(result).isInstanceOf(DriveFileNotFoundException.class);
    assertThat(liveFiles(source)).isZero();
  }

  @Test
  void fileCopyIsNotFoundWhenMovedToOtherSpaceWhileWaiting() throws Exception {
    // 옮겨 간 공간에도 권한이 있어야, 404 가 비멤버 때문이 아니라 공간을 벗어났기 때문임이 드러난다.
    spaceService.addMember(owner, target, editor, "EDITOR");
    Object result =
        whileCopyWaits(
            () -> transfers.moveFile(owner, file, target, null).orElseThrow(), this::copy);
    assertThat(result).isInstanceOf(DriveFileNotFoundException.class);
    assertThat(liveFiles(source)).isZero();
    assertThat(liveFiles(target)).isEqualTo(1); // 옮겨 간 원본뿐.
  }

  @Test
  void fileCopySucceedsWhenNothingChangedWhileWaiting() throws Exception {
    Object result = whileCopyWaits(() -> {}, this::copy);
    assertThat(result).isInstanceOf(DriveFileResponse.class);
    assertThat(filePlace(((DriveFileResponse) result).id())).isEqualTo(new Place(source, box));
    assertThat(liveFiles(source)).isEqualTo(2);
  }

  @Test
  void folderCopyRejectedWhenMemberRemovedWhileWaiting() throws Exception {
    assertFolderCopyRejected(
        () -> spaceService.removeMember(owner, source, editor), DriveFolderNotFoundException.class);
  }

  @Test
  void folderCopyRejectedWhenDowngradedToViewerWhileWaiting() throws Exception {
    assertFolderCopyRejected(
        () -> spaceService.changeRole(owner, source, editor, "VIEWER"),
        DriveForbiddenException.class);
  }

  @Test
  void folderCopyRejectedWhenSpaceArchivedWhileWaiting() throws Exception {
    assertFolderCopyRejected(() -> spaces.setArchived(source, true), DriveForbiddenException.class);
  }

  @Test
  void folderCopyCancelledWhenMovedInFileExceedsQuota() throws Exception {
    MoveInSeed seed = seedMoveIn();
    int foldersBefore = liveFolders(source);
    int filesBefore = liveFiles(source);

    assertThatThrownBy(() -> copyWhileFileMovesIn(seed, 50))
        .isInstanceOf(DriveQuotaExceededException.class);

    assertThat(liveFolders(source)).isEqualTo(foldersBefore);
    assertThat(liveFiles(source)).isEqualTo(filesBefore);
    assertThat(filePlace(seed.outside())).isEqualTo(new Place(source, seed.sub()));
  }

  @Test
  void folderCopyIncludesMovedInFileWhenWithinQuota() throws Exception {
    MoveInSeed seed = seedMoveIn();

    DriveFolderResponse copied = copyWhileFileMovesIn(seed, 1000);

    long copiedSub =
        callInTenant(1L, () -> folderRepository.listChildFolders(source, copied.id())).get(0).id();
    assertThat(callInTenant(1L, () -> fileRepository.listInFolder(source, copiedSub)))
        .extracting(DriveFileResponse::name)
        .containsExactly("big.txt");
  }

  /** 폴더 복사가 기다리는 사이 change 가 커밋되면 expected 로 거절되고, 폴더도 파일도 생기지 않는다. */
  private void assertFolderCopyRejected(Runnable change, Class<?> expected) throws Exception {
    long origin = folder(source, null, "원본");
    file(source, origin, "in.txt");
    int foldersBefore = liveFolders(source);
    int filesBefore = liveFiles(source);

    Object result = whileCopyWaits(change, () -> folderService.copy(editor, origin, box));

    assertThat(result).isInstanceOf(expected);
    assertThat(liveFolders(source)).isEqualTo(foldersBefore);
    assertThat(liveFiles(source)).isEqualTo(filesBefore);
  }

  /** 복사할 폴더(원본/하위)와, 복사 중에 하위로 옮겨 올 바깥의 100바이트 파일. */
  private record MoveInSeed(long origin, long sub, long outside) {}

  private MoveInSeed seedMoveIn() throws Exception {
    long origin = folder(source, null, "원본");
    long sub = folder(source, origin, "하위");
    file(source, origin, "small.txt");
    long outside = file(source, null, "big.txt", "x".repeat(100));
    return new MoveInSeed(origin, sub, outside);
  }

  /** 크기를 센 직후 바깥 파일이 하위 폴더로 옮겨지는 폴더 복사. 한도는 「복사 전 사용량 + headroom」. */
  private DriveFolderResponse copyWhileFileMovesIn(MoveInSeed seed, long headroom)
      throws Exception {
    doAnswer(
            call -> {
              Object sum = call.callRealMethod();
              // 파일 이동은 복사가 쥔 잠금에 걸리지 않아, 다른 스레드에서 여기서 커밋된다.
              runElsewhere(() -> fileService.move(owner, seed.outside(), seed.sub()));
              return sum;
            })
        .when(folderRepository)
        .sumLiveFileBytesInSubtree(seed.origin());
    long limit = callInTenant(1L, quota::usedBytes) + headroom;
    doReturn(limit).when(quotaRepository).findQuotaBytes(anyLong());
    return folderService.copy(editor, seed.origin(), box);
  }

  /** editor 가 원본 파일을 대상 폴더로 복사한다. */
  private Object copy() throws Exception {
    return fileService.copy(editor, file, box);
  }

  /** change 를 하고 테넌트 용량 잠금을 쥔 채 멈춰, copy 가 기다리는 것을 본 뒤 커밋하고 copy 의 결과(값 또는 예외)를 돌려준다. */
  private Object whileCopyWaits(Runnable change, Callable<Object> copy) throws Exception {
    return RowLockWaits.race(
        txManager,
        1L,
        () -> {
          change.run();
          quota.lockTenant();
        },
        copy);
  }

  /** 그 공간의 휴지통이 아닌 폴더 수. */
  private int liveFolders(long spaceId) {
    return callInTenant(
        1L,
        () ->
            baseDsl.fetchCount(
                DRIVE_FOLDER,
                DRIVE_FOLDER.SPACE_ID.eq(spaceId).and(DRIVE_FOLDER.TRASHED_AT.isNull())));
  }

  /** 그 공간의 휴지통이 아닌 파일 수. */
  private int liveFiles(long spaceId) {
    return callInTenant(
        1L,
        () ->
            baseDsl.fetchCount(
                DRIVE_FILE, DRIVE_FILE.SPACE_ID.eq(spaceId).and(DRIVE_FILE.TRASHED_AT.isNull())));
  }
}
