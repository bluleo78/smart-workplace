package com.workplace.drive.service;

import static com.workplace.global.realtime.ResourceChangedEvent.OP_CREATED;
import static com.workplace.global.realtime.ResourceChangedEvent.OP_DELETED;
import static com.workplace.global.realtime.ResourceChangedEvent.OP_UPDATED;

import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.DriveFolderPathSegment;
import com.workplace.drive.dto.DriveFolderResponse;
import com.workplace.drive.dto.DriveItemListResponse;
import com.workplace.drive.dto.DriveLocationResponse;
import com.workplace.drive.exception.DriveDuplicateNameException;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveInvalidTargetException;
import com.workplace.drive.outbound.DriveChangeNotifier;
import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.drive.repository.DriveFolderRepository;
import com.workplace.drive.repository.DriveStarRepository;
import com.workplace.global.util.SafeFileNames;
import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 폴더 CRUD + 항목(폴더+파일) 목록. */
@Service
@RequiredArgsConstructor
public class DriveFolderService {
  private final DriveFolderRepository folders;
  private final DriveFileRepository files;
  private final DriveSpaceService spaceService;
  private final DrivePermissions perms;
  private final DriveBlobCopier blobCopier;
  private final DriveQuotaService quota;
  private final org.jooq.DSLContext dsl;

  /** 폴더 목록 행에 내 별표 여부를 붙인다(WP-1698). */
  private final DriveStarRepository stars;

  /** 드라이브 변경 resource.changed 발행(WP-63). */
  private final DriveChangeNotifier notifier;

  @Transactional
  public DriveFolderResponse create(long callerId, long spaceId, Long parentId, String name) {
    perms.requireRole(spaceId, callerId, "EDITOR");
    // 폴더명 정규화·검사 — NFC(중복검사·검색 일관) + 경로 문자·"."·".." 차단(ZIP 경로 안전, WP-339).
    String folderName = SafeFileNames.validate(name, "폴더");
    perms.lockSpaceForInsert(spaceId); // 폴더·파일 행보다 먼저
    requireLiveParent(spaceId, parentId);
    // 같은 이름이 있으면 409 — 「있나 확인 → 넣기」로 나누면 그 사이 같은 이름을 동시에 만드는 요청이 유니크 위반(트랜잭션 깨짐, DB 원문 409)을
    // 냈다(WP-1619). 「없을 때만 넣기」 한 문장으로 확인과 넣기를 함께 하고, 비면(이미 있음·동시 요청이 먼저 만듦) 같은 이름 충돌로 알린다.
    long id =
        folders
            .insertIfAbsent(spaceId, parentId, folderName)
            .orElseThrow(() -> new DriveDuplicateNameException(folderName));
    // 공간·부모 행, 이름 유일 인덱스를 기다렸을 수 있어 넣은 뒤 권한을 다시 본다 — 거절되면 롤백(WP-3405).
    perms.requireRole(spaceId, callerId, "EDITOR");
    notifier.itemsChanged(OP_CREATED, spaceId, List.of(id), callerId);
    return folders.findById(id).orElseThrow(() -> new DriveFolderNotFoundException(id));
  }

  /** resolveOrCreate 가 「없을 때만 넣기 → 다시 찾기」를 되풀이하는 최대 횟수(WP-1619). */
  static final int RESOLVE_MAX_ATTEMPTS = 3;

