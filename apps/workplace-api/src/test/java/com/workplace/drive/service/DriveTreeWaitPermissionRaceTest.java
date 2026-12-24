package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.DRIVE_SHARE_LINK;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.exception.DriveNotInTrashException;
import com.workplace.drive.exception.DriveSpaceNotFoundException;
import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.drive.repository.DriveFolderRepository;
import java.util.List;
import java.util.concurrent.Callable;
import org.jooq.Record;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 폴더 이름 변경·이동·삭제, 일괄 삭제, 휴지통, 공간 간 이동이 공간 구조 잠금이나 파일 행 잠금을 기다리는 사이 편집 권한을 잃으면 아무것도 바꾸지
 * 않는다(WP-3366). 겹침은 그 잠금을 쥔 채 변경하고 요청이 기다리는 것을 확인해 강제한다.
 */
class DriveTreeWaitPermissionRaceTest extends DrivePermissionRaceTestSupport {

  @Autowired DriveFolderRepository folderRepository;
  @Autowired DriveFileRepository fileRepository;
  @Autowired DriveBulkService bulkService;

  /** 원본 공간 루트의 파일. */
  private long file;

  /** 원본 공간의 폴더와 그 안 파일. */
  private long origin;

  private long inner;

  /** 원본 공간의 빈 폴더(이동 대상). */
  private long destination;

  @BeforeEach
  void seedItems() throws Exception {
    file = file(source, null, "a.txt");
    origin = folder(source, null, "원본");
    inner = file(source, origin, "in.txt");
    destination = folder(source, null, "대상");
  }

  @Test
  void folderRenameRejectedWhenMemberRemoved() throws Exception {
    assertRejected(removeFrom(source), rename(), DriveSpaceNotFoundException.class);
  }

  @Test
  void folderRenameRejectedWhenArchived() throws Exception {
    assertRejected(archiveSource(), rename(), DriveForbiddenException.class);
  }

  @Test
  void folderMoveRejectedWhenMemberRemoved() throws Exception {
    assertRejected(removeFrom(source), move(), DriveFolderNotFoundException.class);
  }

  @Test
  void folderMoveRejectedWhenDowngraded() throws Exception {
    assertRejected(downgradeIn(source), move(), DriveForbiddenException.class);
  }

  @Test
  void folderRenameRejectedWhenRemovedWhileWaitingForFolderRow() throws Exception {
    assertRejected(
        shareLockOrigin(), removeFrom(source), rename(), DriveSpaceNotFoundException.class);
  }

  @Test
  void folderMoveRejectedWhenRemovedWhileWaitingForFolderRow() throws Exception {
    assertRejected(
        shareLockOrigin(), removeFrom(source), move(), DriveFolderNotFoundException.class);
  }

  @Test
  void restoreFileRejectedWhenRemovedWhileWaitingForParentFolderRow() throws Exception {
    fileService.delete(owner, inner);
    assertRejected(
        () -> folderRepository.lockLiveSubtree(origin),
        removeFrom(source),
        done(() -> trashService.restoreFile(editor, inner)),
        DriveNotInTrashException.class);
  }

  @Test
  void folderDeleteRejectedWhenMemberRemoved() throws Exception {
    assertRejected(removeFrom(source), delete(), DriveSpaceNotFoundException.class);
  }

  @Test
  void folderDeleteRejectedWhenDowngraded() throws Exception {
    assertRejected(downgradeIn(source), delete(), DriveForbiddenException.class);
  }

  @Test
  void folderDeleteRolledBackWhenRemovedWhileWaitingForFileRow() throws Exception {
    assertRejected(
        lockFile(inner), removeFrom(source), delete(), DriveSpaceNotFoundException.class);
  }

  @Test
  void bulkDeleteRejectedWhenMemberRemoved() throws Exception {
    assertRejected(
        removeFrom(source),
        done(() -> bulkService.bulkDelete(editor, source, List.of(file), List.of(origin))),
        DriveSpaceNotFoundException.class);
  }

  @Test
  void bulkDeleteOfFilesRejectedWhenRemovedWhileWaitingForFileRow() throws Exception {
    assertRejected(
        lockFile(file),
        removeFrom(source),
        done(() -> bulkService.bulkDelete(editor, source, List.of(file), List.of())),
        DriveSpaceNotFoundException.class);
  }

