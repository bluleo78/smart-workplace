package com.workplace.drive.repository;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FILE_VERSION;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.USER;

import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** 드라이브 파일 버전(#79) 영속·조회. 각 버전은 file(blob) 1개를 가리킨다 — 가져온 파일의 v1 만 원본 첨부와 공유한다(WP-3459). */
@Repository
public class DriveFileVersionRepository {
  private final DSLContext dsl;

  public DriveFileVersionRepository(DSLContext dsl) {
    this.dsl = dsl;
  }

  /** 버전 행 적재. version_no 는 호출측에서 nextVersionNo 로 채번. */
  public long insert(
      long driveFileId,
      int versionNo,
      long fileId,
      long sizeBytes,
      long uploadedBy,
      String comment) {
    return dsl.insertInto(DRIVE_FILE_VERSION)
        .set(DRIVE_FILE_VERSION.DRIVE_FILE_ID, driveFileId)
        .set(DRIVE_FILE_VERSION.VERSION_NO, versionNo)
        .set(DRIVE_FILE_VERSION.FILE_ID, fileId)
        .set(DRIVE_FILE_VERSION.SIZE_BYTES, sizeBytes)
        .set(DRIVE_FILE_VERSION.UPLOADED_BY, uploadedBy)
        .set(DRIVE_FILE_VERSION.COMMENT, comment)
        .returning(DRIVE_FILE_VERSION.ID)
        .fetchOne()
        .getId();
  }

  /**
   * 버전 행이 하나도 없는 drive_file 에 지금 저장 파일을 v1 로 남긴다(WP-3459) — 첨부에서 가져온 파일(과 옛 서버가 버전 행 없이 만든 행)의 원래
   * 내용이 새 버전에 밀려 이력에서 사라지지 않게. 업로더는 파일을 올린 사람, 시각은 드라이브 파일이 생긴 때다. 버전 행이 있으면 아무것도 하지 않는다.
   */
  public void ensureInitialVersion(long driveFileId) {
    dsl.insertInto(
            DRIVE_FILE_VERSION,
            DRIVE_FILE_VERSION.DRIVE_FILE_ID,
            DRIVE_FILE_VERSION.VERSION_NO,
            DRIVE_FILE_VERSION.FILE_ID,
            DRIVE_FILE_VERSION.SIZE_BYTES,
            DRIVE_FILE_VERSION.UPLOADED_BY,
            DRIVE_FILE_VERSION.CREATED_AT)
        .select(
            dsl.select(
                    DRIVE_FILE.ID,
                    DSL.inline(1),
                    DRIVE_FILE.FILE_ID,
                    FILE.SIZE_BYTES,
                    FILE.UPLOADED_BY,
                    DRIVE_FILE.CREATED_AT)
                .from(DRIVE_FILE)
                .join(FILE)
                .on(FILE.ID.eq(DRIVE_FILE.FILE_ID))
                .where(DRIVE_FILE.ID.eq(driveFileId))
                .andNotExists(
                    dsl.selectOne()
                        .from(DRIVE_FILE_VERSION)
                        .where(DRIVE_FILE_VERSION.DRIVE_FILE_ID.eq(driveFileId))))
        .execute();
  }

  /** 다음 버전 번호(max+1, 없으면 1). 업로드는 테넌트 advisory lock 으로 직렬화됨. */
  public int nextVersionNo(long driveFileId) {
    Integer max =
        dsl.select(DSL.max(DRIVE_FILE_VERSION.VERSION_NO))
            .from(DRIVE_FILE_VERSION)
            .where(DRIVE_FILE_VERSION.DRIVE_FILE_ID.eq(driveFileId))
            .fetchOne(0, Integer.class);
    return max == null ? 1 : max + 1;
  }

  /** 버전 목록(version_no DESC), 업로더 이름 조인. current 는 서비스에서 표시. */
  public List<VersionRow> listForDriveFile(long driveFileId) {
    return dsl.select(
            DRIVE_FILE_VERSION.VERSION_NO,
            DRIVE_FILE_VERSION.FILE_ID,
            DRIVE_FILE_VERSION.SIZE_BYTES,
            DRIVE_FILE_VERSION.UPLOADED_BY,
            USER.NAME,
            DRIVE_FILE_VERSION.CREATED_AT,
            DRIVE_FILE_VERSION.COMMENT)
        .from(DRIVE_FILE_VERSION)
        .join(USER)
        .on(USER.ID.eq(DRIVE_FILE_VERSION.UPLOADED_BY))
        .where(DRIVE_FILE_VERSION.DRIVE_FILE_ID.eq(driveFileId))
        .orderBy(DRIVE_FILE_VERSION.VERSION_NO.desc())
        .fetch(
            r ->
                new VersionRow(
                    r.get(DRIVE_FILE_VERSION.VERSION_NO),
                    r.get(DRIVE_FILE_VERSION.FILE_ID),
                    r.get(DRIVE_FILE_VERSION.SIZE_BYTES),
                    r.get(DRIVE_FILE_VERSION.UPLOADED_BY),
                    r.get(USER.NAME),
                    r.get(DRIVE_FILE_VERSION.CREATED_AT),
                    r.get(DRIVE_FILE_VERSION.COMMENT)));
  }

  /** 단일 버전 조회(롤백/다운로드용). */
  public Optional<VersionRow> findVersion(long driveFileId, int versionNo) {
    var r =
        dsl.select(
                DRIVE_FILE_VERSION.VERSION_NO,
                DRIVE_FILE_VERSION.FILE_ID,
                DRIVE_FILE_VERSION.SIZE_BYTES,
                DRIVE_FILE_VERSION.UPLOADED_BY,
                USER.NAME,
                DRIVE_FILE_VERSION.CREATED_AT,
                DRIVE_FILE_VERSION.COMMENT)
            .from(DRIVE_FILE_VERSION)
            .join(USER)
            .on(USER.ID.eq(DRIVE_FILE_VERSION.UPLOADED_BY))
            .where(DRIVE_FILE_VERSION.DRIVE_FILE_ID.eq(driveFileId))
            .and(DRIVE_FILE_VERSION.VERSION_NO.eq(versionNo))
            .fetchOne();
    return r == null
        ? Optional.empty()
        : Optional.of(
            new VersionRow(
                r.get(DRIVE_FILE_VERSION.VERSION_NO),
                r.get(DRIVE_FILE_VERSION.FILE_ID),
                r.get(DRIVE_FILE_VERSION.SIZE_BYTES),
                r.get(DRIVE_FILE_VERSION.UPLOADED_BY),
                r.get(USER.NAME),
                r.get(DRIVE_FILE_VERSION.CREATED_AT),
                r.get(DRIVE_FILE_VERSION.COMMENT)));
  }

  /** 공간 내 모든 drive_file 의 전 버전 blob file_id — 공간 삭제 시 일괄 만료용. */
  public List<Long> fileIdsForSpace(long spaceId) {
    return dsl.select(DRIVE_FILE_VERSION.FILE_ID)
        .from(DRIVE_FILE_VERSION)
        .join(DRIVE_FILE)
        .on(DRIVE_FILE_VERSION.DRIVE_FILE_ID.eq(DRIVE_FILE.ID))
        .where(DRIVE_FILE.SPACE_ID.eq(spaceId))
        .fetch(DRIVE_FILE_VERSION.FILE_ID);
  }

  /**
   * 주어진 drive_file 들의 저장 파일 id — 지금 {@code drive_file.file_id} 와 전 버전 file_id 의 합집합(WP-3402). 버전 행만
   * 보면 버전 행 없이 남은 파일(WP-3459 이전 서버가 가져온 것)이 빠진다. 빈 목록이면 빈 집합.
   */
  public Set<Long> blobIdsForDriveFiles(Collection<Long> driveFileIds) {
    if (driveFileIds.isEmpty()) return Set.of();
    return dsl.select(DRIVE_FILE.FILE_ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.ID.in(driveFileIds))
        .union(
            dsl.select(DRIVE_FILE_VERSION.FILE_ID)
                .from(DRIVE_FILE_VERSION)
                .where(DRIVE_FILE_VERSION.DRIVE_FILE_ID.in(driveFileIds)))
        .fetchSet(0, Long.class);
  }

  /** 조회 행 — current 는 서비스 레이어에서 채운다. */
  public record VersionRow(
      int versionNo,
      long fileId,
      long sizeBytes,
      long uploadedBy,
      String uploadedByName,
      OffsetDateTime createdAt,
      String comment) {}
}
