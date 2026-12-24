package com.workplace.drive.repository;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FILE_VERSION;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.FILE;

import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.file.api.AttachmentBindings;
import com.workplace.file.storage.FileStore;
import com.workplace.global.util.AppWebLinks;
import com.workplace.global.util.NameOrder;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.jooq.Record5;
import org.jooq.SelectConditionStep;
import org.jooq.SelectField;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** drive_file 접근 + FILE 영구화/만료 갱신(messaging 도 FILE 을 직접 갱신하는 것과 동일 패턴). */
@Repository
@RequiredArgsConstructor
public class DriveFileRepository {
  private final DSLContext dsl;

  /**
   * available 파생 필드 계산(원본 blob 유실 가시화, #739) — FileCleanupService 와 동일하게 FileStore 로 상대/레거시 절대경로를
   * 모두 복원해 존재 확인한다.
   */
  private final FileStore fileStore;

  /**
   * 「보이는 첨부」에 묶인 파일을 만료에서 빼는 조건({@link
   * com.workplace.file.api.AttachmentBindingLookup#visibleAttachment()}, WP-1399)과 강등 유예를 반영한 만료
   * 시각(WP-3460)을 내준다. 정책은 file 코어가 갖고 이 리포지토리는 조건·식만 받아 쿼리에 끼운다 — 영구 삭제 경로 전부가 {@link #expireFiles}
   * 를 거쳐 여기서 한 번에 걸린다.
   */
  private final AttachmentBindings attachmentBindings;

  /** 파일 행의 화면 주소(url, WP-1523)를 만든다 — 목록·생성·이름 바꾸기 등 모든 파일 행이 이 매퍼를 지나므로 여기서 한 번에 싣는다. */
  private final AppWebLinks webLinks;

  /**
   * fileId 를 가리키는 drive_file(휴지통 포함) 또는 drive_file_version 이 있는지(WP-722). 둘 다 file 에 NO ACTION FK
   * 라, 있으면 file 행을 지울 수 없다.
   */
  public boolean anyReferencesFile(long fileId) {
    // 판정 규칙(drive_file + drive_file_version)은 referencedAmong 한 곳에만 둔다(WP-1392).
    return !referencedAmong(List.of(fileId)).isEmpty();
  }

  /**
   * fileIds 중 drive_file(휴지통 포함) 또는 drive_file_version 이 가리키는 것(WP-1392). 드라이브 참조 판정의 유일한 규칙 —
   * {@link #anyReferencesFile} 도 이것을 부른다(다른 도메인의 강등·회수, 만료 스윕 보존 판정이 여러 건을 한 번에 묻는다).
   */
  public Set<Long> referencedAmong(Collection<Long> fileIds) {
    if (fileIds.isEmpty()) return Set.of();
    return new HashSet<>(
        dsl.select(DRIVE_FILE.FILE_ID)
            .from(DRIVE_FILE)
            .where(DRIVE_FILE.FILE_ID.in(fileIds))
            .union(
                dsl.select(DRIVE_FILE_VERSION.FILE_ID)
                    .from(DRIVE_FILE_VERSION)
                    .where(DRIVE_FILE_VERSION.FILE_ID.in(fileIds)))
            .fetch(0, Long.class));
  }

  /**
   * listInFolder/searchByName/findResponse 세 projection 이 동일하게 중복하던 DriveFileResponse 생성 로직을 단일화한
   * 매퍼(#739). 각 projection 은 FILE.STORAGE_PATH 와 DRIVE_FILE.SPACE_ID(화면 주소용, WP-1523)를 반드시 select
   * 해야 한다.
   */
  private DriveFileResponse toResponse(Record r) {
    return new DriveFileResponse(
        r.get(DRIVE_FILE.ID),
        r.get(DRIVE_FILE.FOLDER_ID),
        r.get(DRIVE_FILE.FILE_ID),
        r.get(DRIVE_FILE.NAME),
        r.get(FILE.MIME_TYPE),
        r.get(FILE.SIZE_BYTES),
        r.get(FILE.CATEGORY),
        r.get(DRIVE_FILE.CREATED_AT),
        r.get(DRIVE_FILE.UPDATED_AT),
        r.get(DRIVE_FILE.VERSION_COUNT),
        fileStore.exists(r.get(FILE.STORAGE_PATH)),
        webLinks.driveFile(
            r.get(DRIVE_FILE.SPACE_ID), r.get(DRIVE_FILE.FOLDER_ID), r.get(DRIVE_FILE.ID)));
  }

