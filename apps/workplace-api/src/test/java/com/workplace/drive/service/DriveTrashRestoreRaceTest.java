package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.drive.exception.DriveNotInTrashException;
import com.workplace.drive.repository.DriveFolderRepository;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;

/**
 * 휴지통 복원과 공간 구조 변경이 겹칠 때(WP-2547) — 복원은 공간 구조 잠금을 먼저 잡고 휴지통 상태를 다시 읽는다.
 *
 * <p>고치기 전에는 부모 생존 확인 뒤에 잠금 없이 되살려, 그 사이 부모가 삭제되면 복원된 항목이 휴지통 부모 아래 살아 남았다(어디에도 보이지 않음). A 가 공간 잠금을
 * 쥔 채 멈춘 사이 B(복원)를 보내, B 가 잠금을 기다린 뒤 A 가 커밋한 상태로 판정하는지 결정적으로 확인한다. B 가 잠금을 기다리지 않으면 대기 확인이 시간 초과로
 * 실패한다.
 */
class DriveTrashRestoreRaceTest extends DriveTrashRaceTestSupport {

  @Autowired DriveFolderRepository folderRepo;

  @Override
  protected String spacePrefix() {
    return "복원경합_";
  }

  @Test
  void restoreFolder_whileParentDeleted_restoresToRoot() throws Exception {
    long p = folder(null, "P");
    long c = folder(p, "C");
    folderService.delete(ownerId, c);
    Object r =
        holdThenRun(
            // A: 실제 폴더 삭제로 부모 P 를 휴지통으로 보내고 커밋 전에 멈춘다.
            () -> folderService.delete(ownerId, p), () -> trashService.restoreFolder(ownerId, c));
    assertThat(r).isEqualTo("done");
    var row =
        readInTenant(
            () -> baseDsl.selectFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.ID.eq(c)).fetchOne());
    assertThat(row.getTrashedAt()).isNull();
    assertThat(row.getParentId()).isNull();
    assertThat(folderTrashed(p)).isTrue();
  }

  /**
   * 반대 차례 — 복원(A)이 C 를 P 아래로 되살린 채 커밋 전에 멈추고 P 삭제(B)가 기다린 뒤 이어지면, 되살린 C 도 P 와 같은 휴지통 묶음으로 표시된다(살아
   * 있는 채 휴지통 부모 아래 남지 않는다, WP-2547).
   */
  @Test
  void restoreFolder_thenParentDeleted_childTrashedWithParent() throws Exception {
    long p = folder(null, "P");
    long c = folder(p, "C");
    folderService.delete(ownerId, c);
    Object r =
        holdThenRun(
            () -> trashService.restoreFolder(ownerId, c), () -> folderService.delete(ownerId, p));
    assertThat(r).isEqualTo("done");
    var rows =
        readInTenant(
            () ->
                baseDsl
                    .select(
                        DRIVE_FOLDER.ID,
                        DRIVE_FOLDER.TRASHED_AT,
                        DRIVE_FOLDER.TRASH_OP_ID,
                        DRIVE_FOLDER.PARENT_ID)
                    .from(DRIVE_FOLDER)
                    .where(DRIVE_FOLDER.ID.in(p, c))
                    .fetchMap(DRIVE_FOLDER.ID));
    assertThat(rows.get(c).get(DRIVE_FOLDER.PARENT_ID)).isEqualTo(p);
    assertThat(rows.get(c).get(DRIVE_FOLDER.TRASHED_AT)).isNotNull();
    assertThat(rows.get(c).get(DRIVE_FOLDER.TRASH_OP_ID))
        .isEqualTo(rows.get(p).get(DRIVE_FOLDER.TRASH_OP_ID));
  }

  @Test
  void restoreFolder_alreadyRestoredWhileWaiting_isNotInTrash() throws Exception {
    long c = folder(null, "C");
    folderService.delete(ownerId, c);
    Object r =
        holdThenRun(
            () -> {
              // A: 공간 잠금을 쥔 채 C 를 먼저 되살린 상태로 만든다.
              folderRepo.lockSpaceTree(spaceId);
              baseDsl.execute(
                  "UPDATE drive_folder SET trashed_at = NULL, trash_op_id = NULL,"
                      + " trash_root = false WHERE id = ?",
                  c);
            },
            () -> trashService.restoreFolder(ownerId, c));
    assertThat(r).isInstanceOf(DriveNotInTrashException.class);
  }

  @Test
  void restoreFile_whileParentDeleted_restoresToRoot() throws Exception {
    long p = folder(null, "P");
    long f =
        fileService
            .upload(
                ownerId,
                spaceId,
                p,
                new MockMultipartFile("file", "a.txt", "text/plain", "hello".getBytes()))
            .id();
    bulkService.bulkDelete(ownerId, spaceId, List.of(f), List.of());
    Object r =
        holdThenRun(
            // A: 실제 폴더 삭제로 부모 P 를 휴지통으로 보내고 커밋 전에 멈춘다.
            () -> folderService.delete(ownerId, p), () -> trashService.restoreFile(ownerId, f));
    assertThat(r).isEqualTo("done");
    var row =
        readInTenant(() -> baseDsl.selectFrom(DRIVE_FILE).where(DRIVE_FILE.ID.eq(f)).fetchOne());
    assertThat(row.getTrashedAt()).isNull();
    assertThat(row.getFolderId()).isNull();
    assertThat(folderTrashed(p)).isTrue();
  }

  /** 공간 잠금을 잡지 않는 바깥 삭제(직접 DELETE)가 먼저 커밋되면 복원은 행을 하나도 바꾸지 못한다 — 성공·알림 없이 404 로 끝나야 한다(WP-2551). */
  @Test
  void restoreFolder_whilePurgedWithoutLock_isNotInTrash() throws Exception {
    long c = folder(null, "C");
    folderService.delete(ownerId, c);
    Object r =
        holdThenRun(
            // A: 잠금 없이 휴지통 폴더 행을 직접 지우고 커밋 전에 멈춘다. B 는 UPDATE 에서 행 잠금을 기다린다.
            () -> baseDsl.deleteFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.ID.eq(c)).execute(),
            () -> trashService.restoreFolder(ownerId, c));
    assertThat(r).isInstanceOf(DriveNotInTrashException.class);
    assertThat(folderExists(c)).isFalse();
  }

  /** 파일판 — 잠금 없는 직접 삭제 뒤의 복원도 404 로 끝난다(WP-2551). */
  @Test
  void restoreFile_whilePurgedWithoutLock_isNotInTrash() throws Exception {
    long f = uploadTrashed();
    Object r =
        holdThenRun(
            () -> baseDsl.deleteFrom(DRIVE_FILE).where(DRIVE_FILE.ID.eq(f)).execute(),
            () -> trashService.restoreFile(ownerId, f));
    assertThat(r).isInstanceOf(DriveNotInTrashException.class);
    assertThat(fileExists(f)).isFalse();
  }
}
