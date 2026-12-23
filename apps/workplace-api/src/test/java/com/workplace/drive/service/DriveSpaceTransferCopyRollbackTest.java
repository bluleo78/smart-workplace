package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doCallRealMethod;

import java.io.IOException;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/** 폴더 복사가 중간에 IOException 으로 끊기면 부분 복사가 남지 않는다(WP-3316). */
class DriveSpaceTransferCopyRollbackTest extends DriveSpaceTransferTestSupport {

  @MockitoSpyBean DriveBlobCopier blobCopier;

  @Test
  void sameSpaceFolderCopyLeavesNothingOnIoFailure() throws Exception {
    long d = folderWithTwoFiles();
    long dest = folder(source, null, "dest");
    failOnSecondBlob();

    assertThatThrownBy(() -> folderService.copy(owner, d, dest)).isInstanceOf(IOException.class);

    assertThat(folderCount(source)).isEqualTo(2);
    assertThat(fileCount(source)).isEqualTo(2);
  }

  @Test
  void crossSpaceFolderCopyLeavesNothingOnIoFailure() throws Exception {
    long d = folderWithTwoFiles();
    failOnSecondBlob();

    assertThatThrownBy(() -> transfers.copyFolder(owner, d, target, null))
        .isInstanceOf(IOException.class);

    assertThat(folderCount(target)).isZero();
    assertThat(fileCount(target)).isZero();
  }

  private long folderWithTwoFiles() throws Exception {
    long d = folder(source, null, "D");
    file(source, d, "a.txt");
    file(source, d, "b.txt");
    return d;
  }

  /** 첫 파일은 실제로 복제하고 두 번째에서 디스크 오류를 낸다. */
  private void failOnSecondBlob() throws IOException {
    doCallRealMethod()
        .doThrow(new IOException("디스크 오류"))
        .when(blobCopier)
        .copy(anyLong(), anyLong());
  }

  private int folderCount(long spaceId) {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(DRIVE_FOLDER, DRIVE_FOLDER.SPACE_ID.eq(spaceId)));
  }

  private int fileCount(long spaceId) {
    return callInTenant(1L, () -> baseDsl.fetchCount(DRIVE_FILE, DRIVE_FILE.SPACE_ID.eq(spaceId)));
  }
}