  /**
   * 폴더 merge 해석 — 같은 (space, parent, name) live 폴더가 있으면 그 id 를 반환하고, 없으면 새로 만든다. 폴더 업로드의 구조
   * 재생(merge-on-conflict)에서 사용한다. 같은 이름을 동시에 해석해도 모두 같은 폴더를 받는다(WP-1619).
   */
  @Transactional
  public DriveFolderResponse resolveOrCreate(
      long callerId, long spaceId, Long parentId, String name) {
    perms.requireRole(spaceId, callerId, "EDITOR");
    // 폴더명 NFC 정규화(merge 키 일관) + 경로·제어 문자는 "_" 로(WP-339). 업로드하는 폴더 이름은 사용자가 고칠 수 없어, 거절하면 트리가
    // 반쯤 올라간 채 멈추므로 바꿔 받는다.
    String nfcName = SafeFileNames.sanitize(name, "_");
    perms.lockSpaceForInsert(spaceId); // 폴더·파일 행보다 먼저
    requireLiveParent(spaceId, parentId);
    // 이미 있으면 그대로 돌려준다 — 기존 폴더 재사용(merge)은 변경이 아니라 알림을 내지 않는다.
    Optional<DriveFolderResponse> existing = findLive(spaceId, parentId, nfcName);
    if (existing.isPresent()) {
      return existing.get();
    }
    // 없으면 「없을 때만 넣기」로 만든다. 찾기와 넣기 사이에 같은 이름을 동시에 해석하는 요청(폴더 업로드의 여러 파일)이 먼저 넣으면, 그냥 넣기는
    // 유니크 위반으로 트랜잭션이 깨져 409 가 났다. ON CONFLICT DO NOTHING 은 위반 없이 빈 결과를 돌려준다.
    for (int attempt = 0; attempt < RESOLVE_MAX_ATTEMPTS; attempt++) {
      Optional<Long> inserted = folders.insertIfAbsent(spaceId, parentId, nfcName);
      if (inserted.isPresent()) {
        long id = inserted.get();
        // 넣기까지 기다리는 사이 권한을 잃었으면 거절하고 롤백한다(WP-3405).
        perms.requireRole(spaceId, callerId, "EDITOR");
        // 이 호출이 실제로 넣었을 때만 생성 알림을 낸다.
        notifier.itemsChanged(OP_CREATED, spaceId, List.of(id), callerId);
        return folders.findById(id).orElseThrow(() -> new DriveFolderNotFoundException(id));
      }
      // 비었다 = 동시 요청이 먼저 만들었다. READ COMMITTED 에서 INSERT 는 먼저 넣은 트랜잭션이 커밋될 때까지 기다렸다 DO NOTHING 이 되고,
      // 이어지는 SELECT 는 새 문장이라 그 커밋된 행을 본다 — 그 폴더를 돌려준다(내가 만든 게 아니니 알림 없음). 먼저 넣은 쪽이 롤백하면 INSERT 가
      // 그대로 들어가므로 이 길로 오지 않는다.
      Optional<DriveFolderResponse> winner = findLive(spaceId, parentId, nfcName);
      if (winner.isPresent()) {
        return winner.get();
      }
      // 다시 찾아도 없으면 넣기와 찾기 사이에 누군가 그 폴더를 휴지통으로 보내거나 이름을 바꾼 것(드묾)이다. 웹 업로드 큐는 resolve 를 다시 부르지
      // 않아 여기서 실패하면 그 아래 업로드가 멈추므로, 서버가 넣기부터 다시 해 본다(각 문장이 새 스냅샷이라 같은 트랜잭션에서도 새 상태를 본다).
    }
    // 정해 둔 횟수만큼 매번 엇갈렸다면 더 버티지 않고, 생성(create)의 같은 이름 충돌과 같은 409 로 알린다.
    throw new DriveDuplicateNameException(nfcName);
  }

  /** 같은 (space, parent, name) 의 살아있는 폴더(resolveOrCreate 의 찾기). */
  private Optional<DriveFolderResponse> findLive(long spaceId, Long parentId, String name) {
    return folders.findIdInSpace(spaceId, parentId, name).flatMap(folders::findById);
  }

  @Transactional
  public DriveFolderResponse rename(long callerId, long folderId, String name) {
    long spaceId = requireFolderSpace(callerId, folderId, "EDITOR");
    name = SafeFileNames.validate(name, "폴더"); // 폴더명 정규화·검사(검색 일관 + 경로 문자 차단, WP-339).
    // WP-3316: 공간을 넘는 이동과 차례를 정한다 — 기다리는 동안 옮겨졌으면 권한을 본 공간이 아니므로 404.
    folders.lockSpaceTree(spaceId);
    requireStillInSpace(folderId, spaceId);
    folders.rename(folderId, name);
    // 업로드가 쥔 폴더 행을 UPDATE 가 기다릴 수 있어 쓰기 뒤에 권한을 다시 본다 — 거절되면 롤백(WP-3366).
    perms.requireRole(spaceId, callerId, "EDITOR");
    notifier.itemsChanged(OP_UPDATED, spaceId, List.of(folderId), callerId);
    return folders.findById(folderId).orElseThrow(() -> new DriveFolderNotFoundException(folderId));
  }

