package com.workplace.drive;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FILE_VERSION;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.DRIVE_SPACE_MEMBER;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.drive.service.DriveFileService;
import com.workplace.drive.service.DriveSpaceService;
import com.workplace.file.service.UploadSource;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.Statement;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;

/**
 * V436(WP-3459): 버전 행 없이 남은 가져온 파일에 v1 을 채우는 마이그레이션 검증. Flyway 는 빈 DB 에서 이미 돌았으므로, 클래스패스의 SQL 을 읽어
 * 시드한 뒤 다시 실행한다.
 *
 * <p>대상 행은 파일을 올린 뒤 버전 행을 지워 만든다. 값의 출처를 가릴 수 있게 저장 파일의 업로더를 다른 사람으로 바꾸고 드라이브 파일의 생성 시각을 사흘 전으로
 * 당긴다.
 */
class DriveImportedFileInitialVersionMigrationTest extends IntegrationTestBase {

  private static final String MIGRATION =
      "db/migration/V436__drive_imported_file_initial_version.sql";

  private static final byte[] CONTENT = "original".getBytes(StandardCharsets.UTF_8);

  @Autowired DriveFileService fileService;
  @Autowired DriveSpaceService spaceService;

  /** 드라이브에 올리는 사람. */
  private long ownerId;

  /** 저장 파일의 업로더 — v1 업로더가 여기서 오는지 가른다. */
  private long authorId;

  /** 테넌트별 시드 공간 — 정리에 쓴다. */
  private final Map<Long, Long> spaces = new HashMap<>();

