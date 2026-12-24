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
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;

/**
 * V435(WP-3402): 휴지통을 비워도 남던 지난 버전의 file 행에 30일 뒤 만료를 찍는 마이그레이션 검증. Flyway 는 빈 DB 에서 이미 돌았으므로,
 * 클래스패스의 SQL 을 읽어 시드한 뒤 다시 실행한다.
 *
 * <p>대상 행은 파일을 올린 뒤 drive_file_version·drive_file 행을 지우고 생성 시각을 이틀 전으로 당겨 만든다. 비대상 행은 조건을 하나만 어기게
 * 만들어, 그 조건이 빠지면 실패하게 한다.
 */
class DriveOrphanVersionFileExpiryMigrationTest extends IntegrationTestBase {

  private static final String MIGRATION = "db/migration/V435__drive_orphan_version_file_expiry.sql";

  /** file 을 외래 키로 가리키되 파생 데이터라 참조로 치지 않는 열. */
  private static final List<String> DERIVED_REFERENCES =
      List.of("file_extraction.file_id", "file_preview.file_id", "file_security_check.file_id");

  /**
   * V435 뒤에 생긴, file 을 가리키는 열. 머지된 V435 는 고칠 수 없으므로 새 참조는 여기에 적는다 — 그 뒤 같은 정리를 다시 할 때는 이 열도 뺀 새
   * 마이그레이션을 쓴다.
   */
  private static final List<String> REFERENCES_ADDED_LATER = List.of();

  /** 마이그레이션이 참조로 보고 지켜야 하는 열. */
  private static final List<String> REFERENCES =
      List.of(
          "approval_document_attachment.file_id",
          "board_post_attachment.file_id",
          "board_post_image.file_id",
          "chat_message_attachment.file_id",
          "content_attachment.extract_file_id",
          "drive_file.file_id",
          "drive_file_version.file_id",
          "home_message_attachment.file_id",
          "issue_attachment.file_id",
          "issue_body_image.file_id",
          "mail_draft_attachment.file_id",
          "message_attachment.file_id",
          "wiki_page_attachment.file_id",
          "wiki_recording.source_file_id",
          "wiki_recording_segment.file_id");

  @Autowired DriveFileService fileService;
  @Autowired DriveSpaceService spaceService;

  private long ownerId;

  /** 테넌트별 시드 공간 — 정리에 쓴다. */
  private final Map<Long, Long> spaces = new HashMap<>();

  /** 올린 파일 — 드라이브 항목 id 와 지금 버전의 file 행 id. */
  private record Seeded(long driveFileId, long fileId) {}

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
  void orphanFile_expiresIn30Days() throws Exception {
    long orphan = orphan(1L);
    assertThat(expiresAt(1L, orphan)).isNull();

    runMigration();

    assertExpiresIn30Days(1L, orphan);
  }

  @Test
  void rerun_keepsFirstExpiry() throws Exception {
    long orphan = orphan(1L);

    runMigration();
    OffsetDateTime first = expiresAt(1L, orphan);
    runMigration();

    assertThat(first).isNotNull();
    assertThat(expiresAt(1L, orphan)).isEqualTo(first);
  }

  @Test
  void otherTenantOrphan_isMarked() throws Exception {
    long otherTenant = ensureFixtureTenant("wp3402-orphan-other");
    long other = orphan(otherTenant);

    runMigration();

    assertExpiresIn30Days(otherTenant, other);
  }

  @Test
  void nonTargets_areNotMarked() throws Exception {
    // 드라이브 항목이 지금 가리키는 file — 버전 행을 지워 drive_file 만 남긴다.
    Seeded current = upload(1L);
    deleteVersions(current.driveFileId());
    age(1L, current.fileId());

    // 지난 버전만 가리키는 file — 새 버전을 올리면 drive_file 은 새 행으로 옮겨 간다.
    Seeded previous = upload(1L);
    fileService.addVersion(ownerId, previous.driveFileId(), text("v2.txt"));
    age(1L, previous.fileId());
    assertThat(currentFileId(1L, previous.driveFileId())).isNotEqualTo(previous.fileId());

    long recent = orphan(1L);
    update(1L, recent, "created_at = now() - interval '1 hour'");
    long absolutePath = orphan(1L);
    update(1L, absolutePath, "storage_path = '/data/uploads/tenant-1/files/x'");
    long otherDomain = orphan(1L);
    update(1L, otherDomain, "storage_path = 'tenant-1/chat/x'");
    // 대조군 — 이 실행이 실제로 표시를 찍었음을 확인한다.
    long orphan = orphan(1L);

    runMigration();

    assertThat(expiresAt(1L, current.fileId())).as("지금 버전").isNull();
    assertThat(expiresAt(1L, previous.fileId())).as("지난 버전").isNull();
    assertThat(expiresAt(1L, recent)).as("만든 지 1시간").isNull();
    assertThat(expiresAt(1L, absolutePath)).as("옛 절대 경로").isNull();
    assertThat(expiresAt(1L, otherDomain)).as("다른 도메인").isNull();
    assertThat(expiresAt(1L, orphan)).isNotNull();
  }

  @Test
  void alreadyExpiring_keepsItsTime() throws Exception {
    long expiring = orphan(1L);
    update(1L, expiring, "expires_at = now() + interval '1 hour'");
    OffsetDateTime before = expiresAt(1L, expiring);

    runMigration();

    assertThat(expiresAt(1L, expiring)).isEqualTo(before);
  }

