package com.workplace.drive.repository;

import static com.workplace.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class DriveFileRefRepositoryTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired DriveFileRefRepository repo;

  @BeforeEach
  void tenant() {
    TenantContext.set(1L);
  }

  @AfterEach
  void clear() {
    TenantContext.clear();
  }

  // USER + drive_space + drive_file 최소 픽스처를 직접 INSERT 해 driveFileId 확보
  private long seedUser() {
    String s = UUID.randomUUID().toString().substring(0, 8);
    return dsl.insertInto(USER)
        .set(USER.USERNAME, "u-" + s)
        .set(USER.PASSWORD, "pw")
        .set(USER.NAME, "U")
        .set(USER.EMAIL, "u-" + s + "@x.com")
        .returning(USER.ID)
        .fetchOne()
        .getId();
  }

  private long seedDriveFile(long owner) {
    long spaceId =
        dsl.insertInto(DRIVE_SPACE)
            .set(DRIVE_SPACE.TYPE, "TEAM")
            .set(DRIVE_SPACE.NAME, "S")
            .set(DRIVE_SPACE.OWNER_ID, owner)
            .returning(DRIVE_SPACE.ID)
            .fetchOne()
            .getId();
    long fileId =
        dsl.insertInto(FILE)
            .set(FILE.ORIGINAL_NAME, "a.txt")
            .set(FILE.STORED_NAME, "s.txt")
            .set(FILE.MIME_TYPE, "text/plain")
            .set(FILE.SIZE_BYTES, 3L)
            .set(FILE.STORAGE_PATH, "/tmp/a")
            .set(FILE.UPLOADED_BY, owner)
            .set(FILE.CREATED_AT, OffsetDateTime.now())
            .returning(FILE.ID)
            .fetchOne()
            .getId();
    return dsl.insertInto(DRIVE_FILE)
        .set(DRIVE_FILE.SPACE_ID, spaceId)
        .set(DRIVE_FILE.FILE_ID, fileId)
        .set(DRIVE_FILE.NAME, "a.txt")
        .returning(DRIVE_FILE.ID)
        .fetchOne()
        .getId();
  }

  @Test
  void insertIgnore_isIdempotent_andLinkExists() {
    long u = seedUser();
    long df = seedDriveFile(u);

    assertThat(repo.findLink(df, "ISSUE", 42L)).isEmpty();
    assertThat(repo.insertIgnore(df, "ISSUE", 42L, u)).isTrue(); // 신규
    assertThat(repo.insertIgnore(df, "ISSUE", 42L, u)).isFalse(); // 중복 → DO NOTHING
    assertThat(repo.findLink(df, "ISSUE", 42L)).isPresent();
    assertThat(repo.findCreatedBy(df, "ISSUE", 42L)).contains(u);
  }

  @Test
  void findByFile_and_findBySource_and_delete() {
    long u = seedUser();
    long df = seedDriveFile(u);
    repo.insertIgnore(df, "ISSUE", 7L, u);
    repo.insertIgnore(df, "MESSAGE", 9L, u);

    assertThat(repo.findByFile(df))
        .extracting(DriveFileRefRepository.SourceRef::sourceType)
        .containsExactlyInAnyOrder("ISSUE", "MESSAGE");
    assertThat(repo.findBySource("ISSUE", 7L)).hasSize(1);

    assertThat(repo.delete(df, "ISSUE", 7L)).isEqualTo(1);
    assertThat(repo.findLink(df, "ISSUE", 7L)).isEmpty();

    assertThat(repo.deleteAllForSource("MESSAGE", 9L)).isEqualTo(1);
    assertThat(repo.findByFile(df)).isEmpty();
  }

  /** WP-3317: 다시 건 연결은 지금 공간과 어긋날 때만 원래 공간을 비우고 만든 사람·시각을 새로 적는다. */
  @Test
  void relinkIfMoved_refreshesOnlyMismatchedRef() {
    long u = seedUser();
    long other = seedUser();
    long df = seedDriveFile(u);
    long space =
        dsl.select(DRIVE_FILE.SPACE_ID)
            .from(DRIVE_FILE)
            .where(DRIVE_FILE.ID.eq(df))
            .fetchOne(DRIVE_FILE.SPACE_ID);
    repo.insertIgnore(df, "ISSUE", 1L, u);
    OffsetDateTime old = OffsetDateTime.now().minusDays(3);
    dsl.update(DRIVE_FILE_REF)
        .set(DRIVE_FILE_REF.CREATED_AT, old)
        .where(DRIVE_FILE_REF.DRIVE_FILE_ID.eq(df))
        .execute();

    // 원래 공간 값이 지금 공간과 같으면(옮겼다 돌아옴) 그대로
    linkedSpace(df, space);
    repo.relinkIfMoved(df, "ISSUE", 1L, space, other);
    var kept = repo.findLink(df, "ISSUE", 1L).orElseThrow();
    assertThat(kept.ref().createdBy()).isEqualTo(u);
    assertThat(kept.ref().linkedSpaceId()).isEqualTo(space);

    linkedSpace(df, space + 1);
    repo.relinkIfMoved(df, "ISSUE", 1L, space, other);
    var refreshed = repo.findLink(df, "ISSUE", 1L).orElseThrow();
    assertThat(refreshed.ref().linkedSpaceId()).isNull();
    assertThat(refreshed.ref().createdBy()).isEqualTo(other);
    assertThat(refreshed.ref().createdAt()).isAfter(old.plusDays(1));
  }

  /** WP-3317: 연결 id 조회는 소스가 맞아야 한다(연결 id 삭제의 가드). */
  @Test
  void findById_requiresSameSource() {
    long u = seedUser();
    long df = seedDriveFile(u);
    repo.insertIgnore(df, "ISSUE", 1L, u);
    long refId = repo.findLink(df, "ISSUE", 1L).orElseThrow().ref().id();

    assertThat(repo.findById(refId, "ISSUE", 2L)).isEmpty();
    assertThat(repo.findById(refId, "MESSAGE", 1L)).isEmpty();
    assertThat(repo.findById(refId, "ISSUE", 1L)).isPresent();
  }

  /** WP-3317: 연결의 원래 공간과 파일의 지금 공간·이름은 한 번의 조회에서 함께 온다(잠금 판정 근거). */
  @Test
  void linkedFile_carriesLinkedAndCurrentSpaceTogether() {
    long u = seedUser();
    long df = seedDriveFile(u);
    long space =
        dsl.select(DRIVE_FILE.SPACE_ID)
            .from(DRIVE_FILE)
            .where(DRIVE_FILE.ID.eq(df))
            .fetchOne(DRIVE_FILE.SPACE_ID);
    repo.insertIgnore(df, "ISSUE", 3L, u);
    linkedSpace(df, space + 1);

    var links = repo.findBySourceIds("ISSUE", List.of(3L)).get(3L);

    assertThat(links).hasSize(1);
    assertThat(links.get(0).ref().linkedSpaceId()).isEqualTo(space + 1);
    assertThat(links.get(0).meta().spaceId()).isEqualTo(space);
    assertThat(links.get(0).meta().spaceName()).isEqualTo("S");
    assertThat(links.get(0).meta().name()).isEqualTo("a.txt");
  }

  private void linkedSpace(long driveFileId, long spaceId) {
    dsl.update(DRIVE_FILE_REF)
        .set(DRIVE_FILE_REF.LINKED_SPACE_ID, spaceId)
        .where(DRIVE_FILE_REF.DRIVE_FILE_ID.eq(driveFileId))
        .execute();
  }
}
