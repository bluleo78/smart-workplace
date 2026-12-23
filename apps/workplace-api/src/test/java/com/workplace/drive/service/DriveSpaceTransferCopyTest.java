package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.Mockito.clearInvocations;

import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.DriveFolderResponse;
import com.workplace.drive.exception.DriveDuplicateNameException;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.exception.DriveSpaceNotFoundException;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.support.ResourceChangedCapture;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** 공간을 넘는 복사(WP-3316) — 원본은 그대로, 링크·연결·휴지통 항목은 따라가지 않는다. */
class DriveSpaceTransferCopyTest extends DriveSpaceTransferTestSupport {

  @Autowired SseRegistry registry;

  @Test
  void copiesFileAndFolderAcrossSpaces() throws Exception {
    long f = file(source, null, "a.txt", "v1");
    file(source, null, "a.txt", "v2!");
    long d = folder(source, null, "자료");
    long sub = folder(source, d, "하위");
    file(source, sub, "b.txt");
    long gone = file(source, d, "gone.txt");
    long goneFolder = folder(source, d, "버림");
    fileService.delete(owner, gone);
    folderService.delete(owner, goneFolder);
    clearInvocations(registry);

    // 대상 폴더 없음(null) = 대상 공간의 루트
    DriveFileResponse copiedFile = transfers.copyFile(owner, f, target, null).orElseThrow();
    DriveFolderResponse copiedFolder = transfers.copyFolder(owner, d, target, null).orElseThrow();

    assertThat(copiedFile.id()).isNotEqualTo(f);
    assertThat(copiedFile.sizeBytes()).isEqualTo(3);
    assertThat(copiedFile.versionCount()).isEqualTo(1);
    assertThat(filePlace(copiedFile.id())).isEqualTo(new Place(target, null));
    assertThat(folderPlace(copiedFolder.id())).isEqualTo(new Place(target, null));
    assertThat(folderNames(target)).containsExactlyInAnyOrder("자료", "하위");
    assertThat(fileNames(target)).containsExactlyInAnyOrder("a.txt", "b.txt");
    // 원본은 그대로
    assertThat(filePlace(f)).isEqualTo(new Place(source, null));
    assertThat(folderPlace(d)).isEqualTo(new Place(source, null));
    assertThat(folderPlace(sub)).isEqualTo(new Place(source, d));
    // 알림은 대상 공간만
    assertThat(ResourceChangedCapture.all(registry, p -> isDrive(p, target))).hasSize(2);
    assertThat(ResourceChangedCapture.all(registry, p -> isDrive(p, source))).isEmpty();
  }

  @Test
  void copyKeepsSourceLinksAndCreatesNone() throws Exception {
    long f = file(source, null, "a.txt");
    long d = folder(source, null, "D");
    long inner = file(source, d, "b.txt");
    shareFile(f, "EXTERNAL");
    shareFolder(d, "INTERNAL");
    shareFile(inner, "INTERNAL");
    link(f, 1L);
    link(inner, 2L);

    long copied = transfers.copyFile(owner, f, target, null).orElseThrow().id();
    transfers.copyFolder(owner, d, target, null);

    assertThat(shareLinkCount(source, false)).isEqualTo(3);
    assertThat(shareLinkCount(source, true)).isZero();
    assertThat(shareLinkCount(target, false)).isZero();
    assertThat(shareLinkCount(target, true)).isZero();
    assertThat(linkedSpaces(copied)).isEmpty();
    assertThat(linkedSpaces(f)).containsExactly((Long) null);
  }

  @Test
  void copyNameClashRejected() throws Exception {
    long f = file(source, null, "a.txt");
    long d = folder(source, null, "D");
    file(source, d, "b.txt");
    file(target, null, "a.txt");
    folder(target, null, "D");

    assertThatThrownBy(() -> transfers.copyFile(owner, f, target, null))
        .isInstanceOf(DriveDuplicateNameException.class);
    assertThatThrownBy(() -> transfers.copyFolder(owner, d, target, null))
        .isInstanceOf(DriveDuplicateNameException.class);
    assertThat(fileNames(target)).containsExactly("a.txt");
    assertThat(folderNames(target)).containsExactly("D");
  }

  /** 원본·대상 모두 편집 권한이 필요하고, 볼 수 없는 것은 없는 것과 같은 404. */
  @Test
  void copyWithoutTargetPermissionRejected() throws Exception {
    long f = file(source, null, "a.txt");
    long d = folder(source, null, "D");
    long elsewhere = folder(source, null, "E");
    long mover = user();
    spaceService.addMember(owner, source, mover, "EDITOR");

    Throwable hidden = catchThrowable(() -> transfers.copyFile(mover, f, target, null));
    Throwable absent = catchThrowable(() -> transfers.copyFile(mover, f, 999_999_999L, null));
    assertThat(hidden).isInstanceOf(DriveSpaceNotFoundException.class);
    assertThat(absent).isInstanceOf(DriveSpaceNotFoundException.class);
    assertThatThrownBy(() -> transfers.copyFolder(mover, d, target, null))
        .isInstanceOf(DriveSpaceNotFoundException.class);

    spaceService.addMember(owner, target, mover, "VIEWER");
    assertThatThrownBy(() -> transfers.copyFile(mover, f, target, null))
        .isInstanceOf(DriveForbiddenException.class);
    assertThatThrownBy(() -> transfers.copyFolder(mover, d, target, null))
        .isInstanceOf(DriveForbiddenException.class);

    // 원본이 보기 권한뿐이면 403, 비멤버면 없는 항목과 같은 404
    long viewer = user();
    spaceService.addMember(owner, source, viewer, "VIEWER");
    spaceService.addMember(owner, target, viewer, "EDITOR");
    assertThatThrownBy(() -> transfers.copyFile(viewer, f, target, null))
        .isInstanceOf(DriveForbiddenException.class);
    long outsider = user();
    spaceService.addMember(owner, target, outsider, "EDITOR");
    assertThatThrownBy(() -> transfers.copyFile(outsider, f, target, null))
        .isInstanceOf(DriveFileNotFoundException.class);
    assertThatThrownBy(() -> transfers.copyFolder(outsider, d, target, null))
        .isInstanceOf(DriveFolderNotFoundException.class);

    // 다른 공간의 폴더는 대상으로 쓸 수 없다
    assertThatThrownBy(() -> transfers.copyFile(owner, f, target, elsewhere))
        .isInstanceOf(DriveFolderNotFoundException.class);
    assertThatThrownBy(() -> transfers.copyFolder(owner, d, target, elsewhere))
        .isInstanceOf(DriveFolderNotFoundException.class);
    assertThat(fileNames(target)).isEmpty();
    assertThat(folderNames(target)).isEmpty();
  }

  private List<String> fileNames(long spaceId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(DRIVE_FILE.NAME)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.SPACE_ID.eq(spaceId))
                .fetch(DRIVE_FILE.NAME));
  }

  private List<String> folderNames(long spaceId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(DRIVE_FOLDER.NAME)
                .from(DRIVE_FOLDER)
                .where(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
                .fetch(DRIVE_FOLDER.NAME));
  }

  private static boolean isDrive(Map<String, Object> p, long spaceId) {
    return "drive".equals(p.get("resource"))
        && String.valueOf(spaceId).equals(String.valueOf(p.get("spaceId")));
  }
}
