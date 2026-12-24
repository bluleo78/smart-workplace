package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FILE_VERSION;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.DriveFolderResponse;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.exception.DriveSpaceNotFoundException;
import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.file.service.UploadSource;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;

/**
 * 업로드·새 버전·되돌리기·공간 간 복사가 용량 잠금을 기다리는 사이 편집 권한을 잃으면 아무것도 바꾸지 않는다(WP-3366). 겹침은 테넌트 용량 잠금을 쥔 채 변경하고
 * 요청이 그 잠금을 기다리는 것을 확인해 강제한다.
 */
class DriveQuotaWaitPermissionRaceTest extends DrivePermissionRaceTestSupport {

  @Autowired DriveQuotaService quota;
  @Autowired DriveFileRepository fileRepository;

  /** 원본 공간 루트의 파일 a.txt(버전 1). */
  private long file;

  /** 원본 공간의 폴더(안에 파일 하나). */
  private long origin;

  @BeforeEach
  void seedItems() throws Exception {
    file = file(source, null, "a.txt");
    origin = folder(source, null, "원본");
    file(source, origin, "in.txt");
  }

  @Test
  void uploadRejectedWhenMemberRemoved() throws Exception {
    assertRejected(removeFrom(source), upload("new.txt"), DriveSpaceNotFoundException.class);
  }

  @Test
  void uploadRejectedWhenDowngraded() throws Exception {
    assertRejected(downgradeIn(source), upload("new.txt"), DriveForbiddenException.class);
  }

  @Test
  void uploadRejectedWhenArchived() throws Exception {
    assertRejected(archiveSource(), upload("new.txt"), DriveForbiddenException.class);
  }

  @Test
  void sameNameUploadRejectedWhenMemberRemoved() throws Exception {
    assertRejected(removeFrom(source), upload("a.txt"), DriveSpaceNotFoundException.class);
  }

  @Test
  void newVersionRejectedWhenMemberRemoved() throws Exception {
    assertRejected(removeFrom(source), newVersion(), DriveFileNotFoundException.class);
  }

  @Test
  void newVersionRejectedWhenArchived() throws Exception {
    assertRejected(archiveSource(), newVersion(), DriveForbiddenException.class);
  }

  @Test
  void newVersionRejectedWhenRemovedWhileWaitingForFileRow() throws Exception {
    assertRejected(
        () -> fileRepository.lockActiveRow(file).orElseThrow(),
        removeFrom(source),
        newVersion(),
        DriveFileNotFoundException.class);
  }

  @Test
  void rollbackRejectedWhenMemberRemoved() throws Exception {
    file(source, null, "a.txt", "v2");
    assertRejected(removeFrom(source), rollback(), DriveFileNotFoundException.class);
  }

  @Test
  void rollbackRejectedWhenArchived() throws Exception {
    file(source, null, "a.txt", "v2");
    assertRejected(archiveSource(), rollback(), DriveForbiddenException.class);
  }

  @Test
  void fileTransferCopyRejectedWhenRemovedFromSource() throws Exception {
    assertRejected(removeFrom(source), copyFile(), DriveSpaceNotFoundException.class);
  }

  @Test
  void fileTransferCopyRejectedWhenRemovedFromTarget() throws Exception {
    assertRejected(removeFrom(target), copyFile(), DriveSpaceNotFoundException.class);
  }

  @Test
  void fileTransferCopyRejectedWhenDowngradedInTarget() throws Exception {
    assertRejected(downgradeIn(target), copyFile(), DriveForbiddenException.class);
  }

  @Test
  void folderTransferCopyRejectedWhenRemovedFromSource() throws Exception {
    assertRejected(removeFrom(source), copyFolder(), DriveSpaceNotFoundException.class);
  }

  @Test
  void folderTransferCopyRejectedWhenRemovedFromTarget() throws Exception {
    assertRejected(removeFrom(target), copyFolder(), DriveSpaceNotFoundException.class);
  }

  @Test
  void folderTransferCopyRejectedWhenDowngradedInTarget() throws Exception {
    assertRejected(downgradeIn(target), copyFolder(), DriveForbiddenException.class);
  }

