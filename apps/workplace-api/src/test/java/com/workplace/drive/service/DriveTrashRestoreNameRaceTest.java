package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.jooq.tables.records.DriveFileRecord;
import com.workplace.jooq.tables.records.DriveFolderRecord;
import com.workplace.support.RowLockWaits;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

/**
 * 휴지통 복원이 이름을 고른 뒤 되살리는 사이 같은 이름의 살아 있는 항목이 커밋되는 경합(WP-2552).
 *
 * <p>고치기 전에는 복원 UPDATE 가 활성 이름 유일 인덱스 위반(DuplicateKeyException)으로 500 이 났다. A 가 같은 이름의 살아 있는 항목을 넣고
 * 커밋 전에 멈춘 사이 B(복원)를 보내, B 가 그 행을 기다린 뒤 A 의 커밋/롤백 결과에 따라 이름을 다시 골라 되살리는지 결정적으로 확인한다.
 *
 * <p>WP-2733: 시드·정리·상태 읽기를 테넌트 1 트랜잭션으로 하는 {@link DriveTrashRaceTestSupport} 를 써, 풀 커넥션에 남은 다른 테넌트
 * GUC 에 RLS 가 속지 않게 한다.
 */
class DriveTrashRestoreNameRaceTest extends DriveTrashRaceTestSupport {

  @Override
  protected String spacePrefix() {
    return "이름경합_";
  }

  /** 파일 행을 테넌트 1 트랜잭션에서 읽는다(WP-2733). */
  private DriveFileRecord fileRow(long id) {
    return readInTenant(
        () -> baseDsl.selectFrom(DRIVE_FILE).where(DRIVE_FILE.ID.eq(id)).fetchOne());
  }

  /** 폴더 행을 테넌트 1 트랜잭션에서 읽는다(WP-2733). */
  private DriveFolderRecord folderRow(long id) {
    return readInTenant(
        () -> baseDsl.selectFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.ID.eq(id)).fetchOne());
  }

  private long upload(long folderId, String name) {
    try {
      return fileService
          .upload(
              ownerId,
              spaceId,
              folderId,
              new MockMultipartFile("file", name, "text/plain", "hello".getBytes()))
          .id();
    } catch (java.io.IOException e) {
      throw new java.io.UncheckedIOException(e);
    }
  }

  /** 폴더 P 에 a.txt 를 올렸다 지워 휴지통에 둔 파일 id. */
  private long trashedFileInP(long p) {
    long f = upload(p, "a.txt");
    bulkService.bulkDelete(ownerId, spaceId, List.of(f), List.of());
    return f;
  }

  @Test
  void restoreFile_sameNameCommittedWhileRestoring_restoresWithNewName() throws Exception {
    assertSameNameCommittedRestore();
  }

  /**
   * 같은 이름 커밋 경합 시나리오 본문 — 폴더 P 의 휴지통 a.txt 를 복원하는 사이 A 가 살아 있는 a.txt 를 올려 커밋하면 복원본은 "a.txt (복원됨)"
   * 으로 P 에 되살아나고 A 의 파일은 그대로다. 오염 회귀 테스트(WP-2733)와 함께 쓰려고 뽑았다.
   */
  private void assertSameNameCommittedRestore() throws Exception {
    long p = folder(null, "P");
    long f = trashedFileInP(p);
    long[] liveId = new long[1];
    Object r =
        RowLockWaits.race(
            txManager,
            1L,
            // A: P 에 살아 있는 a.txt 를 올리고 커밋 전에 멈춘다(휴지통 파일은 활성이 아니라 올라간다).
            () -> liveId[0] = upload(p, "a.txt"),
            () -> {
              trashService.restoreFile(ownerId, f);
              return "done";
            });
    assertThat(r).isEqualTo("done");
    var row = fileRow(f);
    // 확인 읽기가 RLS 에 걸리면 null 이다 — NPE 대신 분명한 단언 실패로 보이게 먼저 본다.
    assertThat(row).isNotNull();
    assertThat(row.getTrashedAt()).isNull();
    assertThat(row.getName()).isEqualTo("a.txt (복원됨)");
    assertThat(row.getFolderId()).isEqualTo(p);
    var live = fileRow(liveId[0]);
    assertThat(live).isNotNull();
    assertThat(live.getName()).isEqualTo("a.txt");
    assertThat(live.getTrashedAt()).isNull();
  }

  @Test
  void restoreFile_sameNameRolledBackWhileRestoring_keepsName() throws Exception {
    long p = folder(null, "P");
    long f = trashedFileInP(p);
    Object r =
        RowLockWaits.raceRollingBack(
            txManager,
            1L,
            // A: 같은 이름을 올리고 멈췄다가 롤백한다.
            () -> upload(p, "a.txt"),
            () -> {
              trashService.restoreFile(ownerId, f);
              return "done";
            });
    assertThat(r).isEqualTo("done");
    var row = fileRow(f);
    assertThat(row.getTrashedAt()).isNull();
    assertThat(row.getName()).isEqualTo("a.txt");
  }

  /**
   * 풀 커넥션의 세션 GUC(app.tenant_id)가 다른 테넌트(999)로 남아 있어도 경합 뒤 상태 확인이 행을 본다(WP-2733).
   *
   * <p>확인 읽기를 트랜잭션 밖에서 하면 풀에서 받은 커넥션의 남은 GUC 로 RLS 가 행을 걸러 null 이 된다. 읽기를 테넌트 1 트랜잭션({@code
   * readInTenant})에서 하므로 오염돼도 통과해야 한다.
   */
  @Test
  void restoreFile_sameNameCommitted_passesWithPollutedSessionTenant() throws Exception {
    // 준비(폴더·휴지통 파일)부터 확인 읽기까지 모두 오염 상태에서 돈다.
    withPollutedSessionTenant(this::assertSameNameCommittedRestore);
  }

  /**
   * 폴더 복원도 같은 경합에서 이름을 다시 골라 되살린다(WP-2552). 루트의 F(안에 c.txt)를 지운 뒤, A 가 같은 이름의 살아 있는 F 를 넣고 커밋 전에 멈춘
   * 사이 B 가 복원하면 "F (복원됨)" 으로 되살아나고 하위 파일도 함께 살아나야 한다.
   */
  @Test
  void restoreFolder_sameNameCommittedWhileRestoring_restoresWithNewNameAndChildren()
      throws Exception {
    long f = folder(null, "F");
    long c = upload(f, "c.txt");
    bulkService.bulkDelete(ownerId, spaceId, List.of(), List.of(f));
    Object r =
        RowLockWaits.race(
            txManager,
            1L,
            // A: 루트에 살아 있는 F 를 만들고 커밋 전에 멈춘다(휴지통 F 는 활성이 아니라 들어간다).
            () -> folder(null, "F"),
            () -> {
              trashService.restoreFolder(ownerId, f);
              return "done";
            });
    assertThat(r).isEqualTo("done");
    var row = folderRow(f);
    assertThat(row.getTrashedAt()).isNull();
    assertThat(row.getName()).isEqualTo("F (복원됨)");
    var child = fileRow(c);
    assertThat(child.getTrashedAt()).isNull();
  }
}
