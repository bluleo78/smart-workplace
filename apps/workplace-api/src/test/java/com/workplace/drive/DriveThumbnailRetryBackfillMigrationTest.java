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
import com.workplace.file.service.ThumbnailRetryScheduler;
import com.workplace.file.service.UploadSource;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.PostgresTestContainer;
import com.workplace.support.TestFixtures;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;

/**
 * V433(WP-3289): 썸네일도 재시도 표시도 없는 옛 드라이브 이미지에 표시를 채우는 마이그레이션 검증. Flyway 는 빈 DB 에서 이미 돌았으므로, 클래스패스의
 * SQL 을 읽어 시드한 뒤 다시 실행한다.
 *
 * <p>시드·읽기·정리는 해당 테넌트 트랜잭션 안에서 커밋하고, 마이그레이션 SQL 은 Flyway 처럼 소유자(app) 연결로 돌린다. 이 테스트가 만든 행은 id 가 가장
 * 커서, 다른 테스트의 잔여 행이 있어도 순번 1 부터 차지한다.
 */
class DriveThumbnailRetryBackfillMigrationTest extends IntegrationTestBase {

  private static final long MAX_SIZE = 10_485_760L;

  @Autowired DriveFileService fileService;
  @Autowired DriveSpaceService spaceService;
  @Autowired ThumbnailRetryScheduler scheduler;

  private long ownerId;

  /** 테넌트별 시드 공간 — 정리에 쓴다. */
  private final Map<Long, Long> spaces = new HashMap<>();

  /** 올린 파일 — 드라이브 항목 id 와 지금 버전의 file 행 id. */
  private record Seeded(long driveFileId, long fileId) {}

  /** file 행의 썸네일 열. */
  private record Thumb(String path, OffsetDateTime retryAt, int attempts) {}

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
                  baseDsl
                      .deleteFrom(DRIVE_FILE_VERSION)
                      .where(
                          DRIVE_FILE_VERSION.DRIVE_FILE_ID.in(
                              baseDsl
                                  .select(DRIVE_FILE.ID)
                                  .from(DRIVE_FILE)
                                  .where(DRIVE_FILE.SPACE_ID.eq(spaceId))))
                      .execute();
                  baseDsl.deleteFrom(DRIVE_FILE).where(DRIVE_FILE.SPACE_ID.eq(spaceId)).execute();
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
  void oldImage_isMarked_andSchedulerMakesThumbnail() throws Exception {
    Seeded image = oldImage(1L);

    runMigration();

    assertThat(thumb(1L, image).retryAt()).isNotNull();
    assertThat(thumb(1L, image).attempts()).isZero();

    // 다른 테스트의 잔여 표시보다 먼저 집히게 과거로 당긴다.
    update(1L, image, "thumbnail_retry_at = now() - interval '1 day'");
    scheduler.runOnce();

    assertThat(thumb(1L, image).path()).isNotNull();
    assertThat(thumb(1L, image).retryAt()).isNull();
  }

  @Test
  void nonTargetRows_areNotMarked() throws Exception {
    Seeded pdf = oldImage(1L);
    update(1L, pdf, "category = 'PDF'");
    Seeded tooLarge = oldImage(1L);
    update(1L, tooLarge, "size_bytes = " + (MAX_SIZE + 1));
    Seeded exhausted = oldImage(1L);
    update(1L, exhausted, "thumbnail_attempts = 5");
    Seeded triedOnce = oldImage(1L);
    update(1L, triedOnce, "thumbnail_attempts = 1");
    Seeded hasThumbnail = oldImage(1L);
    update(1L, hasThumbnail, "thumbnail_path = 'tenant-1/thumb.jpg'");
    Seeded previousVersion = oldImage(1L);
    Seeded currentVersion = addOldVersion(previousVersion);
    // 드라이브에 없는 file 행(첨부) — drive_file 만 지운다.
    Seeded attachment = oldImage(1L);
    cleanupInTenant(
        1L,
        () -> {
          baseDsl
              .deleteFrom(DRIVE_FILE_VERSION)
              .where(DRIVE_FILE_VERSION.DRIVE_FILE_ID.eq(attachment.driveFileId()))
              .execute();
          baseDsl
              .deleteFrom(DRIVE_FILE)
              .where(DRIVE_FILE.ID.eq(attachment.driveFileId()))
              .execute();
        });

    runMigration();

    assertThat(thumb(1L, pdf).retryAt()).isNull();
    assertThat(thumb(1L, tooLarge).retryAt()).isNull();
    assertThat(thumb(1L, exhausted).retryAt()).isNull();
    assertThat(thumb(1L, triedOnce).retryAt()).isNull();
    assertThat(thumb(1L, hasThumbnail).retryAt()).isNull();
    assertThat(thumb(1L, attachment).retryAt()).isNull();
    assertThat(thumb(1L, previousVersion).retryAt()).isNull();
    assertThat(thumb(1L, currentVersion).retryAt()).isNotNull();
  }

  @Test
  void boundarySizeAndTrashedImage_areMarked() throws Exception {
    Seeded boundary = oldImage(1L);
    update(1L, boundary, "size_bytes = " + MAX_SIZE);
    Seeded trashed = oldImage(1L);
    cleanupInTenant(1L, () -> fileService.delete(ownerId, trashed.driveFileId()));

    runMigration();

    assertThat(thumb(1L, boundary).retryAt()).isNotNull();
    assertThat(thumb(1L, trashed).retryAt()).isNotNull();
  }