  @Test
  void uploadSucceedsWhenNothingChanged() throws Exception {
    Object result = whileRequestWaits(quota::lockTenant, () -> {}, upload("new.txt"));
    assertThat(result).isInstanceOf(DriveFileResponse.class);
    assertThat(liveFiles(source)).isEqualTo(3);
  }

  @Test
  void rollbackSucceedsWhenNothingChanged() throws Exception {
    file(source, null, "a.txt", "v2");
    Object result = whileRequestWaits(quota::lockTenant, () -> {}, rollback());
    assertThat(result).isInstanceOf(DriveFileResponse.class);
    assertThat(versionCount(source)).isEqualTo(4); // a.txt 3개 + in.txt 1개.
    // 현재 버전은 새 버전 3이고 내용은 v1("x")과 같은 크기다.
    assertThat(((DriveFileResponse) result).versionCount()).isEqualTo(3);
    assertThat(((DriveFileResponse) result).sizeBytes()).isEqualTo(1);
  }

  @Test
  void transferCopySucceedsWhenNothingChanged() throws Exception {
    assertThat(whileRequestWaits(quota::lockTenant, () -> {}, copyFile()))
        .isInstanceOf(DriveFileResponse.class);
    assertThat(whileRequestWaits(quota::lockTenant, () -> {}, copyFolder()))
        .isInstanceOf(DriveFolderResponse.class);
    assertThat(liveFiles(target)).isEqualTo(2);
    assertThat(liveFolders(target)).isEqualTo(1);
  }

  /** 용량 잠금을 기다리는 사이 change 가 커밋되는 {@link #assertRejected(Runnable, Runnable, Callable, Class)}. */
  private void assertRejected(Runnable change, Callable<Object> request, Class<?> expected)
      throws Exception {
    assertRejected(quota::lockTenant, change, request, expected);
  }

  /** 요청이 lock 을 기다리는 사이 change 가 커밋되면 expected 로 거절되고, 두 공간의 파일·폴더·버전 수가 그대로다. */
  private void assertRejected(
      Runnable lock, Runnable change, Callable<Object> request, Class<?> expected)
      throws Exception {
    Counts sourceBefore = counts(source);
    Counts targetBefore = counts(target);

    Object result = whileRequestWaits(lock, change, request);

    assertThat(result).isInstanceOf(expected);
    assertThat(counts(source)).isEqualTo(sourceBefore);
    assertThat(counts(target)).isEqualTo(targetBefore);
  }

  private Callable<Object> upload(String name) {
    return () ->
        fileService.upload(
            editor,
            source,
            null,
            new MockMultipartFile("file", name, "text/plain", "새 내용".getBytes()));
  }

  private Callable<Object> newVersion() {
    return () ->
        fileService.addVersion(
            editor, file, UploadSource.ofBytes("a.txt", "text/plain", "새 내용".getBytes()));
  }

  private Callable<Object> rollback() {
    return () -> fileService.rollback(editor, file, 1);
  }

  private Callable<Object> copyFile() {
    return () -> transfers.copyFile(editor, file, target, null).orElseThrow();
  }

  private Callable<Object> copyFolder() {
    return () -> transfers.copyFolder(editor, origin, target, null).orElseThrow();
  }

  /** 공간의 살아 있는 파일·폴더 수와 버전 수. */
  private record Counts(int files, int folders, int versions) {}

  private Counts counts(long spaceId) {
    return new Counts(liveFiles(spaceId), liveFolders(spaceId), versionCount(spaceId));
  }

  /** 그 공간 파일들의 버전 행 수. */
  private int versionCount(long spaceId) {
    return callInTenant(
        1L,
        () ->
            baseDsl.fetchCount(
                DRIVE_FILE_VERSION,
                DRIVE_FILE_VERSION.DRIVE_FILE_ID.in(
                    baseDsl
                        .select(DRIVE_FILE.ID)
                        .from(DRIVE_FILE)
                        .where(DRIVE_FILE.SPACE_ID.eq(spaceId)))));
  }
}