  /**
   * drive_file 행만 만든다 — 버전 행은 호출자가 남긴다. 첨부 가져오기가 쓰며, 이때 v1({@link
   * DriveFileVersionRepository#ensureInitialVersion})은 원본 첨부와 blob 을 공유한다(WP-3459).
   */
  public long insert(long spaceId, Long folderId, long fileId, String name) {
    return dsl.insertInto(DRIVE_FILE)
        .set(DRIVE_FILE.SPACE_ID, spaceId)
        .set(DRIVE_FILE.FOLDER_ID, folderId)
        .set(DRIVE_FILE.FILE_ID, fileId)
        .set(DRIVE_FILE.NAME, name)
        .returning(DRIVE_FILE.ID)
        .fetchOne()
        .getId();
  }

  /**
   * 새 drive_file + 초기 버전(v1) 행을 함께 생성한다(#79 불변식: 모든 live drive_file 은 ≥1 버전 행을 갖는다).
   *
   * <p>upload 신규/copy/폴더 copy 등 새 바이트로 파일을 만드는 경로가 이 메서드를 거쳐 invariant 를 강제한다. 이 경로의 fileId 는 이
   * drive_file 전용 blob 이어야 한다. 예외는 첨부 가져오기뿐이다 — {@link #insert} 뒤 원본 첨부와 blob 을 공유하는 v1 을
   * 남긴다(WP-3459).
   */
  public long insertWithInitialVersion(
      long spaceId, Long folderId, long fileId, String name, long sizeBytes, long uploadedBy) {
    long driveFileId = insert(spaceId, folderId, fileId, name);
    dsl.insertInto(DRIVE_FILE_VERSION)
        .set(DRIVE_FILE_VERSION.DRIVE_FILE_ID, driveFileId)
        .set(DRIVE_FILE_VERSION.VERSION_NO, 1)
        .set(DRIVE_FILE_VERSION.FILE_ID, fileId)
        .set(DRIVE_FILE_VERSION.SIZE_BYTES, sizeBytes)
        .set(DRIVE_FILE_VERSION.UPLOADED_BY, uploadedBy)
        .execute();
    return driveFileId;
  }

  /** 업로드 직후 FILE 영구화(expires_at = null). */
  public void promoteFile(long fileId) {
    dsl.update(FILE).setNull(FILE.EXPIRES_AT).where(FILE.ID.eq(fileId)).execute();
  }

  /** 여러 file 의 만료 해제(영구화) — 만료 스윕이 드라이브가 아직 쓰는 file 을 보존할 때(WP-1392). */
  public void promoteFiles(Collection<Long> fileIds) {
    if (fileIds.isEmpty()) return;
    dsl.update(FILE).setNull(FILE.EXPIRES_AT).where(FILE.ID.in(fileIds)).execute();
  }

  /**
   * 삭제 시 FILE 만료 표시 → FileCleanupService 가 바이트 정리. 드라이브로 가져간 첨부처럼 「보이는 첨부」에 아직 묶인 file 은 건드리지 않는다 —
   * {@link com.workplace.file.api.AttachmentBindingLookup#visibleAttachment()}(WP-1399). 본문에서 빼 강등
   * 유예 중인 file 은 유예가 끝나는 시각으로 만료를 건다({@link AttachmentBindings#expiryFrom}, WP-3460).
   */
  public void expireFiles(Collection<Long> fileIds) {
    if (fileIds.isEmpty()) {
      return;
    }
    dsl.update(FILE)
        .set(
            FILE.EXPIRES_AT,
            attachmentBindings.expiryFrom(FILE.ID, OffsetDateTime.now(ZoneOffset.UTC)))
        .where(FILE.ID.in(fileIds))
        .and(attachmentBindings.notVisiblyBound(FILE.ID))
        .execute();
  }

  public Optional<DriveFileRow> findRow(long driveFileId) {
    return toRow(activeRowQuery(driveFileId).fetchOne());
  }

  /**
   * 살아 있는 파일 행을 잠가 읽는다(SELECT … FOR UPDATE, WP-369) — 지정 파일에 새 버전을 더하기 직전, 휴지통·이름 변경과의 경합을 막는다. 잠금을
   * 기다린 뒤 READ COMMITTED 가 {@code trashed_at IS NULL} 을 다시 평가하므로, 먼저 커밋된 휴지통 이동이면 빈 값이다.
   *
   * <p>잠금 순서는 공간 행(WP-3382) → 테넌트 advisory lock → 이 행이어야 한다(동명 업로드·롤백이 같은 순서로 drive_file 행을 갱신한다).
   * 앞의 잠금보다 먼저 부르면 교착 위험이 있다.
   */
  public Optional<DriveFileRow> lockActiveRow(long driveFileId) {
    return toRow(activeRowQuery(driveFileId).forUpdate().fetchOne());
  }