  /**
   * 폴더 삭제 가능 여부만 판정한다(쓰기 없음 — 휴지통 op 시퀀스 미증가). #842 — 확인 카드 사전검증(dry-run)과 실행 경로가 공유하는 술어. {@link
   * #delete} 가 같은 {@link #requireFolderSpace} 경로를 쓰므로 술어 포크가 없다.
   *
   * @throws DriveFolderNotFoundException 폴더 없음
   * @throws com.workplace.drive.exception.DriveSpaceNotFoundException 공간 비멤버(존재 은닉)
   * @throws com.workplace.drive.exception.DriveForbiddenException EDITOR 미만 · 보관된 공간
   */
  @Transactional(readOnly = true)
  public void validateDeletable(long callerId, long folderId) {
    requireFolderSpace(callerId, folderId, "EDITOR");
  }

  /** 삭제 = 휴지통으로(soft, 통째). 살아있는 서브트리 전체를 같은 op 로 마킹. blob 보존. */
  @Transactional
  public void delete(long callerId, long folderId) {
    // 권한을 본 바로 그 공간 id 를 쓴다(WP-3316) — 다시 읽으면 그 사이 옮겨진, 권한을 보지 않은 공간이 나올 수 있다.
    long spaceId = requireFolderSpace(callerId, folderId, "EDITOR");
    // WP-2545: 겹치는 서브트리(폴더 P 와 하위 C)를 지우는 삭제끼리 폴더 행 잠금 순서가 엇갈려 교착하던 것을, 이동·복사와 같은 공간 구조
    // 잠금으로 먼저 차례를 정해 막는다. 이 앞에서는 행 잠금을 잡지 않는다(잠금 순서: 공간 → 폴더 행 → 파일 행).
    folders.lockSpaceTree(spaceId);
    requireStillInSpace(folderId, spaceId);
    long opId = dsl.nextval(com.workplace.jooq.Sequences.DRIVE_TRASH_OP_SEQ);
    DriveFolderRepository.TrashedSubtree subtree =
        folders.markSubtreeFoldersTrashed(folderId, opId);
    // 동시 요청이 먼저 지웠으면 이 요청이 지운 것이 아니다 — 404 로 끝내 롤백하고 파일 단계·알림을 건너뛴다(WP-2540).
    if (!subtree.markedFolderIds().contains(folderId)) {
      throw new DriveFolderNotFoundException(folderId);
    }
    trashSubtreeFiles(List.of(subtree), List.of());
    // 파일 행 잠금이 마지막 대기라 여기서 권한을 다시 본다 — 거절되면 휴지통 표시까지 함께 되돌아간다(WP-3366).
    perms.requireRole(spaceId, callerId, "EDITOR");
    notifier.itemsChanged(OP_DELETED, spaceId, List.of(folderId), callerId);
  }

  /**
   * 삭제의 파일 단계 — 삭제 잠금 순서 규칙이 있는 단 한 곳(WP-2532). 호출자는 먼저 폴더 행을 휴지통 표시({@code
   * markSubtreeFoldersTrashed})해야 한다. 순서는 폴더 행 → 영향 파일 행 id 오름차순(표시한 서브트리 파일 + extraFileIds 를 한
   * 쿼리로) → 파일 표시다. 일반 이동·동명 업로드(대상 폴더 → 파일)와 벌크 이동·되돌리기(파일 id 순) 어느 쪽과도 반대 순서로 기다리지 않아 교착하지 않는다.
   *
   * @param subtrees 폴더 표시를 마친 서브트리들(각자 op id 를 가짐)
   * @param extraFileIds 서브트리 밖에서 함께 지울 파일 id(없으면 빈 목록)
   * @return 잠근 살아 있는 파일 id — 일괄 삭제가 고른 파일 중 잠근 것만 판정하는 데 쓴다(WP-2535)
   */
  List<Long> trashSubtreeFiles(
      List<DriveFolderRepository.TrashedSubtree> subtrees, Collection<Long> extraFileIds) {
    List<Long> locked =
        files.lockLiveRowsByIdsOrFolders(
            extraFileIds, subtrees.stream().flatMap(s -> s.folderIds().stream()).toList());
    subtrees.forEach(folders::markSubtreeFilesTrashed);
    return locked;
  }

