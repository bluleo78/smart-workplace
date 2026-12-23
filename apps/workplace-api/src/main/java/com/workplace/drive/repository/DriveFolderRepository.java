package com.workplace.drive.repository;

import static com.workplace.jooq.Tables.DRIVE_FILE;
import static com.workplace.jooq.Tables.DRIVE_FOLDER;
import static com.workplace.jooq.Tables.FILE;

import com.workplace.drive.dto.DriveFolderResponse;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Deque;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/** drive_folder 접근. */
@Repository
@RequiredArgsConstructor
public class DriveFolderRepository {
  private final DSLContext dsl;

  public long insert(long spaceId, Long parentId, String name) {
    return dsl.insertInto(DRIVE_FOLDER)
        .set(DRIVE_FOLDER.SPACE_ID, spaceId)
        .set(DRIVE_FOLDER.PARENT_ID, parentId)
        .set(DRIVE_FOLDER.NAME, name)
        .returning(DRIVE_FOLDER.ID)
        .fetchOne()
        .getId();
  }

  /**
   * 같은 (space, parent, name) 의 살아있는 폴더가 없을 때만 넣고 새 id 를 돌려준다 — 이미 있으면(동시 요청이 먼저 넣음) empty (WP-1619,
   * resolveOrCreate·create 용).
   *
   * <p>{@link #insert} 와 같은 열만 채우므로 tenant_id 도 같은 방식(컬럼 DEFAULT = 트랜잭션 GUC app.tenant_id, V52)으로
   * 채워진다.
   *
   * <p>그냥 넣다가 유니크 위반이 나면 PostgreSQL 은 그 트랜잭션을 깨 버려, 잡고 다시 찾을 수 없다. {@code ON CONFLICT DO NOTHING} 은
   * 위반 대신 아무것도 넣지 않고(RETURNING 0행) 트랜잭션을 살려 둔다. 충돌 대상은 부분·식 인덱스 uq_drive_folder_name (space_id,
   * COALESCE(parent_id,0), name) WHERE trashed_at IS NULL 이라 열로 집을 수 없어 대상 없는 DO NOTHING 을 쓴다 — 이
   * 표의 유니크는 이 인덱스와 PK(id, 시퀀스) 뿐이므로(V30·V36·V52 확인) 다른 충돌을 삼킬 일은 없다. 휴지통 행은 인덱스 밖이라 같은 이름이 휴지통에 있어도
   * 새로 넣는다.
   *
   * <p>드라이브 파일은 같은 경합을 DuplicateKeyException 을 잡아 처리하지만(DriveFileService), 폴더는 resolve 가 같은 트랜잭션에서
   * 그 폴더를 다시 찾아야 하므로(유니크 위반이 나면 트랜잭션이 깨져 찾을 수 없다) ON CONFLICT 를 쓴다 — 두 방식을 하나로 합치지 않는다.
   */
  public Optional<Long> insertIfAbsent(long spaceId, Long parentId, String name) {
    return dsl.insertInto(DRIVE_FOLDER)
        .set(DRIVE_FOLDER.SPACE_ID, spaceId)
        .set(DRIVE_FOLDER.PARENT_ID, parentId)
        .set(DRIVE_FOLDER.NAME, name)
        .onConflictDoNothing()
        .returning(DRIVE_FOLDER.ID)
        .fetchOptional(DRIVE_FOLDER.ID);
  }

