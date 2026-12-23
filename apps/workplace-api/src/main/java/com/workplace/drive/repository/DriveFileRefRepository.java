package com.workplace.drive.repository;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FILE_REF;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.FILE;

import com.workplace.drive.repository.DriveFileRepository.LinkMeta;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.jooq.SelectField;
import org.jooq.SelectFieldOrAsterisk;
import org.jooq.SelectJoinStep;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** drive_file_ref(다형 교차링크) jOOQ 접근. 테넌트 격리는 RLS가 처리. */
@Repository
@RequiredArgsConstructor
public class DriveFileRefRepository {

  private final DSLContext dsl;

  /** {@link RefRow} 를 만드는 열. */
  private static final List<SelectField<?>> REF_FIELDS =
      List.of(
          DRIVE_FILE_REF.ID,
          DRIVE_FILE_REF.SOURCE_ID,
          DRIVE_FILE_REF.DRIVE_FILE_ID,
          DRIVE_FILE_REF.CREATED_BY,
          DRIVE_FILE_REF.CREATED_AT,
          DRIVE_FILE_REF.LINKED_SPACE_ID);

  /** 소스 엔티티 참조 (sourceType + sourceId 쌍). */
  public record SourceRef(String sourceType, long sourceId) {}

  /** 링크 행 전체 정보. linkedSpaceId 는 건 뒤에 파일이 공간을 옮겼을 때의 원래 공간이다(옮긴 적 없으면 null, WP-3316). */
  public record RefRow(
      long id, long driveFileId, long createdBy, OffsetDateTime createdAt, Long linkedSpaceId) {}

  /**
   * 연결 행과 그 파일의 지금 메타를 한 쿼리로 읽은 결과(WP-3317). 따로 읽으면 그 사이에 이동이 커밋돼 옮긴 파일이 「옮긴 적 없음」으로 보이므로, 잠금 판정과
   * 내주는 이름·공간은 모두 이 한 벌을 쓴다.
   */
  public record LinkedFile(RefRow ref, LinkMeta meta) {}

  /** ON CONFLICT DO NOTHING으로 삽입. 실제 삽입되면 true(반환행 존재), 중복이면 false. */
  public boolean insertIgnore(long driveFileId, String sourceType, long sourceId, long createdBy) {
    return dsl.insertInto(DRIVE_FILE_REF)
        .set(DRIVE_FILE_REF.DRIVE_FILE_ID, driveFileId)
        .set(DRIVE_FILE_REF.SOURCE_TYPE, sourceType)
        .set(DRIVE_FILE_REF.SOURCE_ID, sourceId)
        .set(DRIVE_FILE_REF.CREATED_BY, createdBy)
        .onConflictDoNothing()
        .returning(DRIVE_FILE_REF.ID)
        .fetchOptional()
        .isPresent();
  }

  /** 링크를 생성한 사용자 ID 조회. */
  public Optional<Long> findCreatedBy(long driveFileId, String sourceType, long sourceId) {
    return dsl.select(DRIVE_FILE_REF.CREATED_BY)
        .from(DRIVE_FILE_REF)
        .where(DRIVE_FILE_REF.DRIVE_FILE_ID.eq(driveFileId))
        .and(DRIVE_FILE_REF.SOURCE_TYPE.eq(sourceType))
        .and(DRIVE_FILE_REF.SOURCE_ID.eq(sourceId))
        .fetchOptional(DRIVE_FILE_REF.CREATED_BY);
  }

  /** 단일 링크 삭제. 삭제된 행 수 반환. */
  public int delete(long driveFileId, String sourceType, long sourceId) {
    return dsl.deleteFrom(DRIVE_FILE_REF)
        .where(DRIVE_FILE_REF.DRIVE_FILE_ID.eq(driveFileId))
        .and(DRIVE_FILE_REF.SOURCE_TYPE.eq(sourceType))
        .and(DRIVE_FILE_REF.SOURCE_ID.eq(sourceId))
        .execute();
  }