  @Transactional(readOnly = true)
  public DriveItemListResponse listItems(long callerId, long spaceId, Long parentId) {
    return listItems(callerId, spaceId, parentId, null, null);
  }

  /** 한 번에 돌려줄 항목 수 상한 — 파일 행마다 저장소 존재 확인이 있어 한 번에 너무 많이 읽지 않게 한다. */
  static final int MAX_ITEMS_PAGE = 1000;

  /**
   * 폴더 항목 한 페이지(WP-352). limit 이 null 이면 페이지 없이 전체를 돌려줘 기존 호출(웹 브라우즈)이 그대로 동작한다. limit 이 있으면 폴더
   * 먼저·파일 다음(각각 이름순)인 합본 순서에서 offset 부터 limit 개를 돌려준다 — 폴더 구간과 파일 구간의 경계를 폴더 수로 계산해 한 페이지가 두 구간에 걸칠
   * 수 있다. 더 있는지는 호출자가 limit+1 을 요청해 확인한다.
   *
   * <p>parentId 가 있으면 그 폴더가 이 공간에 있고 휴지통이 아닐 때만 조회한다 — 아니면 폴더 없음(404)이다(WP-2576).
   */
  @Transactional(readOnly = true)
  public DriveItemListResponse listItems(
      long callerId, long spaceId, Long parentId, Integer limit, Integer offset) {
    perms.requireRole(spaceId, callerId, "VIEWER");
    // WP-2576: 없거나 지워졌거나 이 공간에 없는 폴더를 부모로 주면 200 빈 목록 대신 404 — 화면이 빈 폴더로 오인하지 않고 「찾을 수 없음」을 보이게 한다.
    if (parentId != null && folders.findNameInSpace(spaceId, parentId).isEmpty()) {
      throw new DriveFolderNotFoundException(parentId);
    }
    if (limit == null) {
      return withStars(
          callerId,
          folders.listChildFolders(spaceId, parentId),
          files.listInFolder(spaceId, parentId));
    }
    int lim = Math.min(Math.max(limit, 1), MAX_ITEMS_PAGE);
    int off = offset == null ? 0 : Math.max(offset, 0);
    int folderCount = folders.countChildFolders(spaceId, parentId);
    List<DriveFolderResponse> fl =
        off < folderCount ? folders.listChildFolders(spaceId, parentId, lim, off) : List.of();
    int rest = lim - fl.size();
    List<DriveFileResponse> fi =
        rest > 0
            ? files.listInFolder(spaceId, parentId, rest, Math.max(off - folderCount, 0))
            : List.of();
    return withStars(callerId, fl, fi);
  }

  /**
   * 목록 행마다 내가 별표했는지(starred)를 붙인다(WP-1698) — 이 페이지의 id 로 한 번만 묻는다(행마다 묻지 않는다). 공간 화면 행의 작은 별·메뉴 문구와
   * 보기 창 별표 단추가 이 값을 쓴다.
   */
  private DriveItemListResponse withStars(
      long callerId, List<DriveFolderResponse> fl, List<DriveFileResponse> fi) {
    DriveStarRepository.Starred starred =
        stars.starredAmong(
            callerId,
            fi.stream().map(DriveFileResponse::id).toList(),
            fl.stream().map(DriveFolderResponse::id).toList());
    return new DriveItemListResponse(
        fl.stream().map(f -> f.withStarred(starred.folderIds().contains(f.id()))).toList(),
        fi.stream().map(f -> f.withStarred(starred.fileIds().contains(f.id()))).toList());
  }

  /**
   * 파일·폴더의 지금 위치(WP-3317) — 둘 다 주면 파일 기준이다(파일만 옮기면 옛 주소의 folderId 는 낡는다). 지금 공간의 VIEWER 로 판정하고, 없는
   * 대상·휴지통·비구성원은 같은 「없음」 404 라 id 를 넣어 보는 것만으로 있는지 알 수 없다.
   *
   * @throws IllegalArgumentException 둘 다 없음(400)
   */
  @Transactional(readOnly = true)
  public DriveLocationResponse location(long callerId, Long fileId, Long folderId) {
    if (fileId != null) {
      DriveFileRepository.DriveFileRow row =
          files.findRow(fileId).orElseThrow(() -> new DriveFileNotFoundException(fileId));
      perms.requireFileViewer(row.spaceId(), callerId, fileId);
      return new DriveLocationResponse(row.spaceId(), row.folderId());
    }
    if (folderId == null) {
      throw new IllegalArgumentException("fileId 또는 folderId 가 필요합니다");
    }
    long spaceId =
        folders.findSpaceId(folderId).orElseThrow(() -> new DriveFolderNotFoundException(folderId));
    perms.hidingNonMember(
        () -> perms.requireRole(spaceId, callerId, "VIEWER"),
        () -> new DriveFolderNotFoundException(folderId));
    return new DriveLocationResponse(spaceId, folderId);
  }