  @Test
  void restoreFolderRejectedWhenMemberRemoved() throws Exception {
    folderService.delete(owner, origin);
    assertRejected(
        removeFrom(source),
        done(() -> trashService.restoreFolder(editor, origin)),
        DriveNotInTrashException.class);
  }

  @Test
  void restoreFileRejectedWhenMemberRemoved() throws Exception {
    fileService.delete(owner, file);
    assertRejected(
        removeFrom(source),
        done(() -> trashService.restoreFile(editor, file)),
        DriveNotInTrashException.class);
  }

  @Test
  void purgeFolderRejectedWhenMemberRemoved() throws Exception {
    folderService.delete(owner, origin);
    assertRejected(
        removeFrom(source),
        done(() -> trashService.purgeFolder(editor, origin)),
        DriveNotInTrashException.class);
  }

  @Test
  void purgeFileRejectedWhenMemberRemoved() throws Exception {
    fileService.delete(owner, file);
    assertRejected(
        removeFrom(source),
        done(() -> trashService.purgeFile(editor, file)),
        DriveNotInTrashException.class);
  }

  @Test
  void purgeFileRejectedWhenDowngraded() throws Exception {
    fileService.delete(owner, file);
    assertRejected(
        downgradeIn(source),
        done(() -> trashService.purgeFile(editor, file)),
        DriveForbiddenException.class);
  }

  @Test
  void emptyTrashRejectedWhenMemberRemoved() throws Exception {
    fileService.delete(owner, file);
    folderService.delete(owner, origin);
    assertRejected(
        removeFrom(source),
        done(() -> trashService.emptyTrash(editor, source)),
        DriveSpaceNotFoundException.class);
  }

  @Test
  void transferMoveRejectedWhenRemovedFromSourceWhileWaitingForFileRow() throws Exception {
    assertRejected(
        lockFile(file), removeFrom(source), transferMove(), DriveSpaceNotFoundException.class);
  }

  @Test
  void transferMoveRejectedWhenRemovedFromTargetWhileWaitingForFileRow() throws Exception {
    assertRejected(
        lockFile(file), removeFrom(target), transferMove(), DriveSpaceNotFoundException.class);
  }

  @Test
  void restoreFolderRejectedWhenRemovedWhileWaitingForParentFolderRow() throws Exception {
    long child = folder(source, origin, "안쪽");
    folderService.delete(owner, child);
    assertRejected(
        () -> folderRepository.lockLiveSubtree(origin),
        removeFrom(source),
        done(() -> trashService.restoreFolder(editor, child)),
        DriveNotInTrashException.class);
  }

  @Test
  void purgeFileRejectedWhenRemovedWhileWaitingForFileRow() throws Exception {
    fileService.delete(owner, file);
    assertRejected(
        lockTrashedFile(file),
        removeFrom(source),
        done(() -> trashService.purgeFile(editor, file)),
        DriveNotInTrashException.class);
  }

  @Test
  void purgeFolderRejectedWhenRemovedWhileWaitingForFileRow() throws Exception {
    folderService.delete(owner, origin);
    assertRejected(
        lockTrashedFile(inner),
        removeFrom(source),
        done(() -> trashService.purgeFolder(editor, origin)),
        DriveNotInTrashException.class);
  }

  @Test
  void emptyTrashRejectedWhenRemovedWhileWaitingForFileRow() throws Exception {
    fileService.delete(owner, file);
    assertRejected(
        lockTrashedFile(file),
        removeFrom(source),
        done(() -> trashService.emptyTrash(editor, source)),
        DriveSpaceNotFoundException.class);
  }

  @Test
  void transferMoveRejectedWhenRemovedWhileWaitingForShareLinkRow() throws Exception {
    shareFile(file, "EXTERNAL");
    assertRejected(
        lockShareLinks(file),
        removeFrom(source),
        transferMove(),
        DriveSpaceNotFoundException.class);
  }

  @Test
  void folderMoveSucceedsWhenNothingChanged() throws Exception {
    Object result = whileRequestWaits(lockTree(), () -> {}, move());
    assertThat(result).isEqualTo("done");
    assertThat(folderPlace(origin)).isEqualTo(new Place(source, destination));
  }