  public boolean existsInSpace(long spaceId, Long parentId, String name) {
    Condition parentCond =
        parentId == null ? DRIVE_FOLDER.PARENT_ID.isNull() : DRIVE_FOLDER.PARENT_ID.eq(parentId);
    return dsl.fetchExists(
        dsl.selectOne()
            .from(DRIVE_FOLDER)
            .where(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
            .and(parentCond)
            .and(DRIVE_FOLDER.NAME.eq(name))
            .and(DRIVE_FOLDER.TRASHED_AT.isNull()));
  }

  /** existsInSpace 와 동일 조건의 live 폴더 id 를 반환. resolveOrCreate(merge)용. */
  public Optional<Long> findIdInSpace(long spaceId, Long parentId, String name) {
    Condition parentCond =
        parentId == null ? DRIVE_FOLDER.PARENT_ID.isNull() : DRIVE_FOLDER.PARENT_ID.eq(parentId);
    return dsl.select(DRIVE_FOLDER.ID)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
        .and(parentCond)
        .and(DRIVE_FOLDER.NAME.eq(name))
        .and(DRIVE_FOLDER.TRASHED_AT.isNull())
        .limit(1)
        .fetchOptional(DRIVE_FOLDER.ID);
  }

  /**
   * 그 공간에 있는 살아있는 폴더의 이름(WP-1536 앱 링크 카드). 호출자는 폴더의 지금 공간을 넘긴다(WP-3317) — 공간 조건은 두 조회 사이에 폴더가 옮겨져
   * 권한을 보지 않은 공간의 이름이 나가는 것만 막는다. 폴더가 없거나 휴지통에 있거나 다른 공간에 있으면 empty.
   */
  public Optional<String> findNameInSpace(long spaceId, long folderId) {
    return dsl.select(DRIVE_FOLDER.NAME)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.ID.eq(folderId))
        .and(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
        .and(DRIVE_FOLDER.TRASHED_AT.isNull())
        .fetchOptional(DRIVE_FOLDER.NAME);
  }

  public Optional<Long> findSpaceId(long folderId) {
    return dsl.select(DRIVE_FOLDER.SPACE_ID)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.ID.eq(folderId))
        .and(DRIVE_FOLDER.TRASHED_AT.isNull())
        .fetchOptional(DRIVE_FOLDER.SPACE_ID);
  }