  /**
   * V435 가 그때 file 을 가리키던 열을 모두 뺐는지 본다 — 빠지면 살아 있는 파일이 만료된다. 뒤에 열이 늘면 실패해, 같은 SQL 을 그대로 다시 돌리면 안 됨을
   * 알린다.
   */
  @Test
  void referenceTables_coverEveryForeignKeyToFile() throws Exception {
    List<String> foreignKeys =
        baseDsl
            .fetch(
                """
                SELECT c.conrelid::regclass::text || '.' || a.attname
                  FROM pg_constraint c
                 CROSS JOIN LATERAL unnest(c.conkey) AS k(attnum)
                  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
                 WHERE c.contype = 'f' AND c.confrelid = 'file'::regclass
                """)
            .map(r -> r.get(0, String.class));

    assertThat(
            foreignKeys.stream()
                .filter(key -> !DERIVED_REFERENCES.contains(key))
                .filter(key -> !REFERENCES_ADDED_LATER.contains(key))
                .distinct())
        .as(
            "file 을 가리키는 표가 늘었습니다 — V435 를 다시 돌리기 전에 새 표도 빼야 합니다."
                + " 새 열은 REFERENCES_ADDED_LATER 에 적습니다(V435 는 고치지 않습니다)")
        .containsExactlyInAnyOrderElementsOf(REFERENCES);

    // 표 이름끼리 서로 포함되고 주석에도 나오므로, 주석을 걷고 "표 별칭 … 별칭.열 = f.id" 꼴로 확인한다.
    String body = migrationSql().replaceAll("--[^\\n]*", "");
    for (String reference : REFERENCES) {
      String[] parts = reference.split("\\.");
      Pattern notExists =
          Pattern.compile(
              "NOT EXISTS \\(SELECT 1 FROM "
                  + parts[0]
                  + " (\\w+) WHERE \\1\\."
                  + parts[1]
                  + " = f\\.id\\)");
      assertThat(body).as(reference).containsPattern(notExists);
    }
  }

  /** 어느 표도 가리키지 않는 이틀 된 file 행 — 휴지통 비우기가 남긴 지난 버전 blob 과 같은 모양. */
  private long orphan(long tenantId) throws IOException {
    Seeded seeded = upload(tenantId);
    cleanupInTenant(
        tenantId,
        // 버전 행은 drive_file 을 따라 지워진다.
        () ->
            baseDsl.deleteFrom(DRIVE_FILE).where(DRIVE_FILE.ID.eq(seeded.driveFileId())).execute());
    age(tenantId, seeded.fileId());
    return seeded.fileId();
  }

  private Seeded upload(long tenantId) {
    long spaceId =
        spaces.computeIfAbsent(
            tenantId,
            id ->
                callInTenant(
                    id,
                    () ->
                        spaceService.createTeamSpace(ownerId, "고아파일_" + ownerId + "_" + id).id()));
    long driveFileId =
        callInTenant(
            tenantId,
            () -> {
              try {
                return fileService
                    .upload(ownerId, spaceId, null, text(UUID.randomUUID() + ".txt"))
                    .id();
              } catch (IOException e) {
                throw new UncheckedIOException(e);
              }
            });
    return new Seeded(driveFileId, currentFileId(tenantId, driveFileId));
  }

  private UploadSource text(String name) {
    return UploadSource.ofBytes(name, "text/plain", "x".getBytes(StandardCharsets.UTF_8));
  }

  private long currentFileId(long tenantId, long driveFileId) {
    return callInTenant(
        tenantId,
        () ->
            baseDsl
                .select(DRIVE_FILE.FILE_ID)
                .from(DRIVE_FILE)
                .where(DRIVE_FILE.ID.eq(driveFileId))
                .fetchOne(DRIVE_FILE.FILE_ID));
  }

  private void deleteVersions(long driveFileId) {
    cleanupInTenant(
        1L,
        () ->
            baseDsl
                .deleteFrom(DRIVE_FILE_VERSION)
                .where(DRIVE_FILE_VERSION.DRIVE_FILE_ID.eq(driveFileId))
                .execute());
  }

  /** 영구(만료 없음)이고 이틀 전에 만든 행으로 바꾼다. */
  private void age(long tenantId, long fileId) {
    update(tenantId, fileId, "expires_at = NULL, created_at = now() - interval '2 days'");
  }

  private void update(long tenantId, long fileId, String assignments) {
    cleanupInTenant(
        tenantId,
        () ->
            assertThat(baseDsl.execute("UPDATE file SET " + assignments + " WHERE id = " + fileId))
                .isEqualTo(1));
  }

  private OffsetDateTime expiresAt(long tenantId, long fileId) {
    return callInTenant(
        tenantId,
        () ->
            baseDsl
                .select(FILE.EXPIRES_AT)
                .from(FILE)
                .where(FILE.ID.eq(fileId))
                .fetchSingle(FILE.EXPIRES_AT));
  }

  private void assertExpiresIn30Days(long tenantId, long fileId) {
    OffsetDateTime expected = OffsetDateTime.now().plusDays(30);
    Duration slack = Duration.ofMinutes(10);
    assertThat(expiresAt(tenantId, fileId)).isBetween(expected.minus(slack), expected.plus(slack));
  }

  private String migrationSql() throws IOException {
    return new String(
        new ClassPathResource(MIGRATION).getInputStream().readAllBytes(), StandardCharsets.UTF_8);
  }

  /**
   * V435 SQL 을 Flyway 처럼 소유자(app) 연결로 다시 실행한다. 그 연결의 세션 app.tenant_id 를 없는 테넌트(999)로 두어, 소유자가 RLS 를
   * 거치지 않고 전 테넌트에 적용함을 함께 확인한다.
   */
  private void runMigration() throws Exception {
    String sql = migrationSql();
    try (Connection c = RowLockWaits.ownerConnection();
        Statement st = c.createStatement()) {
      st.execute("SELECT set_config('app.tenant_id', '999', false)");
      st.execute(sql);
    }
  }
}