  /**
   * 채팅 앱 링크 카드용 폴더 이름·공간(WP-1536). 링크에 적힌 공간이 아니라 폴더가 지금 있는 공간으로 판정한다 — 폴더를 다른 공간으로 옮겨도 옛 링크의 카드가
   * 나온다(WP-3317).
   *
   * <p>공간 판정·이름은 공간을 열 때와 같은 {@link DriveSpaceService#getSpace}(VIEWER — 폴더 목록 {@link #listItems} 와
   * 같은 역할)를 쓴다. 비멤버의 「공간 없음」은 「폴더 없음」으로 바꾸고({@link DrivePermissions#hidingNonMember}), 없는 폴더·휴지통
   * 폴더도 같은 「폴더 없음」 404 다 — 폴더 id 를 넣어 보는 것만으로 있는지 알 수 없다.
   */
  @Transactional(readOnly = true)
  public DriveFolderLinkCard linkCard(long callerId, long folderId) {
    long spaceId =
        folders.findSpaceId(folderId).orElseThrow(() -> new DriveFolderNotFoundException(folderId));
    String spaceName =
        perms.hidingNonMember(
            () -> spaceService.getSpace(callerId, spaceId).name(),
            () -> new DriveFolderNotFoundException(folderId));
    String name =
        folders
            .findNameInSpace(spaceId, folderId)
            .orElseThrow(() -> new DriveFolderNotFoundException(folderId));
    return new DriveFolderLinkCard(name, spaceName, spaceId);
  }

  /**
   * 폴더의 조상 경로(루트→대상) 세그먼트 목록 — breadcrumb 용. 공간 전체 폴더를 1회 로드해 부모 체인을 거슬러 올라간 뒤 역순(루트가 앞)으로 반환한다.
   * 사이클 가드(1000).
   */
  @Transactional(readOnly = true)
  public List<DriveFolderPathSegment> path(long callerId, long folderId) {
    long spaceId =
        folders.findSpaceId(folderId).orElseThrow(() -> new DriveFolderNotFoundException(folderId));
    perms.requireRole(spaceId, callerId, "VIEWER");
    Map<Long, DriveFolderResponse> byId = new HashMap<>();
    for (DriveFolderResponse f : folders.listAllFolders(spaceId)) {
      byId.put(f.id(), f);
    }
    Deque<DriveFolderPathSegment> parts = new ArrayDeque<>();
    Long cur = folderId;
    int guard = 0;
    while (cur != null && byId.containsKey(cur) && guard++ < 1000) {
      DriveFolderResponse f = byId.get(cur);
      parts.addFirst(new DriveFolderPathSegment(f.id(), f.name()));
      cur = f.parentId();
    }
    // 사이클로 가드가 트립되면 조용히 잘린 경로를 반환하지 않고 손상 데이터를 감지 가능하게 예외
    if (guard >= 1000) {
      throw new IllegalStateException("폴더 경로 사이클 감지: folderId=" + folderId);
    }
    return new ArrayList<>(parts);
  }

  /** 이동 — 같은 공간 내 다른 부모로 parent_id 변경. 자신·하위로의 이동은 거부. */
  @Transactional
  public void move(long callerId, long folderId, Long targetParentId) {
    move(callerId, folderId, targetParentId, true, null);
  }