  /** 버전 행의 값 — 마이그레이션이 채워야 하는 열 전부. */
  private record Version(
      int versionNo,
      long fileId,
      long sizeBytes,
      long uploadedBy,
      OffsetDateTime createdAt,
      String comment,
      long tenantId) {}

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    ownerId = callInTenant(1L, () -> TestFixtures.createHuman(baseDsl));
    authorId = callInTenant(1L, () -> TestFixtures.createHuman(baseDsl));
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
                      .deleteFrom(DRIVE_SPACE_MEMBER)
                      .where(DRIVE_SPACE_MEMBER.SPACE_ID.eq(spaceId))
                      .execute();
                  baseDsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(spaceId)).execute();
                  baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(ownerId)).execute();
                  baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.in(ownerId, authorId)).execute();
                }));
    spaces.clear();
    cleanupInTenant(
        1L, () -> baseDsl.deleteFrom(USER).where(USER.ID.in(ownerId, authorId)).execute());
    TenantContext.clear();
  }

  @Test
  void 버전_행이_없는_파일에_v1_을_채운다() throws Exception {
    long active = imported(1L);
    long trashed = imported(1L);
    update(1L, "UPDATE drive_file SET trashed_at = now() WHERE id = " + trashed);

    runMigration();

    for (long driveFileId : List.of(active, trashed)) {
      assertThat(versions(1L, driveFileId)).containsExactly(expectedV1(1L, driveFileId));
      assertThat(versionCount(1L, driveFileId)).isEqualTo(1);
    }
  }

  @Test
  void 다른_테넌트의_파일도_채운다() throws Exception {
    long otherTenant = ensureFixtureTenant("wp3459-v1-other");
    long other = imported(otherTenant);

    runMigration();

    assertThat(versions(otherTenant, other)).containsExactly(expectedV1(otherTenant, other));
  }

  @Test
  void 버전이_있는_파일은_그대로다() throws Exception {
    long driveFileId = upload(1L);
    fileService.addVersion(ownerId, driveFileId, source("v2.txt"));
    List<Long> before = versionIds(1L, driveFileId);
    assertThat(before).hasSize(2);
    // 대조군 — 이 실행이 실제로 행을 넣었음을 확인한다.
    long target = imported(1L);

    runMigration();

    assertThat(versionIds(1L, driveFileId)).isEqualTo(before);
    assertThat(versions(1L, target)).hasSize(1);
  }

  @Test
  void 두_번_돌려도_같다() throws Exception {
    long driveFileId = imported(1L);

    runMigration();
    List<Long> first = versionIds(1L, driveFileId);
    runMigration();

    assertThat(first).hasSize(1);
    assertThat(versionIds(1L, driveFileId)).isEqualTo(first);
  }

  /** WP-3459 이전 서버가 첨부에서 가져온 것과 같은 모양 — drive_file 만 있고 버전 행이 없다. */
  private long imported(long tenantId) {
    long driveFileId = upload(tenantId);
    update(tenantId, "DELETE FROM drive_file_version WHERE drive_file_id = " + driveFileId);
    update(
        tenantId,
        "UPDATE drive_file SET created_at = now() - interval '3 days' WHERE id = " + driveFileId);
    update(
        tenantId,
        "UPDATE file SET uploaded_by = "
            + authorId
            + " WHERE id = (SELECT file_id FROM drive_file WHERE id = "
            + driveFileId
            + ")");
    return driveFileId;
  }

  private long upload(long tenantId) {
    long spaceId =
        spaces.computeIfAbsent(
            tenantId,
            id ->
                callInTenant(
                    id,
                    () ->
                        spaceService.createTeamSpace(ownerId, "v1채움_" + ownerId + "_" + id).id()));
    return callInTenant(
        tenantId,
        () -> {
          try {
            return fileService
                .upload(ownerId, spaceId, null, source(UUID.randomUUID() + ".txt"))
                .id();
          } catch (IOException e) {
            throw new UncheckedIOException(e);
          }
        });
  }

  private UploadSource source(String name) {
    return UploadSource.ofBytes(name, "text/plain", CONTENT);
  }

  private void update(long tenantId, String sql) {
    cleanupInTenant(tenantId, () -> assertThat(baseDsl.execute(sql)).isEqualTo(1));
  }

  /** 설계가 정한 v1 값 — drive_file 과 그 저장 파일에서 읽는다. */
  private Version expectedV1(long tenantId, long driveFileId) {
    return callInTenant(
        tenantId,
        () ->
            baseDsl
                .select(
                    DRIVE_FILE.FILE_ID, FILE.SIZE_BYTES, FILE.UPLOADED_BY, DRIVE_FILE.CREATED_AT)
                .from(DRIVE_FILE)
                .join(FILE)
                .on(FILE.ID.eq(DRIVE_FILE.FILE_ID))
                .where(DRIVE_FILE.ID.eq(driveFileId))
                .fetchSingle(
                    r ->
                        new Version(
                            1, r.value1(), r.value2(), r.value3(), r.value4(), null, tenantId)));
  }

  private List<Version> versions(long tenantId, long driveFileId) {
    return callInTenant(
        tenantId,
        () ->
            baseDsl
                .selectFrom(DRIVE_FILE_VERSION)
                .where(DRIVE_FILE_VERSION.DRIVE_FILE_ID.eq(driveFileId))
                .orderBy(DRIVE_FILE_VERSION.VERSION_NO)
                .fetch(
                    r ->
                        new Version(
                            r.getVersionNo(),
                            r.getFileId(),
                            r.getSizeBytes(),
                            r.getUploadedBy(),
                            r.getCreatedAt(),
                            r.getComment(),
                            r.getTenantId())));
  }

  private List<Long> versionIds(long tenantId, long driveFileId) {
    return callInTenant(
        tenantId,
        () ->
            baseDsl
                .select(DRIVE_FILE_VERSION.ID)
                .from(DRIVE_FILE_VERSION)
                .where(DRIVE_FILE_VERSION.DRIVE_FILE_ID.eq(driveFileId))
                .orderBy(DRIVE_FILE_VERSION.ID)
                .fetch(DRIVE_FILE_VERSION.ID));
  }

  private int versionCount(long tenantId, long driveFileId) {
    return callInTenant(
        tenantId,
        () ->
            baseDsl
                .select(DRIVE_FILE.VERSION_COUNT)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.ID.eq(driveFileId))
                .fetchSingle(DRIVE_FILE.VERSION_COUNT));
  }

  /**
   * V436 SQL 을 Flyway 처럼 소유자(app) 연결로 다시 실행한다. 그 연결의 세션 app.tenant_id 를 없는 테넌트(999)로 두어, 소유자가 RLS 를
   * 거치지 않고 전 테넌트에 적용함을 함께 확인한다.
   */
  private void runMigration() throws Exception {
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