  @Test
  void markedRow_keepsItsTime_andRerunChangesNothing() throws Exception {
    Seeded marked = oldImage(1L);
    update(1L, marked, "thumbnail_retry_at = now() + interval '1 hour'");
    OffsetDateTime markedAt = thumb(1L, marked).retryAt();
    Seeded old = oldImage(1L);

    runMigration();
    OffsetDateTime first = thumb(1L, old).retryAt();
    runMigration();

    assertThat(thumb(1L, marked).retryAt()).isEqualTo(markedAt);
    assertThat(first).isNotNull();
    assertThat(thumb(1L, old).retryAt()).isEqualTo(first);
  }

  @Test
  void newestFilesFirst_spacedSixSeconds() throws Exception {
    Seeded oldest = oldImage(1L);
    Seeded middle = oldImage(1L);
    Seeded newest = oldImage(1L);

    runMigration();

    OffsetDateTime start = thumb(1L, newest).retryAt();
    assertThat(thumb(1L, middle).retryAt()).isEqualTo(start.plusSeconds(6));
    assertThat(thumb(1L, oldest).retryAt()).isEqualTo(start.plusSeconds(12));
  }

  @Test
  void eachTenant_isNumberedSeparately() throws Exception {
    long otherTenant = ensureFixtureTenant("wp3289-backfill-other");
    Seeded other = oldImage(otherTenant);
    Seeded mine = oldImage(1L);

    runMigration();

    OffsetDateTime otherAt = thumb(otherTenant, other).retryAt();
    assertThat(otherAt).isNotNull();
    assertThat(thumb(1L, mine).retryAt()).isEqualTo(otherAt);
  }

  /** 8x8 PNG 를 드라이브에 올린 뒤 썸네일 열을 옛 상태(썸네일·표시 없음, 시도 0)로 되돌린다. */
  private Seeded oldImage(long tenantId) throws IOException {
    long spaceId =
        spaces.computeIfAbsent(
            tenantId,
            id ->
                callInTenant(
                    id,
                    () ->
                        spaceService.createTeamSpace(ownerId, "썸네일백필_" + ownerId + "_" + id).id()));
    String name = UUID.randomUUID() + ".png";
    UploadSource source = png(name);
    long driveFileId =
        callInTenant(
            tenantId,
            () -> {
              try {
                return fileService.upload(ownerId, spaceId, null, source).id();
              } catch (IOException e) {
                throw new java.io.UncheckedIOException(e);
              }
            });
    return resetToOld(tenantId, driveFileId);
  }

  /** 새 버전을 올려 지금 버전도 옛 상태로 만든다. 이전 버전의 file 행은 그대로 남는다. */
  private Seeded addOldVersion(Seeded previous) throws IOException {
    fileService.addVersion(ownerId, previous.driveFileId(), png("v2.png"));
    return resetToOld(1L, previous.driveFileId());
  }

  private UploadSource png(String name) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    ImageIO.write(new BufferedImage(8, 8, BufferedImage.TYPE_INT_RGB), "png", out);
    return UploadSource.ofBytes(name, "image/png", out.toByteArray());
  }

  private Seeded resetToOld(long tenantId, long driveFileId) {
    long fileId =
        callInTenant(
            tenantId,
            () ->
                baseDsl
                    .select(DRIVE_FILE.FILE_ID)
                    .from(DRIVE_FILE)
                    .where(DRIVE_FILE.ID.eq(driveFileId))
                    .fetchOne(DRIVE_FILE.FILE_ID));
    Seeded seeded = new Seeded(driveFileId, fileId);
    update(
        tenantId,
        seeded,
        "thumbnail_path = NULL, thumbnail_retry_at = NULL, thumbnail_attempts = 0");
    return seeded;
  }

  private void update(long tenantId, Seeded seeded, String assignments) {
    cleanupInTenant(
        tenantId,
        () ->
            assertThat(
                    baseDsl.execute(
                        "UPDATE file SET " + assignments + " WHERE id = " + seeded.fileId()))
                .isEqualTo(1));
  }

  private Thumb thumb(long tenantId, Seeded seeded) {
    return callInTenant(
        tenantId,
        () ->
            baseDsl
                .select(FILE.THUMBNAIL_PATH, FILE.THUMBNAIL_RETRY_AT, FILE.THUMBNAIL_ATTEMPTS)
                .from(FILE)
                .where(FILE.ID.eq(seeded.fileId()))
                .fetchOne(r -> new Thumb(r.value1(), r.value2(), r.value3())));
  }

  /**
   * V433 SQL 을 클래스패스에서 읽어 Flyway 처럼 소유자(app) 연결로 다시 실행한다. 그 연결의 세션 app.tenant_id 를 없는 테넌트(999)로 두어,
   * 소유자가 RLS 를 거치지 않고 전 테넌트에 적용함을 함께 확인한다.
   */
  private void runMigration() throws Exception {
    String sql =
        new String(
            new ClassPathResource("db/migration/V433__drive_thumbnail_retry_backfill.sql")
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
}
