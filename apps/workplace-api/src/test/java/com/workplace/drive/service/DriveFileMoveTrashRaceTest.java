package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.repository.DriveFolderRepository;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;

/**
 * 파일 이동과 폴더 삭제의 동시 경합 — 폴더 삭제가 먼저 파일을 휴지통에 표시·커밋했으면, 잠금을 기다리던 이동은 그 파일을 덮어쓰지 않고 404 로 끝난다(WP-2894).
 * 경합은 한 트랜잭션(A)이 행을 쥔 채 멈추고 이동(B)이 잠금 대기에 들어선 뒤 A 가 커밋하는 순서로 만든다. 폴더 이동도 같다 — 상위 폴더 삭제가 먼저 커밋했으면 공간
 * 구조 잠금을 기다리던 하위 폴더 이동은 404 로 끝난다.
 */
class DriveFileMoveTrashRaceTest extends DriveTrashRaceTestSupport {

  @Autowired DriveFolderRepository folderRepository;

  @Override
  protected String spacePrefix() {
    return "파일이동휴지통경합_";
  }

  private long upload(Long folderId, String name) throws Exception {
    return fileService
        .upload(
            ownerId,
            spaceId,
            folderId,
            new MockMultipartFile("file", name, "text/plain", "x".getBytes()))
        .id();
  }

  /** 새 휴지통 op id 를 받는다. */
  private long newOp() {
    return baseDsl
        .select(DSL.field("nextval('drive_trash_op_seq')", Long.class))
        .fetchOne(0, Long.class);
  }

  /** table(drive_folder·drive_file)의 행을 op 로 휴지통에 표시한다(폴더 삭제가 행을 UPDATE 하는 것을 흉내 낸다). */
  private void markTrashed(String table, long id, long op, boolean root) {
    baseDsl.execute(
        "UPDATE "
            + table
            + " SET trashed_at = now(), trash_op_id = "
            + op
            + ", trash_root = "
            + root
            + " WHERE id = "
            + id);
  }

  private Long folderOp(long id) {
    return readInTenant(
        () ->
            baseDsl
                .select(DRIVE_FOLDER.TRASH_OP_ID)
                .from(DRIVE_FOLDER)
                .where(DRIVE_FOLDER.ID.eq(id))
                .fetchOne(DRIVE_FOLDER.TRASH_OP_ID));
  }

  private Long fileOp(long id) {
    return readInTenant(
        () ->
            baseDsl
                .select(DRIVE_FILE.TRASH_OP_ID)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.ID.eq(id))
                .fetchOne(DRIVE_FILE.TRASH_OP_ID));
  }

  private boolean folderRoot(long id) {
    return readInTenant(
        () ->
            baseDsl.fetchExists(
                baseDsl
                    .selectFrom(DRIVE_FOLDER)
                    .where(DRIVE_FOLDER.ID.eq(id))
                    .and(DRIVE_FOLDER.TRASH_ROOT.isTrue())));
  }

  private boolean fileRoot(long id) {
    return readInTenant(
        () ->
            baseDsl.fetchExists(
                baseDsl
                    .selectFrom(DRIVE_FILE)
                    .where(DRIVE_FILE.ID.eq(id))
                    .and(DRIVE_FILE.TRASH_ROOT.isTrue())));
  }

  /**
   * 폴더 삭제(A)가 폴더 F·파일 Z 를 같은 op 로 휴지통 표시한 채 커밋 전에 B 의 이동이 Z 의 행 잠금을 기다린다. A 커밋 뒤 B 는 404 이고 Z 는 F
   * 안의 휴지통 상태(op·trash_root=false)를 그대로 유지한다(WP-2894).
   */
  @Test
  void 폴더_삭제가_먼저_커밋되면_이동은_404이고_파일은_휴지통에_그대로() throws Exception {
    long f = folder(null, "F");
    long z = upload(f, "z.txt");
    long op = newOp();
    Object result =
        holdThenRun(
            () -> {
              // 폴더 삭제가 한 op 로 F(최상위)·Z 를 표시한 것을 흉내 낸다 — UPDATE 로 행 잠금을 쥔다.
              markTrashed("drive_folder", f, op, true);
              markTrashed("drive_file", z, op, false);
            },
            () -> fileService.move(ownerId, z, null));
    assertThat(result).isInstanceOf(DriveFileNotFoundException.class);
    // Z 는 F 안에 그대로 있고, A 의 op 로 휴지통 표시된 채이며, 최상위가 아니다.
    assertThat(
            readInTenant(
                () ->
                    baseDsl
                        .select(DRIVE_FILE.FOLDER_ID)
                        .from(DRIVE_FILE)
                        .where(DRIVE_FILE.ID.eq(z))
                        .fetchOne(DRIVE_FILE.FOLDER_ID)))
        .isEqualTo(f);
    assertThat(fileOp(z)).isEqualTo(op);
    assertThat(fileRoot(z)).isFalse();
  }

  /**
   * 상위 폴더 삭제(A)가 공간 구조 잠금을 쥔 채 P(최상위)·S(하위)를 한 op 로 휴지통 표시하고, 커밋 전에 B 의 S 이동이 그 잠금(advisory)을 기다린다.
   * A 커밋 뒤 B 는 404 이고 S 는 P 밑에 같은 op·trash_root=false 로 그대로 남아 P 복원에 딸려 간다(WP-2894).
   */
  @Test
  void 부모_폴더_삭제가_먼저_커밋되면_하위_폴더_이동은_404이고_휴지통에_그대로() throws Exception {
    long p = folder(null, "P");
    long sub = folder(p, "S");
    long op = newOp();
    Object result =
        holdThenRun(
            () -> {
              // 폴더 삭제처럼 공간 구조 잠금을 먼저 쥐고, 한 op 로 P(최상위)·S(하위)를 표시한다.
              folderRepository.lockSpaceTree(spaceId);
              markTrashed("drive_folder", p, op, true);
              markTrashed("drive_folder", sub, op, false);
            },
            () -> folderService.move(ownerId, sub, null));
    assertThat(result).isInstanceOf(DriveFolderNotFoundException.class);
    // S 는 P 밑에 그대로 있고, A 의 op 로 휴지통 표시된 채이며, 최상위가 아니다.
    assertThat(
            readInTenant(
                () ->
                    baseDsl
                        .select(DRIVE_FOLDER.PARENT_ID)
                        .from(DRIVE_FOLDER)
                        .where(DRIVE_FOLDER.ID.eq(sub))
                        .fetchOne(DRIVE_FOLDER.PARENT_ID)))
        .isEqualTo(p);
    assertThat(folderOp(sub)).isEqualTo(op);
    assertThat(folderRoot(sub)).isFalse();
  }

  /** 경합 없음 — 이동이 먼저 끝나면 뒤이은 폴더 삭제는 이미 폴더 밖으로 나간 파일을 휴지통에 보내지 않는다. */
  @Test
  void 이동이_먼저면_파일은_살아_남는다() throws Exception {
    long f = folder(null, "F");
    long z = upload(f, "z.txt");
    fileService.move(ownerId, z, null);
    folderService.delete(ownerId, f);
    assertThat(fileTrashed(z)).isFalse();
    assertThat(
            readInTenant(
                () ->
                    baseDsl.fetchExists(
                        baseDsl
                            .selectFrom(DRIVE_FILE)
                            .where(DRIVE_FILE.ID.eq(z))
                            .and(DRIVE_FILE.FOLDER_ID.isNull()))))
        .isTrue();
  }
}
