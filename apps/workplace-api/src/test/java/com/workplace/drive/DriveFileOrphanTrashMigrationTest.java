package com.workplace.drive;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.drive.service.DriveFileService;
import com.workplace.drive.service.DriveFolderService;
import com.workplace.drive.service.DriveSpaceService;
import com.workplace.drive.service.DriveTrashService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.PostgresTestContainer;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.time.OffsetDateTime;
import java.util.UUID;
import java.util.function.Supplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.mock.web.MockMultipartFile;

/**
 * V394(WP-2894): 이동·휴지통 경합으로 닿을 수 없게 된 고아 휴지통 파일을 휴지통 최상위로 바로잡는 마이그레이션 검증. Flyway 는 빈 DB 에서 이미
 * 돌았으므로, 클래스패스의 SQL 을 읽어 시드한 뒤 다시 실행한다. 정상 휴지통 행은 건드리지 않아야 한다. 고아 휴지통 폴더는 서브트리째 바로잡는다.
 *
 * <p>시드·읽기·정리는 테넌트 1 트랜잭션 안에서 한다(WP-2730) — 트랜잭션 밖 baseDsl(app_tenant, RLS)은 풀 커넥션에 앞 테스트가 남긴
 * app.tenant_id 에 따라 행이 가려져 결과가 흔들린다. 마이그레이션 SQL 은 Flyway 처럼 소유자(app) 연결로 돌린다.
 */
class DriveFileOrphanTrashMigrationTest extends IntegrationTestBase {

  @Autowired DriveFolderService folderService;
  @Autowired DriveFileService fileService;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveTrashService trashService;