  /**
   * 지정 파일 id 들과 지정 폴더들 바로 아래의 살아 있는 파일 행을 한 쿼리로 id 오름차순 잠그고 잠근 id 를 돌려준다(WP-2532). 두 집합을 따로 잠그면 전체가
   * 한 순서가 못 되어 교착하므로 합쳐 잠근다. 호출 순서 규칙은 {@code DriveFolderService#trashSubtreeFiles} 참조. null·빈 목록은
   * 빈 것으로 보며 둘 다 비면 빈 목록(반환값은 테스트가 단언).
   */
  public List<Long> lockLiveRowsByIdsOrFolders(
      Collection<Long> driveFileIds, Collection<Long> folderIds) {
    Collection<Long> ids = driveFileIds == null ? List.of() : driveFileIds;
    Collection<Long> parents = folderIds == null ? List.of() : folderIds;
    if (ids.isEmpty() && parents.isEmpty()) return List.of();
    // jOOQ 의 빈 IN 은 false 로 렌더링되므로 한쪽만 비어도 그대로 OR 로 묶는다.
    return dsl.select(DRIVE_FILE.ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.ID.in(ids).or(DRIVE_FILE.FOLDER_ID.in(parents)))
        .and(DRIVE_FILE.TRASHED_AT.isNull())
        .orderBy(DRIVE_FILE.ID)
        .forUpdate()
        .fetch(DRIVE_FILE.ID);
  }

  /** 폴더들 바로 아래의 살아 있는 파일 id — 잠그지 않는 조회용(WP-3316). */
  public List<Long> findLiveIdsInFolders(Collection<Long> folderIds) {
    if (folderIds.isEmpty()) return List.of();
    return dsl.select(DRIVE_FILE.ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.FOLDER_ID.in(folderIds))
        .and(DRIVE_FILE.TRASHED_AT.isNull())
        .fetch(DRIVE_FILE.ID);
  }

  /** 살아 있는 파일 행을 공유 잠금해 읽는다(WP-3316) — 진행 중인 공간 이동을 기다려 옮겨진 뒤의 공간을 본다. */
  public Optional<DriveFileRow> lockShareRow(long driveFileId) {
    return toRow(activeRowQuery(driveFileId).forShare().fetchOne());
  }

  /**
   * 살아 있는 파일 행들을 한 쿼리로 id 오름차순 공유 잠금한다(WP-3316). 여러 파일을 차례로 잠그는 호출자가 먼저 불러, 일괄 이동({@link
   * #lockLiveRowsByIdsOrFolders}, id 오름차순)과 잠금 순서를 맞춘다. 없는 id 는 건너뛴다.
   */
  public void lockShareRows(Collection<Long> driveFileIds) {
    if (driveFileIds.isEmpty()) return;
    dsl.select(DRIVE_FILE.ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.ID.in(driveFileIds))
        .and(DRIVE_FILE.TRASHED_AT.isNull())
        .orderBy(DRIVE_FILE.ID)
        .forShare()
        .fetch();
  }

  /**
   * 폴더들 바로 아래의 살아 있는 파일 행을 id 오름차순 공유 잠금한다(WP-3316) — 폴더 복사처럼 원본을 읽기만 하는 동안 삭제·이동·새 버전을 막되, 최근 기록
   * 같은 FK 참조 쓰기는 막지 않는다. 파일 id 가 아니라 폴더 id 로 받아 파일이 아주 많아도 바인드 상한에 걸리지 않는다.
   */
  public void lockShareRowsInFolders(Collection<Long> folderIds) {
    if (folderIds.isEmpty()) return;
    dsl.select(DRIVE_FILE.ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.FOLDER_ID.in(folderIds))
        .and(DRIVE_FILE.TRASHED_AT.isNull())
        .orderBy(DRIVE_FILE.ID)
        .forShare()
        .fetch();
  }

  /** findRow·lockActiveRow 가 같이 쓰는 "살아 있는 파일 한 행" 조회. */
  private SelectConditionStep<Record5<Long, Long, Long, String, Long>> activeRowQuery(
      long driveFileId) {
    return dsl.select(
            DRIVE_FILE.ID,
            DRIVE_FILE.SPACE_ID,
            DRIVE_FILE.FILE_ID,
            DRIVE_FILE.NAME,
            DRIVE_FILE.FOLDER_ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.ID.eq(driveFileId))
        .and(DRIVE_FILE.TRASHED_AT.isNull());
  }

