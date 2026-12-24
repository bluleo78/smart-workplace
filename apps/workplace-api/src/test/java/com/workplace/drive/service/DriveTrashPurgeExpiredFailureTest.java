package com.workplace.drive.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.doThrow;

import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.drive.repository.DriveFileVersionRepository;
import java.util.Collection;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/**
 * 휴지통 만료 정리에서 한 항목이 DB 오류가 아닌 예외로 실패해도 그 항목만 건너뛰고 나머지는 지우는지 본다(WP-2551 리뷰 후속). 전에는
 * DataAccessException 만 잡아, 파일 만료 처리의 다른 런타임 예외가 나면 그 테넌트의 남은 만료 항목이 모두 건너뛰어지고 매 회차 같은 항목에서 되풀이됐다.
 *
 * <p>실패는 이 테스트가 만든 항목의 blob id 가 든 호출에만 건다 — 같은 테넌트에 다른 테스트가 남긴 만료 항목이 있어도 결과가 흔들리지 않게.
 */
class DriveTrashPurgeExpiredFailureTest extends DriveTrashRaceTestSupport {

  /** 정한 항목의 만료 처리만 실패시키기 위해 저장소를 감싼다 — 그 밖의 호출은 실제 메서드로 간다. */
  @MockitoSpyBean DriveFileRepository driveFiles;

  @Autowired DriveFileVersionRepository versionRepo;

  @Override
  protected String spacePrefix() {
    return "PurgeFail";
  }

  /** 파일 하나의 만료 처리가 런타임 예외로 실패해도 정리는 던지지 않고, 다른 파일은 지워지며 실패한 파일은 휴지통에 남아 다음 회차를 기다린다. */
  @Test
  void purgeExpired_skipsOnlyTheFailingFile_onNonDbRuntimeException() throws Exception {
    long a = uploadTrashed();
    long b = uploadTrashed();
    failExpiryContaining(callInTenant(1L, () -> versionRepo.blobIdsForDriveFiles(List.of(a))));

    // 호출자 트랜잭션 없이 부른다(잡 경로와 같음) — 실패를 삼키고 다음 항목으로 가야 한다.
    trashService.purgeExpired(java.time.OffsetDateTime.now().plusDays(1));

    assertThat(fileTrashed(a)).as("실패한 파일은 휴지통에 남는다").isTrue();
    assertThat(fileExists(b)).as("다른 파일은 지워진다").isFalse();
  }

  /** 폴더 하나의 만료 처리가 실패해도 다른 폴더와 뒤따르는 파일 패스는 그대로 돈다. */
  @Test
  void purgeExpired_skipsOnlyTheFailingFolder_andStillRunsFilePass() throws Exception {
    long x = folder(null, "X");
    long inX = upload(x);
    folderService.delete(ownerId, x);
    long y = folder(null, "Y");
    folderService.delete(ownerId, y);
    long b = uploadTrashed();
    failExpiryContaining(callInTenant(1L, () -> versionRepo.blobIdsForDriveFiles(List.of(inX))));

    trashService.purgeExpired(java.time.OffsetDateTime.now().plusDays(1));

    assertThat(folderTrashed(x)).as("실패한 폴더는 휴지통에 남는다").isTrue();
    assertThat(folderExists(y)).as("다른 폴더는 지워진다").isFalse();
    assertThat(fileExists(b)).as("파일 패스도 돈다").isFalse();
  }

  /** 주어진 blob id 를 모두 담은 만료 처리 호출만 실패시킨다. */
  private void failExpiryContaining(Collection<Long> blobIds) {
    assertThat(blobIds).isNotEmpty();
    doThrow(new IllegalStateException("만료 처리 실패(테스트)"))
        .when(driveFiles)
        .expireFiles(argThat((Collection<Long> ids) -> ids != null && ids.containsAll(blobIds)));
  }

  /** 폴더 안에 파일을 올리고 그 id 를 돌려준다. */
  private long upload(long folderId) throws Exception {
    return fileService
        .upload(
            ownerId,
            spaceId,
            folderId,
            new MockMultipartFile("file", "in.txt", "text/plain", "hi".getBytes()))
        .id();
  }
}