  @Test
  void folderDeleteSucceedsWhenNothingChanged() throws Exception {
    Object result = whileRequestWaits(lockTree(), () -> {}, delete());
    assertThat(result).isEqualTo("done");
    assertThat(liveFolders(source)).isEqualTo(1);
    assertThat(liveFiles(source)).isEqualTo(1);
  }

  /**
   * 공간 구조 잠금을 기다리는 사이 change 가 커밋되는 {@link #assertRejected(Runnable, Runnable, Callable, Class)}.
   */
  private void assertRejected(Runnable change, Callable<Object> request, Class<?> expected)
      throws Exception {
    assertRejected(lockTree(), change, request, expected);
  }

  /** 요청이 lock 을 기다리는 사이 change 가 커밋되면 expected 로 거절되고, 두 공간의 폴더·파일이 그대로다. */
  private void assertRejected(
      Runnable lock, Runnable change, Callable<Object> request, Class<?> expected)
      throws Exception {
    List<String> before = contents();

    Object result = whileRequestWaits(lock, change, request);

    assertThat(result).isInstanceOf(expected);
    assertThat(contents()).isEqualTo(before);
  }

  private Runnable lockTree() {
    return () -> folderRepository.lockSpaceTree(source);
  }

  /** 업로드처럼 폴더 행을 공유 잠금으로 쥔다 — 트리 잠금 뒤의 UPDATE 가 여기서 기다린다. */
  private Runnable shareLockOrigin() {
    return () -> folderRepository.lockLiveSpaceId(origin).orElseThrow();
  }

  private Runnable lockFile(long fileId) {
    return () -> fileRepository.lockActiveRow(fileId).orElseThrow();
  }

  /** 휴지통 파일 행을 쥔다 — 영구 삭제의 DELETE 가 여기서 기다린다. */
  private Runnable lockTrashedFile(long fileId) {
    return () ->
        baseDsl.selectFrom(DRIVE_FILE).where(DRIVE_FILE.ID.eq(fileId)).forUpdate().fetchSingle();
  }

  /** 파일의 공유 링크 행을 쥔다 — 공간 간 이동이 파일을 옮긴 뒤 링크를 끊을 때 여기서 기다린다. */
  private Runnable lockShareLinks(long fileId) {
    return () ->
        baseDsl
            .selectFrom(DRIVE_SHARE_LINK)
            .where(DRIVE_SHARE_LINK.DRIVE_FILE_ID.eq(fileId))
            .forUpdate()
            .fetchSingle();
  }

  private Callable<Object> rename() {
    return done(() -> folderService.rename(editor, origin, "새 이름"));
  }

  private Callable<Object> move() {
    return done(() -> folderService.move(editor, origin, destination));
  }

  private Callable<Object> delete() {
    return done(() -> folderService.delete(editor, origin));
  }

  private Callable<Object> transferMove() {
    return () -> transfers.moveFile(editor, file, target, null).orElseThrow();
  }

  /** 반환값 없는 요청 — 끝까지 가면 "done". */
  private static Callable<Object> done(Runnable request) {
    return () -> {
      request.run();
      return "done";
    };
  }

  /** 두 공간의 폴더·파일 행(이름·위치·휴지통 여부). */
  private List<String> contents() {
    return callInTenant(
        1L,
        () -> {
          List<String> rows =
              baseDsl
                  .select(
                      DRIVE_FOLDER.ID,
                      DRIVE_FOLDER.SPACE_ID,
                      DRIVE_FOLDER.PARENT_ID,
                      DRIVE_FOLDER.NAME,
                      DRIVE_FOLDER.TRASHED_AT)
                  .from(DRIVE_FOLDER)
                  .where(DRIVE_FOLDER.SPACE_ID.in(source, target))
                  .orderBy(DRIVE_FOLDER.ID)
                  .fetch(Record::toString);
          rows.addAll(
              baseDsl
                  .select(
                      DRIVE_FILE.ID,
                      DRIVE_FILE.SPACE_ID,
                      DRIVE_FILE.FOLDER_ID,
                      DRIVE_FILE.NAME,
                      DRIVE_FILE.TRASHED_AT)
                  .from(DRIVE_FILE)
                  .where(DRIVE_FILE.SPACE_ID.in(source, target))
                  .orderBy(DRIVE_FILE.ID)
                  .fetch(Record::toString));
          return rows;
        });
  }
}
