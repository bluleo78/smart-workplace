package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.drive.dto.BulkMoveRequest.ExpectedSource;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveMoveSourceChangedException;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.PostgresTestContainer;
import com.workplace.support.RowLockWaits;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 벌크 이동 기대 출발 폴더 검사(WP-2522). 클래스 레벨 트랜잭션 없이 실행해 409 시 아무것도 옮기지 않았음을 DB 에서 직접 확인하고, 만든 행은
 * {@code @AfterEach} 에서 id 기반으로 지운다.
 */
class DriveBulkServiceExpectedSourceTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired DriveBulkService bulkService;
  @Autowired DriveFolderService folderService;
  @Autowired DriveSpaceService spaceService;

  private Long ownerId;
  private Long spaceId;
  private Long storedFileId;
  private Long otherSpaceId;

  @BeforeEach
  void setUp() {
    TenantContext.set(1L);
    String suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    ownerId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "bk_es_" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, "Es" + suffix)
            .set(USER.EMAIL, "bk_es_" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    spaceId = spaceService.createTeamSpace(ownerId, "팀_es_" + suffix).id();
  }

  @AfterEach
  void cleanup() {
    if (otherSpaceId != null) {
      dsl.deleteFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.SPACE_ID.eq(otherSpaceId)).execute();
      dsl.deleteFrom(DRIVE_SPACE_MEMBER)
          .where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(otherSpaceId))
          .execute();
      dsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(otherSpaceId)).execute();
    }
    if (spaceId != null) {
      dsl.deleteFrom(DRIVE_FILE).where(DRIVE_FILE.SPACE_ID.eq(spaceId)).execute();
      dsl.deleteFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.SPACE_ID.eq(spaceId)).execute();
      dsl.deleteFrom(DRIVE_SPACE_MEMBER).where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(spaceId)).execute();
      dsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(spaceId)).execute();
    }
    if (storedFileId != null) {
      dsl.deleteFrom(com.workplace.jooq.tables.File.FILE)
          .where(com.workplace.jooq.tables.File.FILE.ID.eq(storedFileId))
          .execute();
    }
    if (ownerId != null) {
      dsl.deleteFrom(USER).where(USER.ID.eq(ownerId)).execute();
    }
    TenantContext.clear();
  }

  private long folder(Long parent, String name) {
    return folderService.create(ownerId, spaceId, parent, name).id();
  }

  private Long parentOf(long folderId) {
    return dsl.select(DRIVE_FOLDER.PARENT_ID)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.ID.eq(folderId))
        .fetchOne(DRIVE_FOLDER.PARENT_ID);
  }

  /** 파일 행을 직접 넣는다(업로드 경로 없이). folder 가 null 이면 루트. */
  private long file(Long folder) {
    var F = com.workplace.jooq.tables.File.FILE;
    storedFileId =
        dsl.insertInto(F)
            .set(F.ORIGINAL_NAME, "a.txt")
            .set(F.STORED_NAME, "x-" + UUID.randomUUID())
            .set(F.MIME_TYPE, "text/plain")
            .set(F.SIZE_BYTES, 5L)
            .set(F.STORAGE_PATH, "/tmp/none-" + UUID.randomUUID())
            .set(F.UPLOADED_BY, ownerId)
            .set(F.CREATED_AT, OffsetDateTime.now())
            .returning(F.ID)
            .fetchOne()
            .getId();
    return dsl.insertInto(DRIVE_FILE)
        .set(DRIVE_FILE.SPACE_ID, spaceId)
        .set(DRIVE_FILE.FILE_ID, storedFileId)
        .set(DRIVE_FILE.FOLDER_ID, folder)
        .set(DRIVE_FILE.NAME, "a.txt")
        .returning(DRIVE_FILE.ID)
        .fetchOne()
        .getId();
  }

  private Long fileFolder(long driveFileId) {
    return dsl.select(DRIVE_FILE.FOLDER_ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.ID.eq(driveFileId))
        .fetchOne(DRIVE_FILE.FOLDER_ID);
  }

  @Test
  void 기대출발폴더와_같으면_이동() {
    long a = folder(null, "A_es");
    long b = folder(null, "B_es");
    long x = folder(a, "X_es");
    long f = file(a);

    bulkService.bulkMove(ownerId, spaceId, List.of(f), List.of(x), b, new ExpectedSource(a));

    assertThat(parentOf(x)).isEqualTo(b);
    assertThat(fileFolder(f)).isEqualTo(b);
  }

  @Test
  void 기대출발폴더와_다른_항목이_하나라도_있으면_409_아무것도_안옮김() {
    long a = folder(null, "A_es");
    long b = folder(null, "B_es");
    long c = folder(null, "C_es");
    long x = folder(a, "X_es");
    long y = folder(b, "Y_es");

    assertThatThrownBy(
            () ->
                bulkService.bulkMove(
                    ownerId, spaceId, List.of(), List.of(x, y), c, new ExpectedSource(a)))
        .isInstanceOf(DriveMoveSourceChangedException.class);

    assertThat(parentOf(x)).isEqualTo(a);
    assertThat(parentOf(y)).isEqualTo(b);
  }

  @Test
  void 파일이_기대출발폴더와_다르면_409_폴더도_안옮김() {
    long a = folder(null, "A_es");
    long b = folder(null, "B_es");
    long x = folder(a, "X_es");
    long f = file(b);

    assertThatThrownBy(
            () ->
                bulkService.bulkMove(
                    ownerId, spaceId, List.of(f), List.of(x), null, new ExpectedSource(a)))
        .isInstanceOf(DriveMoveSourceChangedException.class);

    assertThat(parentOf(x)).isEqualTo(a);
    assertThat(fileFolder(f)).isEqualTo(b);
  }

  @Test
  void 기대출발폴더가_루트이고_항목이_루트에_있으면_이동() {
    long a = folder(null, "A_es");
    long x = folder(null, "X_es");

    bulkService.bulkMove(ownerId, spaceId, List.of(), List.of(x), a, new ExpectedSource(null));

    assertThat(parentOf(x)).isEqualTo(a);
  }

  @Test
  void 다른_공간_폴더는_부모가_같아도_찾을수없음_아무것도_안옮김() {
    long b = folder(null, "B_es");
    long x = folder(null, "X_es");
    // 다른 공간의 루트 폴더 — 부모(null)가 기대 출발(루트)과 같아도 409 가 아니라 not-found 여야 한다.
    otherSpaceId = spaceService.createTeamSpace(ownerId, "팀_es_other").id();
    long foreign = folderService.create(ownerId, otherSpaceId, null, "F_es").id();

    assertThatThrownBy(
            () ->
                bulkService.bulkMove(
                    ownerId, spaceId, List.of(), List.of(x, foreign), b, new ExpectedSource(null)))
        .isInstanceOf(DriveFolderNotFoundException.class);

    assertThat(parentOf(x)).isNull();
    assertThat(parentOf(foreign)).isNull();
  }

  @Test
  void 기대출발폴더_없으면_기존대로_이동() {
    long b = folder(null, "B_es");
    long c = folder(null, "C_es");
    long x = folder(b, "X_es");

    bulkService.bulkMove(ownerId, spaceId, List.of(), List.of(x), c, null);

    assertThat(parentOf(x)).isEqualTo(c);
  }

  @Test
  void 폴더_이동_오류보다_파일의_출발폴더_변경_409가_먼저() {
    long a = folder(null, "A_es");
    long b = folder(null, "B_es");
    long x = folder(a, "X_es");
    folder(b, "X_es"); // 대상에 같은 이름 — 폴더를 먼저 옮기면 이름 충돌이 난다
    long f = file(b); // 기대 출발(a)이 아닌 곳에 있는 파일

    assertThatThrownBy(
            () ->
                bulkService.bulkMove(
                    ownerId, spaceId, List.of(f), List.of(x), b, new ExpectedSource(a)))
        .isInstanceOf(DriveMoveSourceChangedException.class);

    assertThat(parentOf(x)).isEqualTo(a);
    assertThat(fileFolder(f)).isEqualTo(b);
  }

  /**
   * 잠금 순서(WP-2522 리뷰 후속) — 파일만 되돌릴 때도 대상 폴더를 파일 행보다 먼저 잠가야 한다.
   * 삭제(DriveFolderService#trashSubtreeFiles — 폴더 행 먼저 표시 뒤 파일 잠금)는 「폴더 → 파일」 순으로 잠그므로, 되돌리기가 파일 행을
   * 먼저 잡으면 대상 폴더를 지우는 요청과 교착(40P01)한다. 다른 트랜잭션이 대상 폴더 행을 쥔 동안 되돌리기가 그 잠금에서 기다리게 하고, 그때 파일 행은 아직 잠기지
   * 않았음(NOWAIT 로 잠글 수 있음)을 풀 밖 커넥션으로 확인한다.
   */
  @Test
  void 파일만_되돌릴때_대상폴더를_파일행보다_먼저_잠근다() throws Exception {
    long a = folder(null, "A_es");
    long b = folder(a, "B_es");
    long f = file(b);
    CountDownLatch folderLocked = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      // 삭제 쪽 흉내: 대상 폴더 a 행을 배타 잠금한 채 커밋 전에 멈춘다.
      Future<?> holder =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  new TransactionTemplate(txManager)
                      .executeWithoutResult(
                          s -> {
                            dsl.select(DRIVE_FOLDER.ID)
                                .from(DRIVE_FOLDER)
                                .where(DRIVE_FOLDER.ID.eq(a))
                                .forUpdate()
                                .fetch();
                            folderLocked.countDown();
                            RowLockWaits.awaitQuietly(release);
                          });
                } finally {
                  TenantContext.clear();
                }
              });
      if (!folderLocked.await(10, TimeUnit.SECONDS)) {
        if (holder.isDone()) holder.get();
        throw new AssertionError("대상 폴더를 잠그지 못했다");
      }
      // 되돌리기: f 를 b → a 로(기대 출발 b). a 잠금에서 기다려야 한다.
      Future<Object> undo =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  bulkService.bulkMove(
                      ownerId, spaceId, List.of(f), List.of(), a, new ExpectedSource(b));
                  return null;
                } finally {
                  TenantContext.clear();
                }
              });
      RowLockWaits.awaitLockWaiter(undo);

      // 이때 파일 행은 아직 아무도 잠그지 않았어야 한다 — 되돌리기가 먼저 잠갔다면 NOWAIT 가 55P03 으로 실패한다.
      var db = PostgresTestContainer.INSTANCE;
      try (Connection c =
          DriverManager.getConnection(db.getJdbcUrl(), db.getUsername(), db.getPassword())) {
        c.setAutoCommit(false);
        try (PreparedStatement ps =
            c.prepareStatement("select id from drive_file where id = ? for update nowait")) {
          ps.setLong(1, f);
          try (ResultSet rs = ps.executeQuery()) {
            assertThat(rs.next()).isTrue();
          }
        } finally {
          c.rollback();
        }
      }

      release.countDown();
      holder.get(20, TimeUnit.SECONDS);
      undo.get(20, TimeUnit.SECONDS);
    } finally {
      release.countDown();
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
    assertThat(fileFolder(f)).isEqualTo(a);
  }
}