  /**
   * 이동 본체. notify=false 면 resource.changed 를 발행하지 않는다 — 벌크 이동이 항목마다 발행하지 않고 끝에서 1건으로 묶기 위함(WP-63).
   * 반환값은 폴더가 속한 공간 id(no-op 이동 포함) — 벌크 이동이 공간별 통지를 묶을 때 항목마다 사전 조회하지 않게 한다.
   *
   * @param expectedSpaceId 폴더가 있어야 하는 공간(WP-3316, null 이면 보지 않는다) — 다른 공간에 있으면 없는 폴더와 같은 404
   */
  @Transactional
  public long move(
      long callerId, long folderId, Long targetParentId, boolean notify, Long expectedSpaceId) {
    long spaceId = requireExpectedSpace(folderId, expectedSpaceId);
    requireEditorHidingFolder(spaceId, callerId, folderId);
    // 하위 여부 확인과 부모 변경 사이에 같은 공간의 다른 이동이 끼어들면 순환이 생긴다(WP-762) — 확인 전에 공간 구조를 잠근다.
    folders.lockSpaceTree(spaceId);
    requireStillInSpace(folderId, spaceId);
    // WP-2894: 잠금 뒤에 다시 읽어 그사이 휴지통·개명·이동을 본다(findById 는 휴지통 행을 거르므로 휴지통이면 404).
    DriveFolderResponse self =
        folders.findById(folderId).orElseThrow(() -> new DriveFolderNotFoundException(folderId));
    validateTarget(spaceId, folderId, targetParentId);
    // 같은 부모로의 이동은 no-op — 자기 자신과의 이름 충돌로 인한 잘못된 409 방지
    if (java.util.Objects.equals(self.parentId(), targetParentId)) {
      return spaceId;
    }
    if (folders.existsInSpace(spaceId, targetParentId, self.name())) {
      throw new DriveDuplicateNameException(self.name());
    }
    // 잠금을 기다리는 동안 상위 폴더 삭제가 이 폴더를 휴지통으로 보냈으면 0 건이다(WP-2894) — 휴지통 폴더를 옮기지 않고 404 로 끝낸다.
    if (folders.updateParent(folderId, targetParentId) == 0) {
      throw new DriveFolderNotFoundException(folderId);
    }
    // 업로드가 쥔 폴더 행을 UPDATE 가 기다릴 수 있어 쓰기 뒤에 권한을 다시 본다 — 거절되면 롤백(WP-3366).
    requireEditorHidingFolder(spaceId, callerId, folderId);
    if (notify) {
      notifier.itemsChanged(OP_UPDATED, spaceId, List.of(folderId), callerId);
    }
    return spaceId;
  }

  /** 폴더 id 로 들어온 요청의 편집 권한 확인 — 비구성원은 없는 폴더와 같은 404 라 폴더가 어느 공간에 있는지 알 수 없다(WP-3316). */
  private void requireEditorHidingFolder(long spaceId, long callerId, long folderId) {
    perms.hidingNonMember(
        () -> perms.requireRole(spaceId, callerId, "EDITOR"),
        () -> new DriveFolderNotFoundException(folderId));
  }

  /** 복사 — 폴더가 있어야 하는 공간을 따지지 않는 {@link #copy(long, long, Long, Long)}. */
  @Transactional(rollbackFor = IOException.class)
  public DriveFolderResponse copy(long callerId, long folderId, Long targetParentId)
      throws IOException {
    return copy(callerId, folderId, targetParentId, null);
  }

  /**
   * 복사 — 폴더 서브트리 전체를 대상 부모 밑으로 재귀 복제. 각 파일은 blob 물리 복제(영구).
   *
   * <p>단일 `@Transactional`(IOException 도 롤백, WP-3316) — 중간 실패 시 복제된 모든 folder·file·drive_file row 가
   * 함께 롤백된다(부분 커밋 없음). 단일 txn 이라 임시-expiry→promote 단계는 불필요. 롤백 때 디스크 blob 을 지우는 규칙은 copyFile 주석 참조.
   *
   * @param expectedSpaceId 폴더가 있어야 하는 공간(WP-3316, null 이면 보지 않는다) — 다른 공간에 있으면 없는 폴더와 같은 404
   */
  @Transactional(rollbackFor = IOException.class)
  public DriveFolderResponse copy(
      long callerId, long folderId, Long targetParentId, Long expectedSpaceId) throws IOException {
    long spaceId = requireExpectedSpace(folderId, expectedSpaceId);
    requireEditorHidingFolder(spaceId, callerId, folderId);
    // 이동과 같은 이유로 확인 전에 공간 구조를 잠근다(WP-762) — 복사 중 대상이 원본 하위로 옮겨지면 복제가 끝없이 이어진다.
    folders.lockSpaceTree(spaceId);
    perms.lockSpaceForInsert(spaceId); // 폴더·파일 행보다 먼저
    requireStillInSpace(folderId, spaceId);
    validateTarget(spaceId, folderId, targetParentId);
    return copyLocked(
        callerId,
        spaceId,
        spaceId,
        folderId,
        targetParentId,
        () -> requireEditorHidingFolder(spaceId, callerId, folderId));
  }