  private static Optional<DriveFileRow> toRow(Record r) {
    return r == null
        ? Optional.empty()
        : Optional.of(
            new DriveFileRow(
                r.get(DRIVE_FILE.ID),
                r.get(DRIVE_FILE.SPACE_ID),
                r.get(DRIVE_FILE.FILE_ID),
                r.get(DRIVE_FILE.NAME),
                r.get(DRIVE_FILE.FOLDER_ID)));
  }

  public void delete(long driveFileId) {
    dsl.deleteFrom(DRIVE_FILE).where(DRIVE_FILE.ID.eq(driveFileId)).execute();
  }

  /**
   * 파일을 휴지통으로(soft). 살아있을 때만 마킹, trash_root=true(leaf).
   *
   * @return 바꾼 행 수 — 살아 있던 행이면 1, 이미 휴지통이거나 없으면 0
   */
  public int markTrashed(long driveFileId, long opId) {
    return dsl.update(DRIVE_FILE)
        .set(DRIVE_FILE.TRASHED_AT, OffsetDateTime.now(ZoneOffset.UTC))
        .set(DRIVE_FILE.TRASH_OP_ID, opId)
        .set(DRIVE_FILE.TRASH_ROOT, true)
        .where(DRIVE_FILE.ID.eq(driveFileId))
        .and(DRIVE_FILE.TRASHED_AT.isNull())
        .execute();
  }

  /**
   * 고른 파일 행의 휴지통 op id 를 읽는다 — 일괄 삭제가 잠근 뒤 결과를 판정하는 데 쓴다(WP-2535).
   *
   * <p>있는 행마다 id → trash_op_id 이고, 살아 있으면 값이 null 이다. 없는(영구 삭제된) id 는 키가 없다. null·빈 입력은 쿼리 없이 빈 맵.
   * 행을 잠그지 않으므로 호출자가 먼저 행을 잠가야 값이 더 바뀌지 않는다.
   */
  public Map<Long, Long> findTrashOpIds(Collection<Long> driveFileIds) {
    if (driveFileIds == null || driveFileIds.isEmpty()) {
      return Map.of();
    }
    return dsl.select(DRIVE_FILE.ID, DRIVE_FILE.TRASH_OP_ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.ID.in(driveFileIds))
        .fetchMap(DRIVE_FILE.ID, DRIVE_FILE.TRASH_OP_ID);
  }

  /** 고른 파일 중 그 공간에 있지 않은 것(휴지통 포함, WP-3316) — 잠근 뒤 권한을 본 공간인지 다시 확인하는 데 쓴다. */
  public Optional<Long> findAnyOutsideSpace(Collection<Long> driveFileIds, long spaceId) {
    if (driveFileIds.isEmpty()) return Optional.empty();
    return dsl.select(DRIVE_FILE.ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.ID.in(driveFileIds))
        .and(DRIVE_FILE.SPACE_ID.ne(spaceId))
        .limit(1)
        .fetchOptional(DRIVE_FILE.ID);
  }

