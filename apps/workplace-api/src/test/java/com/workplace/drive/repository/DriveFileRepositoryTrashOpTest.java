package com.workplace.drive.repository;

import static com.workplace.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** markTrashed 의 바꾼 행 수와 findTrashOpIds 의 살아 있음·휴지통·없음 구분(WP-2535). */
@Transactional
class DriveFileRepositoryTrashOpTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired DriveFileRepository repo;

  private long userId;
  private long spaceId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    String s = UUID.randomUUID().toString().substring(0, 8);
    userId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "u" + s)
            .set(USER.PASSWORD, "p")
            .set(USER.NAME, "U")
            .set(USER.EMAIL, "u" + s + "@x.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    spaceId =
        dsl.insertInto(DRIVE_SPACE)
            .set(DRIVE_SPACE.TYPE, "TEAM")
            .set(DRIVE_SPACE.NAME, "휴지통op_" + s)
            .set(DRIVE_SPACE.OWNER_ID, userId)
            .returning(DRIVE_SPACE.ID)
            .fetchOne()
            .getId();
  }

  @AfterEach
  void clear() {
    TenantContext.clear();
  }

  /** 살아 있는 드라이브 파일 한 건을 만들어 id 를 돌려준다. */
  private long liveFile(String name) {
    long file =
        dsl.insertInto(FILE)
            .set(FILE.ORIGINAL_NAME, name)
            .set(FILE.STORED_NAME, "x_" + name)
            .set(FILE.MIME_TYPE, "text/plain")
            .set(FILE.SIZE_BYTES, 1L)
            .set(FILE.STORAGE_PATH, "/tmp/x")
            .set(FILE.UPLOADED_BY, userId)
            .set(FILE.CREATED_AT, OffsetDateTime.now())
            .returning(FILE.ID)
            .fetchOne()
            .getId();
    return dsl.insertInto(DRIVE_FILE)
        .set(DRIVE_FILE.SPACE_ID, spaceId)
        .set(DRIVE_FILE.FILE_ID, file)
        .set(DRIVE_FILE.NAME, name)
        .returning(DRIVE_FILE.ID)
        .fetchOne()
        .getId();
  }

  @Test
  void markTrashed_returnsUpdatedRowCount() {
    long id = liveFile("a.txt");
    assertThat(repo.markTrashed(id, 5L)).isEqualTo(1);
    assertThat(repo.markTrashed(id, 5L)).isEqualTo(0);
  }

  @Test
  void findTrashOpIds_liveTrashedMissing() {
    long a = liveFile("a.txt");
    long b = liveFile("b.txt");
    repo.markTrashed(b, 77L);

    var m = repo.findTrashOpIds(List.of(a, b, 999_999_999L));

    assertThat(m.containsKey(a)).isTrue();
    assertThat(m.get(a)).isNull();
    assertThat(m.get(b)).isEqualTo(77L);
    assertThat(m.containsKey(999_999_999L)).isFalse();
    assertThat(repo.findTrashOpIds(List.of())).isEmpty();
  }
}