  /**
   * 폴더 복사의 본체 — 원본 하위 잠금 → 동명 검사 → 용량 잠금 → 파일 잠금 → 권한 재확인 → 할당량 → 복제 → 권한 재확인 → 할당량 → 알림. 권한·공간 구조
   * 잠금·대상 폴더 확인은 호출자가 끝낸 뒤 부른다. 공간을 넘는 복사({@link DriveSpaceTransferService}, WP-3316)도 함께 쓴다.
   *
   * @param recheckEditable 호출자의 편집 권한 확인 — 마지막 잠금 뒤(blob 을 만들기 전, WP-3366)와 복제 INSERT 뒤(WP-3405)에
   *     부른다
   */
  DriveFolderResponse copyLocked(
      long callerId,
      long sourceSpaceId,
      long targetSpaceId,
      long folderId,
      Long targetParentId,
      Runnable recheckEditable)
      throws IOException {
    // 원본은 읽기만 하므로 공유 잠금 — 복사하는 동안 원본 폴더에 새 폴더를 만들거나 파일을 넣는 일을 막지 않는다(WP-3342).
    List<Long> subtree = folders.lockShareLiveSubtree(folderId);
    if (subtree.isEmpty()) {
      throw new DriveFolderNotFoundException(folderId);
    }
    DriveFolderResponse src =
        folders.findById(folderId).orElseThrow(() -> new DriveFolderNotFoundException(folderId));
    if (folders.existsInSpace(targetSpaceId, targetParentId, src.name())) {
      throw new DriveDuplicateNameException(src.name());
    }
    // 쿼터 강제(WP-697): 용량 잠금 뒤에 파일을 잠그고 크기를 센다 — 센 파일은 복사하는 동안 지워지거나 커지지 않는다. 넘치면 blob 을 하나도 만들지 않는다.
    quota.lockTenant();
    files.lockShareRowsInFolders(subtree);
    recheckEditable.run();
    quota.assertWithinQuota(folders.sumLiveFileBytesInSubtree(folderId));
    long newRootId =
        copyTree(
            callerId,
            sourceSpaceId,
            targetSpaceId,
            folderId,
            targetParentId,
            src.name(),
            new HashSet<>());
    // 복제하며 넣는 INSERT 가 같은 이름을 쓰던 요청을 기다릴 수 있어 다시 본다(WP-3405).
    recheckEditable.run();
    // 폴더는 공유 잠금이라 센 뒤에 다른 곳에서 옮겨 온 파일까지 복제했을 수 있다 — 다 만든 뒤 한도를 다시 보고, 넘었으면 모두 되돌린다.
    quota.assertWithinQuota(0);
    notifier.itemsChanged(OP_CREATED, targetSpaceId, List.of(newRootId), callerId);
    return folders
        .findById(newRootId)
        .orElseThrow(() -> new DriveFolderNotFoundException(newRootId));
  }

  /**
   * 한 폴더를 대상 밑에 만들고, 그 안의 파일(blob 복제)·하위 폴더를 재귀 복제. 새 루트 폴더 id 반환. visited 는 이미 복제한 원본 폴더 — 경합으로
   * 저장된 순환(WP-762)이 원본에 있어도 같은 폴더를 다시 복제하며 끝없이 내려가지 않게 한다.
   *
   * <p>원본은 sourceSpaceId 에서 읽고 복제본은 targetSpaceId 에 만든다(같은 공간 복사는 둘이 같다). {@link #copyLocked} 만
   * 부른다.
   */
  private long copyTree(
      long callerId,
      long sourceSpaceId,
      long targetSpaceId,
      long srcFolderId,
      Long destParentId,
      String name,
      Set<Long> visited)
      throws IOException {
    visited.add(srcFolderId);
    long newFolderId = folders.insert(targetSpaceId, destParentId, name);
    for (DriveFileResponse f : files.listInFolder(sourceSpaceId, srcFolderId)) {
      // 복제 + 내용 추출 요청(WP-695) — 폴더 복사 안 파일도 내용 검색·AI 요약 대상.
      long newFid = blobCopier.copy(f.fileId(), callerId);
      // insertWithInitialVersion 으로 폴더 복사 내 파일도 v1 버전 행 생성(#79 불변식 강제)
      files.insertWithInitialVersion(
          targetSpaceId, newFolderId, newFid, f.name(), f.sizeBytes(), callerId);
    }
    for (DriveFolderResponse child : folders.listChildFolders(sourceSpaceId, srcFolderId)) {
      if (visited.contains(child.id())) continue;
      copyTree(
          callerId, sourceSpaceId, targetSpaceId, child.id(), newFolderId, child.name(), visited);
    }
    return newFolderId;
  }

