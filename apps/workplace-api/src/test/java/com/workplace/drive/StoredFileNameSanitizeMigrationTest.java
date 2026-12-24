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
import com.workplace.file.service.UploadSource;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.SafeFileNames;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * V437(WP-3465): 이름 정리 규칙 전에 저장된 파일 이름을 정리하는 마이그레이션 검증. Flyway 는 빈 DB 에서 이미 돌았으므로, 클래스패스의 SQL 을 읽어
 * 시드한 뒤 다시 실행한다.
 *
 * <p>업로드는 이름을 정리해 저장하므로, 대상 행은 정상 이름으로 올린 뒤 DB 의 이름을 바꿔 만든다.
 */
class StoredFileNameSanitizeMigrationTest extends IntegrationTestBase {

  private static final String MIGRATION = "db/migration/V437__sanitize_stored_file_names.sql";

  @Autowired DriveFileService fileService;
  @Autowired DriveFolderService folderService;
  @Autowired DriveSpaceService spaceService;
  @Autowired DriveTrashService trashService;
  @Autowired PlatformTransactionManager txManager;

  private long ownerId;

  /** 테넌트별 시드 공간 — 정리에 쓴다. */
  private final Map<Long, Long> spaces = new HashMap<>();

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    ownerId = callInTenant(1L, () -> TestFixtures.createHuman(baseDsl));
  }

  @AfterEach
  void cleanup() {
    spaces.forEach(
        (tenantId, spaceId) ->
            cleanupInTenant(
                tenantId,
                () -> {
                  baseDsl.deleteFrom(DRIVE_FILE).where(DRIVE_FILE.SPACE_ID.eq(spaceId)).execute();
                  baseDsl
                      .deleteFrom(DRIVE_FOLDER)
                      .where(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
                      .execute();
                  baseDsl
                      .deleteFrom(DRIVE_SPACE_MEMBER)
                      .where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(spaceId))
                      .execute();
                  baseDsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(spaceId)).execute();
                  baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(ownerId)).execute();
                  baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.eq(ownerId)).execute();
                }));
    spaces.clear();
    cleanupInTenant(1L, () -> baseDsl.deleteFrom(USER).where(USER.ID.eq(ownerId)).execute());
    TenantContext.clear();
  }

  @Test
  void 파일_원본_이름의_금지_문자를_바꾼다() throws Exception {
    long reversed = originalNamed(1L, "invoice\u202Efdp.exe");
    long mixed = originalNamed(1L, "a/b\\c\u0001\u0085\u2028\u2066d.txt");

    runMigration();

    assertThat(originalName(1L, reversed)).isEqualTo("invoice_fdp.exe");
    assertThat(originalName(1L, mixed)).isEqualTo("a_b_c____d.txt");
  }

  /** 비교는 금지 문자 치환에 한해서다 — Java 쪽의 NFC 정규화와 유니코드 공백 제거는 비교하지 않는다. */
  @Test
  void 자바_정리_규칙과_결과가_같다() throws Exception {
    // U+0000 은 PostgreSQL 이 저장하지 못해 뺀다.
    List<Integer> forbidden = new ArrayList<>(List.of((int) '/', (int) '\\', 0x2028, 0x2029));
    IntStream.rangeClosed(0x01, 0x1F).forEach(forbidden::add);
    IntStream.rangeClosed(0x7F, 0x9F).forEach(forbidden::add);
    IntStream.rangeClosed(0x202A, 0x202E).forEach(forbidden::add);
    IntStream.rangeClosed(0x2066, 0x2069).forEach(forbidden::add);
    // 파일 원본 이름과 드라이브 이름은 SQL 의 정규식이 따로라 둘 다 본다. 번호는 드라이브에서 서로 겹치지 않게 한다.
    Map<Long, String> files = new HashMap<>();
    Map<Long, String> driveFiles = new HashMap<>();
    for (int codePoint : forbidden) {
      String name = "x" + codePoint + Character.toString(codePoint) + "y.txt";
      files.put(originalNamed(1L, name), name);
      driveFiles.put(driveNamed(1L, null, name), name);
    }

    runMigration();

    files.forEach(
        (id, name) ->
            assertThat(originalName(1L, id))
                .as("file %s", name.codePoints().boxed().toList())
                .isEqualTo(SafeFileNames.sanitize(name, "file")));
    driveFiles.forEach(
        (id, name) ->
            assertThat(driveName(1L, id))
                .as("drive_file %s", name.codePoints().boxed().toList())
                .isEqualTo(SafeFileNames.sanitize(name, "file")));
  }

  @Test
  void 정상_이름은_그대로다() throws Exception {
    // 마지막 이름은 금지 범위 바로 바깥 글자들이다.
    List<String> names =
        List.of("견적서 (최종) 📄 v1.2.pdf", "a_b.txt", "a\u00A0\u200E\u202F\u2065\u206Ab.txt");
    Map<Long, String> files = new HashMap<>();
    Map<Long, String> driveFiles = new HashMap<>();
    for (String name : names) {
      files.put(originalNamed(1L, name), name);
      driveFiles.put(driveNamed(1L, null, name), name);
    }

    runMigration();

    files.forEach((id, name) -> assertThat(originalName(1L, id)).isEqualTo(name));
    driveFiles.forEach((id, name) -> assertThat(driveName(1L, id)).isEqualTo(name));
  }

  @Test
  void 드라이브_이름이_겹치면_번호를_붙인다() throws Exception {
    long normal = driveNamed(1L, null, "invoice_fdp.exe");
    long first = driveNamed(1L, null, "invoice\u202Efdp.exe");
    long second = driveNamed(1L, null, "invoice\u202Dfdp.exe");

    runMigration();

    assertThat(driveName(1L, normal)).isEqualTo("invoice_fdp.exe");
    assertThat(List.of(driveName(1L, first), driveName(1L, second)))
        .containsExactlyInAnyOrder("invoice_fdp (1).exe", "invoice_fdp (2).exe");
  }

  @Test
  void 다른_폴더의_같은_이름과는_겹치지_않는다() throws Exception {
    long folderId =
        callInTenant(1L, () -> folderService.create(ownerId, space(1L), null, "다른폴더").id());
    driveNamed(1L, folderId, "invoice_fdp.exe");
    long target = driveNamed(1L, null, "invoice\u202Efdp.exe");

    runMigration();

    assertThat(driveName(1L, target)).isEqualTo("invoice_fdp.exe");
  }

  @Test
  void 이름이_길어도_255자를_넘지_않고_확장자가_남는다() throws Exception {
    String stem = "a".repeat(250);
    long first = driveNamed(1L, null, stem + "\u202E.exe");
    long second = driveNamed(1L, null, stem + "\u202D.exe");

    runMigration();

    assertThat(driveName(1L, first)).isEqualTo(stem + "_.exe");
    assertThat(driveName(1L, second)).isEqualTo("a".repeat(247) + " (1).exe").hasSize(255);
  }

  @Test
  void 휴지통_파일은_번호_없이_정리한다() throws Exception {
    driveNamed(1L, null, "invoice_fdp.exe");
    long trashed = driveNamed(1L, null, "invoice\u202Efdp.exe");
    update(1L, "UPDATE drive_file SET trashed_at = now() WHERE id = " + trashed);

    runMigration();

    assertThat(driveName(1L, trashed)).isEqualTo("invoice_fdp.exe");
  }

  /** 폴더 복원은 안의 파일을 한꺼번에 되살리며 이름을 고르지 않는다 — 정리한 이름이 겹치면 그 폴더를 영영 되살릴 수 없다. */
  @Test
  void 함께_지운_파일끼리_겹치면_번호를_붙여_폴더를_되살릴_수_있다() throws Exception {
    long folderId =
        callInTenant(1L, () -> folderService.create(ownerId, space(1L), null, "지운폴더").id());
    long first = driveNamed(1L, folderId, "invoice\u202Efdp.exe");
    long second = driveNamed(1L, folderId, "invoice\u202Dfdp.exe");
    cleanupInTenant(1L, () -> folderService.delete(ownerId, folderId));

    runMigration();

    assertThat(driveName(1L, first)).isEqualTo("invoice_fdp.exe");
    assertThat(driveName(1L, second)).isEqualTo("invoice_fdp (1).exe");
    cleanupInTenant(1L, () -> trashService.restoreFolder(ownerId, folderId));
    assertThat(
            callInTenant(
                1L,
                () ->
                    baseDsl
                        .select(DRIVE_FILE.NAME)
                        .from(DRIVE_FILE)
                        .where(DRIVE_FILE.FOLDER_ID.eq(folderId))
                        .and(DRIVE_FILE.TRASHED_AT.isNull())
                        .fetch(DRIVE_FILE.NAME)))
        .containsExactlyInAnyOrder("invoice_fdp.exe", "invoice_fdp (1).exe");
  }

  /** 롤링 배포 중 옛 서버의 이름 변경과 겹쳐도 마이그레이션이 유일 제약으로 실패하지 않는다(실패하면 새 서버가 뜨지 못한다). */
  @Test
  void 도는_사이_같은_이름이_커밋되면_번호를_붙인다() throws Exception {
    long renamed = driveNamed(1L, null, "보고서.exe");
    long target = driveNamed(1L, null, "invoice\u202Efdp.exe");

    whileUncommitted("UPDATE drive_file SET name = 'invoice_fdp.exe' WHERE id = " + renamed);

    assertThat(driveName(1L, renamed)).isEqualTo("invoice_fdp.exe");
    assertThat(driveName(1L, target)).isEqualTo("invoice_fdp (1).exe");
  }

  @Test
  void 도는_사이_사용자가_바꾼_이름은_덮지_않는다() throws Exception {
    long target = driveNamed(1L, null, "invoice\u202Efdp.exe");

    whileUncommitted("UPDATE drive_file SET name = '새 이름.exe' WHERE id = " + target);

    assertThat(driveName(1L, target)).isEqualTo("새 이름.exe");
  }

  @Test
  void 다른_테넌트의_이름도_정리한다() throws Exception {
    long otherTenant = ensureFixtureTenant("wp3465-name-other");
    long file = originalNamed(otherTenant, "invoice\u202Efdp.exe");
    long driveFile = driveNamed(otherTenant, null, "invoice\u202Efdp.exe");

    runMigration();

    assertThat(originalName(otherTenant, file)).isEqualTo("invoice_fdp.exe");
    assertThat(driveName(otherTenant, driveFile)).isEqualTo("invoice_fdp.exe");
  }

  @Test
  void 두_번_돌려도_같다() throws Exception {
    long file = originalNamed(1L, "invoice\u202Efdp.exe");
    driveNamed(1L, null, "invoice_fdp.exe");
    long driveFile = driveNamed(1L, null, "invoice\u202Efdp.exe");

    runMigration();
    runMigration();

    assertThat(originalName(1L, file)).isEqualTo("invoice_fdp.exe");
    assertThat(driveName(1L, driveFile)).isEqualTo("invoice_fdp (1).exe");
  }

  /** 테넌트의 시드 공간 — 처음 부를 때 만든다. */
  private long space(long tenantId) {
    return spaces.computeIfAbsent(
        tenantId,
        id ->
            callInTenant(
                id,
                () -> spaceService.createTeamSpace(ownerId, "이름정리_" + ownerId + "_" + id).id()));
  }

  /** 겹치지 않는 정상 이름으로 올린 드라이브 파일. */
  private long upload(long tenantId, Long folderId) {
    long spaceId = space(tenantId);
    return callInTenant(
        tenantId,
        () -> {
          try {
            return fileService
                .upload(
                    ownerId,
                    spaceId,
                    folderId,
                    UploadSource.ofBytes(
                        UUID.randomUUID() + ".txt",
                        "text/plain",
                        "x".getBytes(StandardCharsets.UTF_8)))
                .id();
          } catch (IOException e) {
            throw new UncheckedIOException(e);
          }
        });
  }

  /** 드라이브 이름이 name 인 파일의 drive_file id. */
  private long driveNamed(long tenantId, Long folderId, String name) {
    long id = upload(tenantId, folderId);
    cleanupInTenant(
        tenantId,
        () ->
            baseDsl
                .update(DRIVE_FILE)
                .set(DRIVE_FILE.NAME, name)
                .where(DRIVE_FILE.ID.eq(id))
                .execute());
    return id;
  }

  /** 원본 이름이 name 인 저장 파일의 file id. */
  private long originalNamed(long tenantId, String name) {
    long driveFileId = upload(tenantId, null);
    return callInTenant(
        tenantId,
        () -> {
          long fileId =
              baseDsl
                  .select(DRIVE_FILE.FILE_ID)
                  .from(DRIVE_FILE)
                  .where(DRIVE_FILE.ID.eq(driveFileId))
                  .fetchSingle(DRIVE_FILE.FILE_ID);
          baseDsl.update(FILE).set(FILE.ORIGINAL_NAME, name).where(FILE.ID.eq(fileId)).execute();
          return fileId;
        });
  }

  private String originalName(long tenantId, long fileId) {
    return callInTenant(
        tenantId,
        () ->
            baseDsl
                .select(FILE.ORIGINAL_NAME)
                .from(FILE)
                .where(FILE.ID.eq(fileId))
                .fetchSingle(FILE.ORIGINAL_NAME));
  }

  private String driveName(long tenantId, long driveFileId) {
    return callInTenant(
        tenantId,
        () ->
            baseDsl
                .select(DRIVE_FILE.NAME)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.ID.eq(driveFileId))
                .fetchSingle(DRIVE_FILE.NAME));
  }

  private void update(long tenantId, String sql) {
    cleanupInTenant(tenantId, () -> assertThat(baseDsl.execute(sql)).isEqualTo(1));
  }

  /** 다른 요청이 sql 을 커밋하기 전에 마이그레이션을 돌려 그 잠금을 기다리게 한 뒤 커밋한다. */
  private void whileUncommitted(String sql) throws Exception {
    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            () -> assertThat(baseDsl.execute(sql)).isEqualTo(1),
            () -> {
              runMigration();
              return "ok";
            });
    assertThat(result).isEqualTo("ok");
  }

  /**
   * V437 SQL 을 Flyway 처럼 소유자(app) 연결로 다시 실행한다. 그 연결의 세션 app.tenant_id 를 없는 테넌트(999)로 두어, 소유자가 RLS 를
   * 거치지 않고 전 테넌트에 적용함을 함께 확인한다. {@link StoredFileNameDownloadTest} 도 쓴다.
   */
  static void runMigration() throws Exception {
    String sql =
        new String(
            new ClassPathResource(MIGRATION).getInputStream().readAllBytes(),
            StandardCharsets.UTF_8);
    try (Connection c = RowLockWaits.ownerConnection();
        Statement st = c.createStatement()) {
      st.execute("SELECT set_config('app.tenant_id', '999', false)");
      st.execute(sql);
    }
  }
}