  private long ownerId;
  private long spaceId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    String s = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    ownerId =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .insertInto(USER)
                    .set(USER.USERNAME, "ot_" + s)
                    .set(USER.PASSWORD, "pw")
                    .set(USER.NAME, "Ot" + s)
                    .set(USER.EMAIL, "ot_" + s + "@example.com")
                    .returning(USER.ID)
                    .fetchOne()
                    .getId());
    spaceId = spaceService.createTeamSpace(ownerId, "고아휴지통마이그레이션_" + s).id();
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(DRIVE_FILE).where(DRIVE_FILE.SPACE_ID.eq(spaceId)).execute();
          baseDsl
              .update(DRIVE_FOLDER)
              .setNull(DRIVE_FOLDER.PARENT_ID)
              .where(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
              .execute();
          baseDsl.deleteFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.SPACE_ID.eq(spaceId)).execute();
          baseDsl
              .deleteFrom(DRIVE_SPACE_MEMBER)
              .where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(spaceId))
              .execute();
          baseDsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(spaceId)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(ownerId)).execute();
          baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.eq(ownerId)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.eq(ownerId)).execute();
        });
    TenantContext.clear();
  }

  private long folder(Long parentId, String name) {
    return folderService.create(ownerId, spaceId, parentId, name).id();
  }

  private long upload(Long folderId, String name) throws Exception {
    return fileService
        .upload(
            ownerId,
            spaceId,
            folderId,
            new MockMultipartFile("file", name, "text/plain", "x".getBytes(StandardCharsets.UTF_8)))
        .id();
  }

  private long newOp() {
    return inTenant(
        () -> baseDsl.fetchOne("SELECT nextval('drive_trash_op_seq')").get(0, Long.class));
  }

  /** table(drive_folder·drive_file)의 행을 op 로 휴지통에 보낸다. root=false 면 경합으로 이동된 고아 또는 정상 하위로 둔다. */
  private void markTrashed(String table, long id, long op, boolean root) {
    inTenant(
        () ->
            baseDsl.execute(
                "UPDATE "
                    + table
                    + " SET trashed_at = now(), trash_op_id = "
                    + op
                    + ", trash_root = "
                    + root
                    + " WHERE id = "
                    + id));
  }

  /** 테넌트 1 트랜잭션 안에서 읽거나 쓴다(WP-2730 — 풀 커넥션의 남은 세션 GUC 에 RLS 가 흔들리지 않게). */
  private <T> T inTenant(Supplier<T> body) {
    return callInTenant(1L, body);
  }

  private Long folderOp(long id) {
    return inTenant(
        () ->
            baseDsl
                .select(DRIVE_FOLDER.TRASH_OP_ID)
                .from(DRIVE_FOLDER)
                .where(DRIVE_FOLDER.ID.eq(id))
                .fetchOne(DRIVE_FOLDER.TRASH_OP_ID));
  }

  private boolean folderRoot(long id) {
    return inTenant(
        () ->
            baseDsl.fetchCount(
                    DRIVE_FOLDER, DRIVE_FOLDER.ID.eq(id).and(DRIVE_FOLDER.TRASH_ROOT.isTrue()))
                > 0);
  }

  private boolean folderTrashed(long id) {
    return inTenant(
        () ->
            baseDsl.fetchCount(
                    DRIVE_FOLDER, DRIVE_FOLDER.ID.eq(id).and(DRIVE_FOLDER.TRASHED_AT.isNotNull()))
                > 0);
  }

  private OffsetDateTime folderTrashedAt(long id) {
    return inTenant(
        () ->
            baseDsl
                .select(DRIVE_FOLDER.TRASHED_AT)
                .from(DRIVE_FOLDER)
                .where(DRIVE_FOLDER.ID.eq(id))
                .fetchOne(DRIVE_FOLDER.TRASHED_AT));
  }

  private Long fileOp(long id) {
    return inTenant(
        () ->
            baseDsl
                .select(DRIVE_FILE.TRASH_OP_ID)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.ID.eq(id))
                .fetchOne(DRIVE_FILE.TRASH_OP_ID));
  }

  private boolean fileRoot(long id) {
    return inTenant(
        () ->
            baseDsl.fetchCount(DRIVE_FILE, DRIVE_FILE.ID.eq(id).and(DRIVE_FILE.TRASH_ROOT.isTrue()))
                > 0);
  }

  private boolean fileTrashed(long id) {
    return inTenant(
        () ->
            baseDsl.fetchCount(
                    DRIVE_FILE, DRIVE_FILE.ID.eq(id).and(DRIVE_FILE.TRASHED_AT.isNotNull()))
                > 0);
  }

  private OffsetDateTime fileTrashedAt(long id) {
    return inTenant(
        () ->
            baseDsl
                .select(DRIVE_FILE.TRASHED_AT)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.ID.eq(id))
                .fetchOne(DRIVE_FILE.TRASHED_AT));
  }

  private Long fileFolder(long id) {
    return inTenant(
        () ->
            baseDsl
                .select(DRIVE_FILE.FOLDER_ID)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.ID.eq(id))
                .fetchOne(DRIVE_FILE.FOLDER_ID));
  }

  /**
   * V394 SQL 을 클래스패스에서 읽어 Flyway 처럼 소유자(app) 연결로 다시 실행한다. 그 연결의 세션 app.tenant_id 를 없는 테넌트(999)로 두어도
   * 시드한 테넌트 1 행이 바로잡혀야 한다 — 소유자는 RLS 를 거치지 않아 마이그레이션이 전 테넌트에 적용됨을 함께 확인한다.
   */
  private void runMigration() throws Exception {
    String sql =
        new String(
            new ClassPathResource("db/migration/V394__drive_file_orphan_trash_root.sql")
                .getInputStream()
                .readAllBytes(),
            StandardCharsets.UTF_8);
    var db = PostgresTestContainer.INSTANCE;
    try (Connection c =
            DriverManager.getConnection(db.getJdbcUrl(), db.getUsername(), db.getPassword());
        Statement st = c.createStatement()) {
      st.execute("SELECT set_config('app.tenant_id', '999', false)");
      st.execute(sql);
    }
  }

  /**
   * 고아(루트·살아 있는 폴더 밑)는 새 op 의 휴지통 최상위가 되고, 같은 op 폴더 밑 정상 하위는 그대로다. 폴더 복원은 고아를 되살리지 않고, 고아는 원래 폴더로
   * 복원된다.
   */
  @Test
  void orphanFilesBecomeTrashRoots_normalChildUntouched() throws Exception {
    long f = folder(null, "F");
    long g = folder(null, "G");
    long orphan1 = upload(null, "orphan1.txt");
    long orphan2 = upload(g, "orphan2.txt");
    long normal = upload(f, "normal.txt");

    long fOp = newOp();
    markTrashed("drive_folder", f, fOp, true);
    markTrashed("drive_file", orphan1, fOp, false);
    markTrashed("drive_file", orphan2, fOp, false);
    markTrashed("drive_file", normal, fOp, false);
    OffsetDateTime t1 = fileTrashedAt(orphan1);
    OffsetDateTime t2 = fileTrashedAt(orphan2);
    OffsetDateTime tn = fileTrashedAt(normal);

    runMigration();

    assertThat(fileRoot(orphan1)).isTrue();
    assertThat(fileRoot(orphan2)).isTrue();
    assertThat(fileOp(orphan1)).isNotNull().isNotEqualTo(fOp);
    assertThat(fileOp(orphan2)).isNotNull().isNotEqualTo(fOp);
    assertThat(fileOp(orphan1)).isNotEqualTo(fileOp(orphan2));
    assertThat(fileTrashedAt(orphan1)).isEqualTo(t1);
    assertThat(fileTrashedAt(orphan2)).isEqualTo(t2);
    // 정상 하위는 그대로
    assertThat(fileRoot(normal)).isFalse();
    assertThat(fileOp(normal)).isEqualTo(fOp);
    assertThat(fileTrashedAt(normal)).isEqualTo(tn);

    // 다시 실행해도 결과가 변하지 않는다(멱등).
    Long op1 = fileOp(orphan1);
    runMigration();
    assertThat(fileOp(orphan1)).isEqualTo(op1);
    assertThat(fileOp(normal)).isEqualTo(fOp);

    // F 복원은 고아를 끌어올리지 않는다.
    trashService.restoreFolder(ownerId, f);
    assertThat(fileTrashed(orphan1)).isTrue();
    assertThat(fileTrashed(orphan2)).isTrue();
    assertThat(fileTrashed(normal)).isFalse();

    // 고아 파일 복원은 원래(살아 있는) 폴더로 돌아간다.
    trashService.restoreFile(ownerId, orphan2);
    assertThat(fileTrashed(orphan2)).isFalse();
    assertThat(fileFolder(orphan2)).isEqualTo(g);
  }

  /**
   * 경합으로 살아 있는 폴더 G 밑으로 옮겨진 휴지통 폴더 S(하위 S2·S2 안의 파일 f 포함, 모두 P 와 같은 op)는 서브트리째 새 op 의 휴지통 최상위가 된다.
   * P 와 그 정상 하위는 그대로이고, P 복원은 S 서브트리를 되살리지 않으며 S 복원은 S·S2·f 를 함께 되살린다(WP-2894).
   */
  @Test
  void orphanFolderSubtreeBecomesTrashRoot_parentOpUntouched() throws Exception {
    long p = folder(null, "P");
    long g = folder(null, "G");
    long s = folder(g, "S");
    long s2 = folder(s, "S2");
    long f = upload(s2, "f.txt");
    long normalChild = folder(p, "N");
    long normalFile = upload(normalChild, "n.txt");

    long x = newOp();
    markTrashed("drive_folder", p, x, true);
    markTrashed("drive_folder", normalChild, x, false);
    markTrashed("drive_file", normalFile, x, false);
    // S 는 원래 P 밑에서 같은 op 로 휴지통에 갔다가 경합 이동으로 G 밑에 놓인 고아다.
    markTrashed("drive_folder", s, x, false);
    markTrashed("drive_folder", s2, x, false);
    markTrashed("drive_file", f, x, false);
    OffsetDateTime ts = folderTrashedAt(s);

    runMigration();

    long n = folderOp(s);
    assertThat(n).isNotEqualTo(x);
    assertThat(folderRoot(s)).isTrue();
    assertThat(folderTrashedAt(s)).isEqualTo(ts);
    assertThat(folderOp(s2)).isEqualTo(n);
    assertThat(folderRoot(s2)).isFalse();
    assertThat(fileOp(f)).isEqualTo(n);
    assertThat(fileRoot(f)).isFalse();
    // P 와 P 의 정상 하위는 그대로
    assertThat(folderOp(p)).isEqualTo(x);
    assertThat(folderRoot(p)).isTrue();
    assertThat(folderOp(normalChild)).isEqualTo(x);
    assertThat(folderRoot(normalChild)).isFalse();
    assertThat(fileOp(normalFile)).isEqualTo(x);
    assertThat(fileRoot(normalFile)).isFalse();

    // 다시 실행해도 결과가 변하지 않는다(멱등).
    runMigration();
    assertThat(folderOp(s)).isEqualTo(n);
    assertThat(folderOp(s2)).isEqualTo(n);
    assertThat(fileOp(f)).isEqualTo(n);
    assertThat(folderOp(p)).isEqualTo(x);

    // P 복원은 S 서브트리를 끌어올리지 않는다.
    trashService.restoreFolder(ownerId, p);
    assertThat(folderTrashed(p)).isFalse();
    assertThat(folderTrashed(normalChild)).isFalse();
    assertThat(fileTrashed(normalFile)).isFalse();
    assertThat(folderTrashed(s)).isTrue();
    assertThat(folderTrashed(s2)).isTrue();
    assertThat(fileTrashed(f)).isTrue();

    // S 복원은 S·S2·f 를 함께 되살린다.
    trashService.restoreFolder(ownerId, s);
    assertThat(folderTrashed(s)).isFalse();
    assertThat(folderTrashed(s2)).isFalse();
    assertThat(fileTrashed(f)).isFalse();
  }
}