  /** 대상 부모가 같은 공간이고 폴더 자신·하위(서브트리)가 아닌지 검증. null = 공간 루트. */
  private void validateTarget(long spaceId, long folderId, Long targetParentId) {
    if (targetParentId == null) {
      return;
    }
    // 대상 폴더를 공유 잠금한 채 확인한다 — 동시에 그 폴더를 지우는 요청과 차례를 정한다(WP-764).
    long targetSpace =
        folders
            .lockLiveSpaceId(targetParentId)
            .orElseThrow(() -> new DriveFolderNotFoundException(targetParentId));
    if (targetSpace != spaceId) {
      // WP-2644: 다른 공간의 실재 폴더는 없는 id 와 같은 404 — 존재 여부를 구분할 수 없게 한다.
      throw new DriveFolderNotFoundException(targetParentId);
    }
    if (folders.findSubtreeFolderIds(folderId).contains(targetParentId)) {
      throw new DriveInvalidTargetException("폴더 자신 또는 하위 폴더로는 이동/복사할 수 없습니다.");
    }
  }

  /**
   * 폴더가 그 공간에 살아 있는지 — 아니면 없는 폴더와 같은 404(WP-3316). 공간 구조 잠금 뒤의 재확인(잠금을 기다리는 동안 다른 공간으로 옮겨졌으면 권한을 본
   * 공간이 아니다)과 공간 이동·복사의 원본 확인이 함께 쓴다.
   */
  void requireStillInSpace(long folderId, long spaceId) {
    if (folders.findSpaceId(folderId).filter(id -> id == spaceId).isEmpty()) {
      throw new DriveFolderNotFoundException(folderId);
    }
  }

  /**
   * 폴더의 지금 공간 id. expectedSpaceId 가 있는데 다른 공간이면 권한을 보기 전에 없는 폴더와 같은 404(WP-3316) — 요청이 정한 공간을 벗어난
   * 폴더를 같은 공간 이동·복사로 건드리지 않게 한다.
   */
  private long requireExpectedSpace(long folderId, Long expectedSpaceId) {
    return folders
        .findSpaceId(folderId)
        .filter(id -> expectedSpaceId == null || id.equals(expectedSpaceId))
        .orElseThrow(() -> new DriveFolderNotFoundException(folderId));
  }

  /**
   * 새 폴더의 부모(있으면)가 같은 공간의 살아 있는 폴더인지 — 부모 행을 공유 잠금한 채 확인한다(WP-764). 없거나 휴지통이거나 다른 공간이면
   * 404(WP-2644). 전에는 부모를 보지 않아, 휴지통 폴더(또는 지우는 중인 폴더) 안에 보이지 않는 살아 있는 폴더가 생겼다.
   */
  private void requireLiveParent(long spaceId, Long parentId) {
    if (parentId == null) {
      return;
    }
    long parentSpace =
        folders
            .lockLiveSpaceId(parentId)
            .orElseThrow(() -> new DriveFolderNotFoundException(parentId));
    if (parentSpace != spaceId) {
      // WP-2644: 없는 부모와 같은 404 로 거절한다(타 공간 폴더 존재 비노출).
      throw new DriveFolderNotFoundException(parentId);
    }
  }

  private long requireFolderSpace(long callerId, long folderId, String minRole) {
    long spaceId =
        folders.findSpaceId(folderId).orElseThrow(() -> new DriveFolderNotFoundException(folderId));
    perms.requireRole(spaceId, callerId, minRole);
    return spaceId;
  }
}