  /**
   * 이동 — 소속 폴더 변경(null = 공간 루트). 살아 있는 행만 바꾸고 바꾼 행 수를 돌려준다.
   *
   * <p>TRASHED_AT IS NULL 조건을 UPDATE 자체에 둔 이유(WP-2894): 폴더 삭제가 먼저 이 행을 휴지통 표시하고 아직 커밋 전이면 이 UPDATE
   * 는 행 잠금을 기다린다. READ COMMITTED 에서는 잠금이 풀린 뒤 WHERE 를 다시 평가하므로, 먼저 커밋된 휴지통 행은 건너뛰어 0 건이 된다 — 호출자는 0
   * 이면 이미 휴지통으로 간 파일로 보고 404 로 처리한다.
   */
  public int updateFolder(long driveFileId, long spaceId, Long targetFolderId) {
    return dsl.update(DRIVE_FILE)
        .set(DRIVE_FILE.FOLDER_ID, targetFolderId)
        .set(DRIVE_FILE.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(DRIVE_FILE.ID.eq(driveFileId))
        // 읽은 뒤 다른 공간으로 옮겨졌으면 건너뛴다(WP-3316) — 폴더와 공간이 어긋난 행을 만들지 않는다.
        .and(DRIVE_FILE.SPACE_ID.eq(spaceId))
        .and(DRIVE_FILE.TRASHED_AT.isNull())
        .execute();
  }

  /** 파일을 다른 공간의 폴더(null = 루트)로 옮긴다(WP-3316). 살아 있고 원본 공간일 때 1, 아니면 0. */
  public int moveToSpace(
      long driveFileId, long sourceSpaceId, long targetSpaceId, Long targetFolderId) {
    return dsl.update(DRIVE_FILE)
        .set(DRIVE_FILE.SPACE_ID, targetSpaceId)
        .set(DRIVE_FILE.FOLDER_ID, targetFolderId)
        .set(DRIVE_FILE.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(DRIVE_FILE.ID.eq(driveFileId))
        .and(DRIVE_FILE.SPACE_ID.eq(sourceSpaceId))
        .and(DRIVE_FILE.TRASHED_AT.isNull())
        .execute();
  }

  /**
   * 옮기는 폴더들 안의 살아 있는 파일을 id 오름차순으로 잠근 뒤 공간을 바꾸고 옮긴 id 를 돌려준다(WP-3316). 잠금을 기다리는 동안 폴더 밖으로 나간 파일은 다시
   * 평가돼 빠진다.
   */
  public List<Long> moveFolderFilesToSpace(
      List<Long> folderIds, long sourceSpaceId, long targetSpaceId) {
    if (folderIds.isEmpty()) return List.of();
    List<Long> ids =
        dsl.select(DRIVE_FILE.ID)
            .from(DRIVE_FILE)
            .where(DRIVE_FILE.FOLDER_ID.in(folderIds))
            .and(DRIVE_FILE.SPACE_ID.eq(sourceSpaceId))
            .and(DRIVE_FILE.TRASHED_AT.isNull())
            .orderBy(DRIVE_FILE.ID)
            .forUpdate()
            .fetch(DRIVE_FILE.ID);
    if (!ids.isEmpty()) {
      dsl.update(DRIVE_FILE)
          .set(DRIVE_FILE.SPACE_ID, targetSpaceId)
          .where(DRIVE_FILE.ID.in(ids))
          .execute();
    }
    return ids;
  }

  /** 옮긴 폴더에 남은 원본 공간 파일(휴지통)은 폴더를 끊어 원본 루트로 복원되게 한다(WP-3316). */
  public void detachTrashedFiles(List<Long> folderIds, long sourceSpaceId) {
    if (folderIds.isEmpty()) return;
    dsl.update(DRIVE_FILE)
        .setNull(DRIVE_FILE.FOLDER_ID)
        .where(DRIVE_FILE.FOLDER_ID.in(folderIds))
        .and(DRIVE_FILE.SPACE_ID.eq(sourceSpaceId))
        .execute();
  }

  /** 동명 활성 파일 조회(자동 버전화용). folder_id NULL(루트) 명시 처리. */
  public java.util.Optional<Long> findActiveByName(long spaceId, Long folderId, String name) {
    Condition folderCond =
        folderId == null ? DRIVE_FILE.FOLDER_ID.isNull() : DRIVE_FILE.FOLDER_ID.eq(folderId);
    Long id =
        dsl.select(DRIVE_FILE.ID)
            .from(DRIVE_FILE)
            .where(DRIVE_FILE.SPACE_ID.eq(spaceId))
            .and(folderCond)
            .and(DRIVE_FILE.NAME.eq(name))
            .and(DRIVE_FILE.TRASHED_AT.isNull())
            .fetchOne(DRIVE_FILE.ID);
    return java.util.Optional.ofNullable(id);
  }

  /** 현재 버전 포인터·버전수·갱신시각 업데이트. */
  public void setCurrentVersion(long driveFileId, long fileId, int versionCount) {
    dsl.update(DRIVE_FILE)
        .set(DRIVE_FILE.FILE_ID, fileId)
        .set(DRIVE_FILE.VERSION_COUNT, versionCount)
        .set(DRIVE_FILE.UPDATED_AT, OffsetDateTime.now(ZoneOffset.UTC))
        .where(DRIVE_FILE.ID.eq(driveFileId))
        .execute();
  }

  public List<DriveFileResponse> listInFolder(long spaceId, Long folderId) {
    return listInFolder(spaceId, folderId, null, 0);
  }

  /**
   * 폴더 안 파일 한 페이지(이름순). limit 이 null 이면 전체(offset 무시) — 페이지 파라미터가 없는 기존 호출이 같은 결과를 받도록 한다(WP-352).
   * 파일 행마다 저장소 존재 확인(toResponse)이 있어 SQL 에서 자르는 것이 비용을 줄인다.
   */
  public List<DriveFileResponse> listInFolder(
      long spaceId, Long folderId, Integer limit, int offset) {
    Condition folderCond =
        folderId == null ? DRIVE_FILE.FOLDER_ID.isNull() : DRIVE_FILE.FOLDER_ID.eq(folderId);
    var query =
        dsl.select(
                DRIVE_FILE.ID,
                DRIVE_FILE.FOLDER_ID,
                DRIVE_FILE.FILE_ID,
                DRIVE_FILE.NAME,
                FILE.MIME_TYPE,
                FILE.SIZE_BYTES,
                FILE.CATEGORY,
                DRIVE_FILE.CREATED_AT,
                DRIVE_FILE.UPDATED_AT,
                DRIVE_FILE.VERSION_COUNT,
                FILE.STORAGE_PATH,
                DRIVE_FILE.SPACE_ID)
            .from(DRIVE_FILE)
            .join(FILE)
            .on(FILE.ID.eq(DRIVE_FILE.FILE_ID))
            .where(DRIVE_FILE.SPACE_ID.eq(spaceId))
            .and(folderCond)
            .and(DRIVE_FILE.TRASHED_AT.isNull())
            .orderBy(NameOrder.key(DRIVE_FILE.NAME).asc(), DRIVE_FILE.ID.asc());
    return (limit == null ? query.fetch() : query.limit(limit).offset(offset).fetch())
        .map(this::toResponse);
  }

  /** 공간 전체에서 이름에 q 를 포함(대소문자 무시)하는 파일 — LIKE 와일드카드(%, _)는 리터럴로 이스케이프. */
  public List<DriveFileResponse> searchByName(long spaceId, String q) {
    String pattern = "%" + DriveSearchPattern.escape(q) + "%";
    return dsl.select(
            DRIVE_FILE.ID,
            DRIVE_FILE.FOLDER_ID,
            DRIVE_FILE.FILE_ID,
            DRIVE_FILE.NAME,
            FILE.MIME_TYPE,
            FILE.SIZE_BYTES,
            FILE.CATEGORY,
            DRIVE_FILE.CREATED_AT,
            DRIVE_FILE.UPDATED_AT,
            DRIVE_FILE.VERSION_COUNT,
            FILE.STORAGE_PATH,
            DRIVE_FILE.SPACE_ID)
        .from(DRIVE_FILE)
        .join(FILE)
        .on(FILE.ID.eq(DRIVE_FILE.FILE_ID))
        .where(DRIVE_FILE.SPACE_ID.eq(spaceId))
        .and(DRIVE_FILE.NAME.likeIgnoreCase(pattern, '\\'))
        .and(DRIVE_FILE.TRASHED_AT.isNull())
        .orderBy(NameOrder.key(DRIVE_FILE.NAME).asc(), DRIVE_FILE.ID.asc())
        .limit(200)
        .fetch(this::toResponse);
  }

  /** 공간 휴지통의 파일 trash_root 항목. */
  public List<TrashRow> listTrashedFiles(long spaceId) {
    return dsl.select(
            DRIVE_FILE.ID,
            DRIVE_FILE.NAME,
            DRIVE_FILE.FOLDER_ID,
            DRIVE_FILE.TRASHED_AT,
            FILE.SIZE_BYTES)
        .from(DRIVE_FILE)
        .join(FILE)
        .on(FILE.ID.eq(DRIVE_FILE.FILE_ID))
        .where(DRIVE_FILE.SPACE_ID.eq(spaceId))
        .and(DRIVE_FILE.TRASH_ROOT.isTrue())
        .and(DRIVE_FILE.TRASHED_AT.isNotNull())
        .orderBy(DRIVE_FILE.TRASHED_AT.desc())
        .fetch(
            r ->
                new TrashRow(
                    r.get(DRIVE_FILE.ID),
                    r.get(DRIVE_FILE.NAME),
                    r.get(DRIVE_FILE.FOLDER_ID),
                    r.get(DRIVE_FILE.TRASHED_AT),
                    r.get(FILE.SIZE_BYTES)));
  }

  /** 휴지통 파일 행. folderId = 원래 폴더(null=루트). */
  public record TrashRow(
      long id, String name, Long folderId, java.time.OffsetDateTime trashedAt, Long sizeBytes) {}

  /** 내부 행 표현(권한 검증·다운로드·복사·이동용). folderId=null 은 공간 루트. */
  public record DriveFileRow(long id, long spaceId, long fileId, String name, Long folderId) {}

  /** 파일 이름 변경(복원 자동 리네임 등). updated_at 갱신. */
  public void rename(long driveFileId, String name) {
    dsl.update(DRIVE_FILE)
        .set(DRIVE_FILE.NAME, name)
        .set(DRIVE_FILE.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(DRIVE_FILE.ID.eq(driveFileId))
        .execute();
  }

  /** op 단위 파일 복원. 바꾼 행 수를 돌려준다 — 0 이면 그 사이 영구삭제된 것이다(WP-2551). */
  public int restoreByOp(long opId) {
    return dsl.update(DRIVE_FILE)
        .setNull(DRIVE_FILE.TRASHED_AT)
        .setNull(DRIVE_FILE.TRASH_OP_ID)
        .set(DRIVE_FILE.TRASH_ROOT, false)
        .where(DRIVE_FILE.TRASH_OP_ID.eq(opId))
        .execute();
  }

  /** trash_root 파일 메타. */
  public java.util.Optional<TrashRootMeta> findTrashRoot(long driveFileId) {
    var r =
        dsl.select(
                DRIVE_FILE.SPACE_ID, DRIVE_FILE.FOLDER_ID, DRIVE_FILE.TRASH_OP_ID, DRIVE_FILE.NAME)
            .from(DRIVE_FILE)
            .where(DRIVE_FILE.ID.eq(driveFileId))
            .and(DRIVE_FILE.TRASH_ROOT.isTrue())
            .and(DRIVE_FILE.TRASHED_AT.isNotNull())
            .fetchOne();
    return r == null
        ? java.util.Optional.empty()
        : java.util.Optional.of(
            new TrashRootMeta(
                r.get(DRIVE_FILE.SPACE_ID),
                r.get(DRIVE_FILE.FOLDER_ID),
                r.get(DRIVE_FILE.TRASH_OP_ID),
                r.get(DRIVE_FILE.NAME)));
  }

  /** 복원 시 폴더 보정(루트로). */
  public void setFolderToRoot(long driveFileId) {
    dsl.update(DRIVE_FILE)
        .setNull(DRIVE_FILE.FOLDER_ID)
        .where(DRIVE_FILE.ID.eq(driveFileId))
        .execute();
  }

  /** 공간의 모든 파일 file_id(trashed 무관) — 공간 삭제 시 blob 일괄 만료용. */
  public List<Long> allFileIdsInSpace(long spaceId) {
    return dsl.select(DRIVE_FILE.FILE_ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.SPACE_ID.eq(spaceId))
        .fetch(DRIVE_FILE.FILE_ID);
  }

  /** 공간의 휴지통 파일 drive_file id(휴지통 폴더 안 파일 포함) — 비우기가 지울 행을 먼저 고정한다(WP-3402). */
  public List<Long> trashedIds(long spaceId) {
    return dsl.select(DRIVE_FILE.ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.SPACE_ID.eq(spaceId))
        .and(DRIVE_FILE.TRASHED_AT.isNotNull())
        .fetch(DRIVE_FILE.ID);
  }

  /** 지정한 파일 행만 삭제(WP-3402). 빈 목록이면 아무것도 하지 않는다. */
  public void deleteAll(Collection<Long> driveFileIds) {
    if (driveFileIds.isEmpty()) {
      return;
    }
    dsl.deleteFrom(DRIVE_FILE).where(DRIVE_FILE.ID.in(driveFileIds)).execute();
  }

  /** cutoff 이전에 버려진 trash_root 파일(공간·id 오름차순). */
  public List<ExpiredTrashRoot> expiredTrashRoots(java.time.OffsetDateTime cutoff) {
    return dsl.select(DRIVE_FILE.ID, DRIVE_FILE.SPACE_ID)
        .from(DRIVE_FILE)
        .where(DRIVE_FILE.TRASH_ROOT.isTrue())
        .and(DRIVE_FILE.TRASHED_AT.lt(cutoff))
        .orderBy(DRIVE_FILE.SPACE_ID, DRIVE_FILE.ID)
        .fetch(r -> new ExpiredTrashRoot(r.value1(), r.value2()));
  }

  /** 공간 잠금을 잡은 뒤 다시 확인 — 여전히 cutoff 이전의 trash_root 인가. */
  public boolean isExpiredTrashRoot(long id, java.time.OffsetDateTime cutoff) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(DRIVE_FILE)
            .where(DRIVE_FILE.ID.eq(id))
            .and(DRIVE_FILE.TRASH_ROOT.isTrue())
            .and(DRIVE_FILE.TRASHED_AT.lt(cutoff)));
  }

  /** 복원 메타. */
  public record TrashRootMeta(long spaceId, Long folderId, long opId, String name) {}

  /** 현재 버전 blob 의 MIME(file.mime_type) — 텍스트 갱신이 텍스트 계열인지·유지할 MIME 을 판정한다(WP-369). 없으면 null. */
  public String findCurrentMime(long fileId) {
    return dsl.select(FILE.MIME_TYPE).from(FILE).where(FILE.ID.eq(fileId)).fetchOne(FILE.MIME_TYPE);
  }

  /** import 시 drive_file 이름으로 사용할 FILE.ORIGINAL_NAME 조회. */
  public String findFileOriginalName(long fileId) {
    return dsl.select(FILE.ORIGINAL_NAME)
        .from(FILE)
        .where(FILE.ID.eq(fileId))
        .fetchOne(FILE.ORIGINAL_NAME);
  }

  /** driveFileId 단건 조회 (insert 직후 응답 빌딩용). listInFolder 와 동일 컬럼 조인. */
  public java.util.Optional<DriveFileResponse> findResponse(long driveFileId) {
    return dsl.select(
            DRIVE_FILE.ID,
            DRIVE_FILE.FOLDER_ID,
            DRIVE_FILE.FILE_ID,
            DRIVE_FILE.NAME,
            FILE.MIME_TYPE,
            FILE.SIZE_BYTES,
            FILE.CATEGORY,
            DRIVE_FILE.CREATED_AT,
            DRIVE_FILE.UPDATED_AT,
            DRIVE_FILE.VERSION_COUNT,
            FILE.STORAGE_PATH,
            DRIVE_FILE.SPACE_ID)
        .from(DRIVE_FILE)
        .join(FILE)
        .on(FILE.ID.eq(DRIVE_FILE.FILE_ID))
        .where(DRIVE_FILE.ID.eq(driveFileId))
        .fetchOptional(this::toResponse);
  }

  /** 링크 렌더용 메타. 휴지통(trashed) 파일도 포함하며 trashed 플래그로 가용성 표시. */
  public record LinkMeta(
      long driveFileId,
      long spaceId,
      long fileId,
      String spaceName,
      String name,
      String mimeType,
      long sizeBytes,
      boolean hasThumbnail,
      boolean trashed) {}

  /** 상태 무관(trashed 포함) 링크 렌더 메타 조회. DRIVE_FILE ⨝ DRIVE_SPACE ⨝ FILE 조인. */
  public Optional<LinkMeta> findLinkMeta(long driveFileId) {
    return dsl.select(LINK_META_FIELDS)
        .from(DRIVE_FILE)
        .join(DRIVE_SPACE)
        .on(DRIVE_SPACE.ID.eq(DRIVE_FILE.SPACE_ID))
        .join(FILE)
        .on(FILE.ID.eq(DRIVE_FILE.FILE_ID))
        .where(DRIVE_FILE.ID.eq(driveFileId))
        .fetchOptional(DriveFileRepository::toLinkMeta);
  }

  /** {@link LinkMeta} 를 만드는 열 — 연결 행과 한 쿼리로 읽는 {@link DriveFileRefRepository} 가 같이 쓴다. */
  static final List<SelectField<?>> LINK_META_FIELDS =
      List.of(
          DRIVE_FILE.ID,
          DRIVE_FILE.SPACE_ID,
          DRIVE_FILE.FILE_ID,
          DRIVE_SPACE.NAME,
          DRIVE_FILE.NAME,
          FILE.MIME_TYPE,
          FILE.SIZE_BYTES,
          FILE.THUMBNAIL_PATH,
          DRIVE_FILE.TRASHED_AT);

  /** {@link #LINK_META_FIELDS} 를 고른 행을 {@link LinkMeta} 로 바꾼다. */
  static LinkMeta toLinkMeta(Record r) {
    return new LinkMeta(
        r.get(DRIVE_FILE.ID),
        r.get(DRIVE_FILE.SPACE_ID),
        r.get(DRIVE_FILE.FILE_ID),
        r.get(DRIVE_SPACE.NAME),
        r.get(DRIVE_FILE.NAME),
        r.get(FILE.MIME_TYPE),
        r.get(FILE.SIZE_BYTES),
        r.get(FILE.THUMBNAIL_PATH) != null,
        r.get(DRIVE_FILE.TRASHED_AT) != null);
  }
}