  /** 소스 엔티티(sourceType+sourceId)에 연결된 모든 링크 삭제. */
  public int deleteAllForSource(String sourceType, long sourceId) {
    return dsl.deleteFrom(DRIVE_FILE_REF)
        .where(DRIVE_FILE_REF.SOURCE_TYPE.eq(sourceType))
        .and(DRIVE_FILE_REF.SOURCE_ID.eq(sourceId))
        .execute();
  }

  /** 여러 소스 엔티티에 연결된 모든 링크를 배치 삭제 (N+1 방지). 빈 리스트 입력 시 즉시 0 반환(no-op). */
  public int deleteAllForSources(String sourceType, List<Long> sourceIds) {
    if (sourceIds.isEmpty()) return 0;
    return dsl.deleteFrom(DRIVE_FILE_REF)
        .where(DRIVE_FILE_REF.SOURCE_TYPE.eq(sourceType))
        .and(DRIVE_FILE_REF.SOURCE_ID.in(sourceIds))
        .execute();
  }

  /** 소스 엔티티에 드라이브 링크가 하나라도 있는가 — 목록·메타를 읽지 않는 존재 확인(WP-1679 메시지 수정의 빈 메시지 판정). */
  public boolean existsForSource(String sourceType, long sourceId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(DRIVE_FILE_REF)
            .where(DRIVE_FILE_REF.SOURCE_TYPE.eq(sourceType))
            .and(DRIVE_FILE_REF.SOURCE_ID.eq(sourceId)));
  }

  /** 특정 소스 엔티티에 연결된 파일 링크 목록 조회 (생성 시각 오름차순). */
  public List<LinkedFile> findBySource(String sourceType, long sourceId) {
    return selectLinkedFiles()
        .where(DRIVE_FILE_REF.SOURCE_TYPE.eq(sourceType))
        .and(DRIVE_FILE_REF.SOURCE_ID.eq(sourceId))
        .orderBy(DRIVE_FILE_REF.CREATED_AT.asc())
        .fetch(DriveFileRefRepository::toLinkedFile);
  }

  /**
   * 여러 소스 엔티티에 연결된 링크를 한 번에 조회(N+1 방지용 배치). sourceId → LinkedFile 목록 맵 반환. 빈 sourceIds 이면 즉시 빈 맵
   * 반환.
   */
  public Map<Long, List<LinkedFile>> findBySourceIds(String sourceType, List<Long> sourceIds) {
    if (sourceIds.isEmpty()) return Map.of();
    return selectLinkedFiles()
        .where(DRIVE_FILE_REF.SOURCE_TYPE.eq(sourceType))
        .and(DRIVE_FILE_REF.SOURCE_ID.in(sourceIds))
        // 단건 조회(findBySource)와 같은 순서 — 같은 메시지의 링크 칩이 경로마다 다르게 정렬되지 않게(WP-102).
        .orderBy(DRIVE_FILE_REF.CREATED_AT.asc())
        .fetchGroups(r -> r.get(DRIVE_FILE_REF.SOURCE_ID), DriveFileRefRepository::toLinkedFile);
  }

  /** 파일과 소스 사이의 연결 한 건. */
  public Optional<LinkedFile> findLink(long driveFileId, String sourceType, long sourceId) {
    return selectLinkedFiles()
        .where(DRIVE_FILE_REF.DRIVE_FILE_ID.eq(driveFileId))
        .and(DRIVE_FILE_REF.SOURCE_TYPE.eq(sourceType))
        .and(DRIVE_FILE_REF.SOURCE_ID.eq(sourceId))
        .fetchOptional(DriveFileRefRepository::toLinkedFile);
  }

  /** 연결 id 로 조회 — 소스 조건을 함께 걸어 다른 소스의 연결 id 로는 아무것도 찾지 못한다. */
  public Optional<RefRow> findById(long refId, String sourceType, long sourceId) {
    return selectRefs()
        .where(DRIVE_FILE_REF.ID.eq(refId))
        .and(DRIVE_FILE_REF.SOURCE_TYPE.eq(sourceType))
        .and(DRIVE_FILE_REF.SOURCE_ID.eq(sourceId))
        .fetchOptional(DriveFileRefRepository::toRefRow);
  }

  /**
   * 다시 건 연결이 지금 공간과 어긋나 있으면(건 뒤에 파일이 옮겨짐) 원래 공간을 비우고 만든 사람·시각을 새로 적는다(WP-3317). 어긋나지 않은 연결은 그대로 둔다.
   */
  public void relinkIfMoved(
      long driveFileId, String sourceType, long sourceId, long currentSpaceId, long createdBy) {
    dsl.update(DRIVE_FILE_REF)
        .setNull(DRIVE_FILE_REF.LINKED_SPACE_ID)
        .set(DRIVE_FILE_REF.CREATED_BY, createdBy)
        .set(DRIVE_FILE_REF.CREATED_AT, DSL.currentOffsetDateTime())
        .where(DRIVE_FILE_REF.DRIVE_FILE_ID.eq(driveFileId))
        .and(DRIVE_FILE_REF.SOURCE_TYPE.eq(sourceType))
        .and(DRIVE_FILE_REF.SOURCE_ID.eq(sourceId))
        .and(DRIVE_FILE_REF.LINKED_SPACE_ID.isNotNull())
        .and(DRIVE_FILE_REF.LINKED_SPACE_ID.ne(currentSpaceId))
        .execute();
  }

  /** 연결 행과 파일 메타를 함께 고른다 — DRIVE_FILE_REF ⨝ DRIVE_FILE ⨝ DRIVE_SPACE ⨝ FILE. */
  private SelectJoinStep<Record> selectLinkedFiles() {
    var fields = new ArrayList<SelectFieldOrAsterisk>(REF_FIELDS);
    fields.addAll(DriveFileRepository.LINK_META_FIELDS);
    return dsl.select(fields)
        .from(DRIVE_FILE_REF)
        .join(DRIVE_FILE)
        .on(DRIVE_FILE.ID.eq(DRIVE_FILE_REF.DRIVE_FILE_ID))
        .join(DRIVE_SPACE)
        .on(DRIVE_SPACE.ID.eq(DRIVE_FILE.SPACE_ID))
        .join(FILE)
        .on(FILE.ID.eq(DRIVE_FILE.FILE_ID));
  }

  private static LinkedFile toLinkedFile(Record r) {
    return new LinkedFile(toRefRow(r), DriveFileRepository.toLinkMeta(r));
  }

  /** RefRow 를 만드는 데 필요한 열만 고른다. */
  private SelectJoinStep<Record> selectRefs() {
    return dsl.select(REF_FIELDS).from(DRIVE_FILE_REF);
  }

  private static RefRow toRefRow(Record r) {
    return new RefRow(
        r.get(DRIVE_FILE_REF.ID),
        r.get(DRIVE_FILE_REF.DRIVE_FILE_ID),
        r.get(DRIVE_FILE_REF.CREATED_BY),
        r.get(DRIVE_FILE_REF.CREATED_AT),
        r.get(DRIVE_FILE_REF.LINKED_SPACE_ID));
  }

  /** 공간을 옮기는 파일의 연결에 원본 공간을 적는다(WP-3316). 이미 값이 있는 행은 처음 공간을 지킨다. */
  public void stampLinkedSpace(Collection<Long> driveFileIds, long sourceSpaceId) {
    if (driveFileIds.isEmpty()) return;
    dsl.update(DRIVE_FILE_REF)
        .set(DRIVE_FILE_REF.LINKED_SPACE_ID, sourceSpaceId)
        .where(DRIVE_FILE_REF.DRIVE_FILE_ID.in(driveFileIds))
        .and(DRIVE_FILE_REF.LINKED_SPACE_ID.isNull())
        .execute();
  }

  /** 특정 드라이브 파일에 연결된 소스 엔티티 목록 조회. */
  public List<SourceRef> findByFile(long driveFileId) {
    return dsl.select(DRIVE_FILE_REF.SOURCE_TYPE, DRIVE_FILE_REF.SOURCE_ID)
        .from(DRIVE_FILE_REF)
        .where(DRIVE_FILE_REF.DRIVE_FILE_ID.eq(driveFileId))
        .fetch(
            r -> new SourceRef(r.get(DRIVE_FILE_REF.SOURCE_TYPE), r.get(DRIVE_FILE_REF.SOURCE_ID)));
  }
}