  /**
   * 살아 있는 폴더의 공간 id 를 읽으며 그 폴더 행을 공유 잠금한다(트랜잭션 끝까지, WP-764). 폴더 안으로 넣는 쓰기(이동·생성·업로드·복사)가 대상 폴더를 이걸로
   * 확인하면, 동시에 그 폴더를 지우는 요청과 차례가 정해진다 — 삭제가 먼저면 여기서 휴지통이라 비고(404), 쓰기가 먼저면 삭제의 휴지통 표시가 이 잠금을 기다렸다가
   * 넣은 항목까지 함께 표시한다.
   */
  public Optional<Long> lockLiveSpaceId(long folderId) {
    return dsl.select(DRIVE_FOLDER.SPACE_ID)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.ID.eq(folderId))
        .and(DRIVE_FOLDER.TRASHED_AT.isNull())
        .forShare()
        .fetchOptional(DRIVE_FOLDER.SPACE_ID);
  }

  public Optional<DriveFolderResponse> findById(long folderId) {
    return dsl.select(
            DRIVE_FOLDER.ID,
            DRIVE_FOLDER.PARENT_ID,
            DRIVE_FOLDER.NAME,
            DRIVE_FOLDER.CREATED_AT,
            DRIVE_FOLDER.UPDATED_AT)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.ID.eq(folderId))
        .and(DRIVE_FOLDER.TRASHED_AT.isNull())
        .fetchOptional(
            r ->
                new DriveFolderResponse(
                    r.get(DRIVE_FOLDER.ID),
                    r.get(DRIVE_FOLDER.PARENT_ID),
                    r.get(DRIVE_FOLDER.NAME),
                    r.get(DRIVE_FOLDER.CREATED_AT),
                    r.get(DRIVE_FOLDER.UPDATED_AT)));
  }

  public void rename(long folderId, String name) {
    dsl.update(DRIVE_FOLDER)
        .set(DRIVE_FOLDER.NAME, name)
        .set(DRIVE_FOLDER.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(DRIVE_FOLDER.ID.eq(folderId))
        .execute();
  }

  public void delete(long folderId) {
    // 하위 폴더/파일 행은 FK ON DELETE CASCADE 로 함께 삭제됨
    dsl.deleteFrom(DRIVE_FOLDER).where(DRIVE_FOLDER.ID.eq(folderId)).execute();
  }

  /**
   * 이동 — parent_id 변경(null = 공간 루트). 살아 있는 행만 바꾸고 바꾼 행 수를 돌려준다.
   *
   * <p>TRASHED_AT IS NULL 조건을 UPDATE 자체에 둔 이유(WP-2894): 상위 폴더 삭제가 공간 구조 잠금(lockSpaceTree)을 쥔 채 이
   * 폴더를 같은 op 의 하위(trash_root=false)로 휴지통 표시하고 커밋하면, 그 잠금을 기다리던 이동은 잠금 전에 읽은 '살아 있는' 폴더를 그대로 옮겨 휴지통
   * 폴더가 살아 있는 부모 밑으로 가 버린다 — 휴지통 최상위도 아니고 op 의 최상위 폴더 밑도 아니라 서브트리째 닿을 수 없다. UPDATE 시점에 휴지통 행을 건너뛰어
   * 0 건이 되게 하고, 호출자는 0 이면 이미 휴지통으로 간 폴더로 보고 404 로 처리한다.
   */
  public int updateParent(long folderId, Long targetParentId) {
    return dsl.update(DRIVE_FOLDER)
        .set(DRIVE_FOLDER.PARENT_ID, targetParentId)
        .set(DRIVE_FOLDER.UPDATED_AT, DSL.currentOffsetDateTime())
        .where(DRIVE_FOLDER.ID.eq(folderId))
        .and(DRIVE_FOLDER.TRASHED_AT.isNull())
        .execute();
  }

  /**
   * 휴지통 표시한 서브트리 — 표시한 폴더 id(자기 포함, 최종 재수집 결과)·표시 시각·삭제 op id(WP-2532). 파일 표시가 폴더 표시와 같은 시각·범위·op 를
   * 쓰도록 한 묶음으로 넘겨준다. markedFolderIds 는 이 호출의 UPDATE 가 실제로 바꾼 폴더 id — 동시 요청이 먼저 휴지통으로 보낸 폴더는 들지
   * 않는다(WP-2539). 최상위 폴더를 이 호출이 표시하지 못했으면(동시 요청이 먼저 휴지통으로 보냄) folderIds·markedFolderIds 가 모두 비어
   * 있다(WP-2540).
   */
  public record TrashedSubtree(
      List<Long> folderIds, OffsetDateTime trashedAt, long opId, Set<Long> markedFolderIds) {}

  /**
   * 삭제 1단계 — 최상위를 먼저 표시(trash_root=true)한 뒤 서브트리 폴더 행만 휴지통으로 표시하고 표시한 서브트리를 돌려준다(WP-2532). 최상위를 이
   * 호출이 표시하지 못하면(동시 요청이 먼저 지움) 하위를 건드리지 않고 빈 서브트리를 돌려준다(WP-2540). 파일 행은 건드리지도 잠그지도 않는다 — 이어지는 파일
   * 잠금·표시와 잠금 순서는 {@code DriveFolderService#trashSubtreeFiles} 가 맡는다.
   */
  public TrashedSubtree markSubtreeFoldersTrashed(long rootFolderId, long opId) {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    // 0) 최상위를 먼저 표시한다(WP-2540). 동시 요청이 이미 휴지통으로 보냈으면 행 잠금을 기다린 뒤 0행이 되고, 이때 하위를 표시하면 trash_root 없는
    // 고아 op 가 되어 복원이 안 되므로 아무것도 건드리지 않고 빈 서브트리를 돌려준다. 최상위는 처음부터 trash_root=true 로 표시한다.
    int rootMarked =
        dsl.update(DRIVE_FOLDER)
            .set(DRIVE_FOLDER.TRASHED_AT, now)
            .set(DRIVE_FOLDER.TRASH_OP_ID, opId)
            .set(DRIVE_FOLDER.TRASH_ROOT, true)
            .where(DRIVE_FOLDER.ID.eq(rootFolderId))
            .and(DRIVE_FOLDER.TRASHED_AT.isNull())
            .execute();
    if (rootMarked == 0) {
      return new TrashedSubtree(List.of(), now, opId, Set.of());
    }
    // 1) 서브트리 폴더 중 살아있는 것 마킹(trash_root=false) — 더 표시할 것이 없을 때까지 하위를 다시 모은다(WP-764).
    // 폴더 안으로 넣는 쓰기는 대상 폴더를 공유 잠금(lockLiveSpaceId)하므로, 이 표시는 그 쓰기가 커밋될 때까지 기다린다. 기다리는 동안 들어온 하위는
    // 처음 모은 목록에 없으니, 다시 모아 표시한다(READ COMMITTED 라 다음 문장은 커밋된 하위를 본다). 표시한 뒤의 쓰기는 휴지통 폴더라 거절된다.
    // 이 루프는 파일 행을 잠그지 않는다(WP-2532) — 폴더를 쥐고 파일을 기다리는 업로드·이동이 먼저 끝나도록 폴더 표시가 파일 잠금보다 앞선다.
    List<Long> subtree;
    // 이 호출이 실제로 표시한 폴더 — 최상위는 위에서 표시했고, 동시 삭제가 먼저 표시한 하위는 UPDATE 가 건너뛰어 들지 않는다.
    Set<Long> markedIds = new HashSet<>();
    markedIds.add(rootFolderId);
    int marked;
    do {
      subtree = findSubtreeFolderIds(rootFolderId); // 자기 포함, trashed 무관 BFS
      List<Long> markedNow =
          dsl.update(DRIVE_FOLDER)
              .set(DRIVE_FOLDER.TRASHED_AT, now)
              .set(DRIVE_FOLDER.TRASH_OP_ID, opId)
              .set(DRIVE_FOLDER.TRASH_ROOT, false)
              .where(DRIVE_FOLDER.ID.in(subtree))
              .and(DRIVE_FOLDER.TRASHED_AT.isNull())
              .returningResult(DRIVE_FOLDER.ID)
              .fetch(DRIVE_FOLDER.ID);
      markedIds.addAll(markedNow);
      marked = markedNow.size();
    } while (marked > 0);
    return new TrashedSubtree(subtree, now, opId, markedIds);
  }

  /**
   * 삭제 3단계 — 표시한 서브트리 폴더들 바로 아래의 살아 있는 파일을 같은 op 로 휴지통 표시한다(trash_root=false, WP-2532). 파일 행을 미리 잠가
   * 두었다는 전제라 이미 쥔 행만 건드린다.
   */
  public void markSubtreeFilesTrashed(TrashedSubtree subtree) {
    dsl.update(DRIVE_FILE)
        .set(DRIVE_FILE.TRASHED_AT, subtree.trashedAt())
        .set(DRIVE_FILE.TRASH_OP_ID, subtree.opId())
        .set(DRIVE_FILE.TRASH_ROOT, false)
        .where(DRIVE_FILE.FOLDER_ID.in(subtree.folderIds()))
        .and(DRIVE_FILE.TRASHED_AT.isNull())
        .execute();
  }

  /** 폴더 서브트리 id(자기 자신 포함) — 이동/복사 사이클 검사용. BFS(CTE 미사용). */
  public List<Long> findSubtreeFolderIds(long folderId) {
    return collectSubtree(folderId, false);
  }

  /** 살아 있는 서브트리 id(자기 포함, 휴지통 하위 제외) — 잠그지 않는 조회용(WP-3316). */
  public List<Long> findLiveSubtreeIds(long folderId) {
    return collectSubtree(folderId, true);
  }

  /**
   * 폴더 서브트리 id(자기 포함)를 BFS 로 모은다. liveOnly 면 휴지통 하위 폴더는 건너뛴다.
   *
   * <p>이미 본 폴더는 다시 넣지 않는다(WP-762). 동시 이동 경합으로 저장된 순환(A→B→A)이 있으면 방문 기록 없는 BFS 가 끝없이 돌아, 그 폴더를 지우는
   * 요청이 메모리와 DB 커넥션을 쥔 채 끝나지 않았다.
   */
  private List<Long> collectSubtree(long rootFolderId, boolean liveOnly) {
    Set<Long> seen = new LinkedHashSet<>();
    Deque<Long> queue = new ArrayDeque<>();
    queue.add(rootFolderId);
    while (!queue.isEmpty()) {
      long cur = queue.poll();
      if (!seen.add(cur)) continue;
      Condition children = DRIVE_FOLDER.PARENT_ID.eq(cur);
      if (liveOnly) children = children.and(DRIVE_FOLDER.TRASHED_AT.isNull());
      queue.addAll(
          dsl.select(DRIVE_FOLDER.ID).from(DRIVE_FOLDER).where(children).fetch(DRIVE_FOLDER.ID));
    }
    return new ArrayList<>(seen);
  }

  /** 공간 폴더 구조 잠금 전용 classId — 2-인자 advisory lock 네임스페이스(드라이브 쿼터 81 과 겹치지 않게 이슈 번호). */
  private static final int DRIVE_TREE_LOCK_CLASS = 762;

  /**
   * 공간 단위 폴더 구조 잠금(트랜잭션 종료 시 해제, WP-762). 폴더 이동·복사는 「대상이 내 하위가 아닌지」 확인한 뒤 바꾸므로, 같은 공간의 이동이 동시에 들어오면
   * 서로의 확인을 지나친 뒤 각자 바꿔 순환이 생겼다. 확인 전에 이 잠금을 잡으면 나중 요청은 먼저 요청이 커밋된 구조로 다시 판정한다. 공간 영구 삭제도 이 잠금으로
   * 구조를 바꾸는 쓰기와 차례를 정한다(WP-3382). 공간·폴더·파일 행을 잠그기 전에 부른다.
   */
  public void lockSpaceTree(long spaceId) {
    dsl.execute("SELECT pg_advisory_xact_lock(?, ?)", DRIVE_TREE_LOCK_CLASS, (int) spaceId);
  }

  /**
   * 폴더 서브트리(자기 포함)의 살아 있는 파일 크기 합 — 폴더 복사가 새로 쓸 바이트(WP-697). 복사(copyTree)와 같은 범위만 센다: 휴지통에 없는 하위
   * 폴더를 BFS 로 모으고, 그 안의 휴지통에 없는 파일의 현재 버전 FILE.SIZE_BYTES 를 더한다.
   */
  public long sumLiveFileBytesInSubtree(long folderId) {
    List<Long> subtree = collectSubtree(folderId, true);
    Long sum =
        dsl.select(DSL.sum(FILE.SIZE_BYTES).cast(Long.class))
            .from(DRIVE_FILE)
            .join(FILE)
            .on(FILE.ID.eq(DRIVE_FILE.FILE_ID))
            .where(DRIVE_FILE.FOLDER_ID.in(subtree))
            .and(DRIVE_FILE.TRASHED_AT.isNull())
            .fetchOne(0, Long.class);
    return sum == null ? 0L : sum;
  }

  public List<DriveFolderResponse> listChildFolders(long spaceId, Long parentId) {
    return listChildFolders(spaceId, parentId, null, 0);
  }

  /**
   * 하위 폴더 한 페이지(이름순). limit 이 null 이면 전체(offset 무시) — 페이지 파라미터가 없는 기존 호출이 같은 결과를 받도록 한다(WP-352).
   */
  public List<DriveFolderResponse> listChildFolders(
      long spaceId, Long parentId, Integer limit, int offset) {
    var query =
        dsl.select(
                DRIVE_FOLDER.ID,
                DRIVE_FOLDER.PARENT_ID,
                DRIVE_FOLDER.NAME,
                DRIVE_FOLDER.CREATED_AT,
                DRIVE_FOLDER.UPDATED_AT)
            .from(DRIVE_FOLDER)
            .where(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
            .and(childCond(parentId))
            .and(DRIVE_FOLDER.TRASHED_AT.isNull())
            .orderBy(DRIVE_FOLDER.NAME.asc(), DRIVE_FOLDER.ID.asc());
    return (limit == null ? query.fetch() : query.limit(limit).offset(offset).fetch())
        .map(
            r ->
                new DriveFolderResponse(
                    r.get(DRIVE_FOLDER.ID),
                    r.get(DRIVE_FOLDER.PARENT_ID),
                    r.get(DRIVE_FOLDER.NAME),
                    r.get(DRIVE_FOLDER.CREATED_AT),
                    r.get(DRIVE_FOLDER.UPDATED_AT)));
  }

  /** 하위 폴더 수 — 폴더+파일 합본 페이지에서 폴더 구간과 파일 구간의 경계를 계산하는 데 쓴다(WP-352). */
  public int countChildFolders(long spaceId, Long parentId) {
    return dsl.fetchCount(
        DRIVE_FOLDER,
        DRIVE_FOLDER
            .SPACE_ID
            .eq(spaceId)
            .and(childCond(parentId))
            .and(DRIVE_FOLDER.TRASHED_AT.isNull()));
  }

  private static Condition childCond(Long parentId) {
    return parentId == null ? DRIVE_FOLDER.PARENT_ID.isNull() : DRIVE_FOLDER.PARENT_ID.eq(parentId);
  }

  /** 공간 전체에서 이름에 q 를 포함(대소문자 무시)하는 폴더 — LIKE 와일드카드(%, _)는 리터럴로 이스케이프. */
  public List<DriveFolderResponse> searchByName(long spaceId, String q) {
    String pattern = "%" + DriveSearchPattern.escape(q) + "%";
    return dsl.select(
            DRIVE_FOLDER.ID,
            DRIVE_FOLDER.PARENT_ID,
            DRIVE_FOLDER.NAME,
            DRIVE_FOLDER.CREATED_AT,
            DRIVE_FOLDER.UPDATED_AT)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
        .and(DRIVE_FOLDER.NAME.likeIgnoreCase(pattern, '\\'))
        .and(DRIVE_FOLDER.TRASHED_AT.isNull())
        .orderBy(DRIVE_FOLDER.NAME.asc())
        .limit(200)
        .fetch(
            r ->
                new DriveFolderResponse(
                    r.get(DRIVE_FOLDER.ID),
                    r.get(DRIVE_FOLDER.PARENT_ID),
                    r.get(DRIVE_FOLDER.NAME),
                    r.get(DRIVE_FOLDER.CREATED_AT),
                    r.get(DRIVE_FOLDER.UPDATED_AT)));
  }

  /** 공간의 모든 폴더(경로 계산용 id→parent/name 맵 구성). */
  public List<DriveFolderResponse> listAllFolders(long spaceId) {
    return dsl.select(
            DRIVE_FOLDER.ID,
            DRIVE_FOLDER.PARENT_ID,
            DRIVE_FOLDER.NAME,
            DRIVE_FOLDER.CREATED_AT,
            DRIVE_FOLDER.UPDATED_AT)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
        .fetch(
            r ->
                new DriveFolderResponse(
                    r.get(DRIVE_FOLDER.ID),
                    r.get(DRIVE_FOLDER.PARENT_ID),
                    r.get(DRIVE_FOLDER.NAME),
                    r.get(DRIVE_FOLDER.CREATED_AT),
                    r.get(DRIVE_FOLDER.UPDATED_AT)));
  }

  /**
   * 주어진 폴더들과 그 모든 조상 폴더 — 통합 검색(WP-1353)이 결과 행의 폴더 경로를 만들 id→parent/name 맵용. 공간 전체를 읽지 않고 결과가 닿는
   * 사슬만 재귀로 읽는다(재귀항은 UNION 이라 순환 데이터가 있어도 끝난다). 빈 입력이면 조회 없이 빈 목록. RLS 는 호출 트랜잭션이 적용한다.
   */
  public List<DriveFolderResponse> listWithAncestors(Collection<Long> folderIds) {
    if (folderIds.isEmpty()) {
      return List.of();
    }
    return dsl.resultQuery(
            """
            WITH RECURSIVE chain(id, parent_id, name, created_at, updated_at) AS (
              SELECT id, parent_id, name, created_at, updated_at FROM drive_folder WHERE id = ANY(?)
              UNION
              SELECT f.id, f.parent_id, f.name, f.created_at, f.updated_at
              FROM drive_folder f JOIN chain c ON f.id = c.parent_id
            )
            SELECT id, parent_id, name, created_at, updated_at FROM chain
            """,
            DSL.val(folderIds.toArray(new Long[0])))
        .fetch(
            r ->
                new DriveFolderResponse(
                    r.get("id", Long.class),
                    r.get("parent_id", Long.class),
                    r.get("name", String.class),
                    r.get("created_at", OffsetDateTime.class),
                    r.get("updated_at", OffsetDateTime.class)));
  }

  /** 공간 휴지통의 폴더 trash_root 항목. */
  public List<TrashRow> listTrashedFolders(long spaceId) {
    return dsl.select(
            DRIVE_FOLDER.ID, DRIVE_FOLDER.NAME, DRIVE_FOLDER.PARENT_ID, DRIVE_FOLDER.TRASHED_AT)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
        .and(DRIVE_FOLDER.TRASH_ROOT.isTrue())
        .and(DRIVE_FOLDER.TRASHED_AT.isNotNull())
        .orderBy(DRIVE_FOLDER.TRASHED_AT.desc())
        .fetch(
            r ->
                new TrashRow(
                    r.get(DRIVE_FOLDER.ID),
                    r.get(DRIVE_FOLDER.NAME),
                    r.get(DRIVE_FOLDER.PARENT_ID),
                    r.get(DRIVE_FOLDER.TRASHED_AT)));
  }

  /** 휴지통 폴더 행. parentId = 원래 부모(null=루트). */
  public record TrashRow(long id, String name, Long parentId, java.time.OffsetDateTime trashedAt) {}

  /** op 단위 폴더 복원(trashed 해제). 바꾼 행 수를 돌려준다 — 0 이면 그 사이 영구삭제된 것이다(WP-2551). */
  public int restoreByOp(long opId) {
    return dsl.update(DRIVE_FOLDER)
        .setNull(DRIVE_FOLDER.TRASHED_AT)
        .setNull(DRIVE_FOLDER.TRASH_OP_ID)
        .set(DRIVE_FOLDER.TRASH_ROOT, false)
        .where(DRIVE_FOLDER.TRASH_OP_ID.eq(opId))
        .execute();
  }

  /** trash_root 폴더 메타(op·parent·space·name). 없거나 trash_root 아니면 empty. */
  public java.util.Optional<TrashRootMeta> findTrashRoot(long folderId) {
    var r =
        dsl.select(
                DRIVE_FOLDER.SPACE_ID,
                DRIVE_FOLDER.PARENT_ID,
                DRIVE_FOLDER.TRASH_OP_ID,
                DRIVE_FOLDER.NAME)
            .from(DRIVE_FOLDER)
            .where(DRIVE_FOLDER.ID.eq(folderId))
            .and(DRIVE_FOLDER.TRASH_ROOT.isTrue())
            .and(DRIVE_FOLDER.TRASHED_AT.isNotNull())
            .fetchOne();
    return r == null
        ? java.util.Optional.empty()
        : java.util.Optional.of(
            new TrashRootMeta(
                r.get(DRIVE_FOLDER.SPACE_ID),
                r.get(DRIVE_FOLDER.PARENT_ID),
                r.get(DRIVE_FOLDER.TRASH_OP_ID),
                r.get(DRIVE_FOLDER.NAME)));
  }

  /** 복원 시 부모 보정(루트로). */
  public void setParentToRoot(long folderId) {
    dsl.update(DRIVE_FOLDER)
        .setNull(DRIVE_FOLDER.PARENT_ID)
        .where(DRIVE_FOLDER.ID.eq(folderId))
        .execute();
  }

  /** 자기 자신(selfId) 제외하고 동명 살아있는 폴더 존재 여부. */
  public boolean existsInSpaceExcluding(long spaceId, Long parentId, String name, long selfId) {
    org.jooq.Condition parentCond =
        parentId == null ? DRIVE_FOLDER.PARENT_ID.isNull() : DRIVE_FOLDER.PARENT_ID.eq(parentId);
    return dsl.fetchExists(
        dsl.selectOne()
            .from(DRIVE_FOLDER)
            .where(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
            .and(parentCond)
            .and(DRIVE_FOLDER.NAME.eq(name))
            .and(DRIVE_FOLDER.ID.ne(selfId))
            .and(DRIVE_FOLDER.TRASHED_AT.isNull()));
  }

  /** 공간의 trashed 폴더 전체 삭제(FK CASCADE 로 하위 trashed 폴더 제거). */
  public void deleteTrashedRootsInSpace(long spaceId) {
    dsl.deleteFrom(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.SPACE_ID.eq(spaceId))
        .and(DRIVE_FOLDER.TRASHED_AT.isNotNull())
        .execute();
  }

  /** cutoff 이전에 버려진 trash_root 폴더(공간·id 오름차순 — 공간 잠금을 늘 같은 순서로 잡는다). */
  public List<ExpiredTrashRoot> expiredTrashRoots(java.time.OffsetDateTime cutoff) {
    return dsl.select(DRIVE_FOLDER.ID, DRIVE_FOLDER.SPACE_ID)
        .from(DRIVE_FOLDER)
        .where(DRIVE_FOLDER.TRASH_ROOT.isTrue())
        .and(DRIVE_FOLDER.TRASHED_AT.lt(cutoff))
        .orderBy(DRIVE_FOLDER.SPACE_ID, DRIVE_FOLDER.ID)
        .fetch(r -> new ExpiredTrashRoot(r.value1(), r.value2()));
  }

  /** 공간 잠금을 잡은 뒤 다시 확인 — 여전히 cutoff 이전의 trash_root 인가(그 사이 복원·삭제됐으면 거짓). */
  public boolean isExpiredTrashRoot(long id, java.time.OffsetDateTime cutoff) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(DRIVE_FOLDER)
            .where(DRIVE_FOLDER.ID.eq(id))
            .and(DRIVE_FOLDER.TRASH_ROOT.isTrue())
            .and(DRIVE_FOLDER.TRASHED_AT.lt(cutoff)));
  }

  /** 복원 메타. */
  public record TrashRootMeta(long spaceId, Long parentId, long opId, String name) {}

  /**
   * 폴더 서브트리(자기 자신 포함)의 모든 drive_file.file_id — 삭제 전 FILE 만료 처리용. BFS 로 하위 폴더를 수집해 CTE 없이 안전하게 처리.
   */
  public List<Long> findFileIdsUnderFolder(long folderId) {
    List<Long> subtree = collectSubtree(folderId, false);
    // 서브트리 내 모든 drive_file 의 "전 버전" blob file_id (#79 — 과거 버전 누락 방지)
    return dsl.select(com.workplace.jooq.Tables.DRIVE_FILE_VERSION.FILE_ID)
        .from(com.workplace.jooq.Tables.DRIVE_FILE_VERSION)
        .join(DRIVE_FILE)
        .on(DRIVE_FILE.ID.eq(com.workplace.jooq.Tables.DRIVE_FILE_VERSION.DRIVE_FILE_ID))
        .where(DRIVE_FILE.FOLDER_ID.in(subtree))
        .fetch(com.workplace.jooq.Tables.DRIVE_FILE_VERSION.FILE_ID);
  }

  /**
   * 살아 있는 서브트리(루트 포함)를 FOR UPDATE 로 잠그고 잠근 id 를 돌려준다(WP-3316) — 옮기는 동안 폴더 안으로 넣는 쓰기까지 막는다. 잠금을 기다리는
   * 동안 들어온 하위가 있을 수 있어 새 id 가 없을 때까지 다시 모은다. 루트가 없거나 휴지통이면 빈 목록.
   *
   * <p>전제: 호출자가 그 공간의 {@link #lockSpaceTree} 를 쥐고 있어야 한다. 폴더 이동은 트리 잠금으로만 막히므로, 쥐지 않으면 모으는 사이 하위가
   * 밖으로 나가거나 들어와 결과가 서브트리와 어긋날 수 있다.
   */
  public List<Long> lockLiveSubtree(long rootId) {
    return lockLiveSubtree(rootId, false);
  }

  /**
   * {@link #lockLiveSubtree(long)} 의 공유 잠금판 — 원본을 읽기만 하는 복사용(WP-3316). 하위 폴더의 삭제·이동은 막지만 폴더 안으로 넣는
   * 쓰기(새 폴더·업로드 등)는 막지 않으므로, 돌려준 뒤에도 새 하위가 생길 수 있다.
   */
  public List<Long> lockShareLiveSubtree(long rootId) {
    return lockLiveSubtree(rootId, true);
  }

  /** 서브트리 잠금의 본체 — 더 잠글 새 하위가 없을 때까지 모으고 잠근다. share 면 공유, 아니면 배타 잠금. */
  private List<Long> lockLiveSubtree(long rootId, boolean share) {
    Set<Long> locked = new LinkedHashSet<>();
    List<Long> fresh = collectSubtree(rootId, true);
    while (!fresh.isEmpty()) {
      var rows =
          dsl.select(DRIVE_FOLDER.ID)
              .from(DRIVE_FOLDER)
              .where(DRIVE_FOLDER.ID.in(fresh))
              .and(DRIVE_FOLDER.TRASHED_AT.isNull())
              .orderBy(DRIVE_FOLDER.ID);
      List<Long> got = (share ? rows.forShare() : rows.forUpdate()).fetch(DRIVE_FOLDER.ID);
      locked.addAll(got);
      if (got.isEmpty() || !locked.contains(rootId)) {
        break;
      }
      fresh = collectSubtree(rootId, true).stream().filter(id -> !locked.contains(id)).toList();
    }
    return locked.contains(rootId) ? new ArrayList<>(locked) : List.of();
  }

  /**
   * 폴더 행의 공간만 바꾼다(WP-3316). parent_id 는 그대로다.
   *
   * <p>전제: 같은 트랜잭션에서 방금 {@link #lockLiveSubtree} 로 잠근 id 만 넘긴다 — 휴지통·원본 공간 여부를 여기서 다시 확인하지 않는다.
   *
   * <p>이름 유일 인덱스가 (space, parent, name) 이라 루트를 옮길 때 {@link #updateParent} 와의 순서가 중요하다. 지금 부모가 null
   * 이고 새 부모가 있으면 updateParent 를 먼저(아니면 대상 루트의 동명 폴더와 부딪친다), 그 밖에는 이 메서드를 먼저 부른다(아니면 원본 루트의 동명 폴더와
   * 부딪친다).
   */
  public void moveToSpace(List<Long> folderIds, long targetSpaceId) {
    if (folderIds.isEmpty()) return;
    dsl.update(DRIVE_FOLDER)
        .set(DRIVE_FOLDER.SPACE_ID, targetSpaceId)
        .where(DRIVE_FOLDER.ID.in(folderIds))
        .execute();
  }

  /**
   * {@link #moveToSpace} 뒤에 부른다(WP-3316). 옮긴 폴더의 자식 중 아직 원본 공간인 것(휴지통 폴더)은 원본에 남기고 부모를 끊는다 — 복원하면
   * 원본 공간 루트로 돌아간다.
   */
  public void detachTrashedChildren(List<Long> folderIds, long sourceSpaceId) {
    if (folderIds.isEmpty()) return;
    dsl.update(DRIVE_FOLDER)
        .setNull(DRIVE_FOLDER.PARENT_ID)
        .where(DRIVE_FOLDER.PARENT_ID.in(folderIds))
        .and(DRIVE_FOLDER.SPACE_ID.eq(sourceSpaceId))
        .execute();
  }
}
