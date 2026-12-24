package com.workplace.drive.service;

import static com.workplace.global.realtime.ResourceChangedEvent.OP_DELETED;
import static com.workplace.global.realtime.ResourceChangedEvent.OP_UPDATED;

import com.workplace.audit.service.AuditLogService;
import com.workplace.drive.dto.BulkMoveRequest;
import com.workplace.drive.dto.DriveFolderResponse;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.exception.DriveMoveSourceChangedException;
import com.workplace.drive.exception.DriveSpaceNotFoundException;
import com.workplace.drive.outbound.DriveChangeNotifier;
import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.drive.repository.DriveFolderRepository;
import com.workplace.user.repository.UserRepository;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 벌크 이동/삭제 오케스트레이션. 모든 항목은 같은 공간(컨트롤러 spaceId)이어야 하며, 한 항목이라도 실패하면 전체 롤백된다(단일 트랜잭션). 삭제는 휴지통 최상위가
 * 되는 항목마다 따로 trash_op_id 를 받아, 휴지통에서 한 행을 복원하면 그 항목(과 하위)만 돌아온다(WP-1467).
 */
@Service
@RequiredArgsConstructor
public class DriveBulkService {
  private final DriveFileRepository files;
  private final DriveFolderRepository folders;
  private final DrivePermissions perms;
  private final org.jooq.DSLContext dsl;
  private final AuditLogService auditLogService;
  private final UserRepository userRepository;
  private final DriveFileService fileService;
  private final DriveFolderService folderService;

  /** 드라이브 변경 resource.changed 발행(WP-63) — 일괄 작업은 이벤트 1건에 ids 를 묶는다. */
  private final DriveChangeNotifier notifier;

  /**
   * 벌크 삭제 — 선택된 파일/폴더를 휴지통으로(soft). 휴지통 최상위가 되는 항목마다 단건 삭제처럼 자기 op-id 를 받는다(WP-1467) — 휴지통 화면은
   * 최상위마다 한 행·「복원」 버튼을 보여 주는데, 예전엔 배치 전체가 op-id 하나를 공유해 한 행만 복원해도 함께 지운 항목이 모두 돌아왔다. 항목이 요청
   * 공간(spaceId)에 속하지 않으면 없는 항목과 같은 not-found(404)로 전체 롤백.
   */
  @Transactional
  public void bulkDelete(long callerId, long spaceId, List<Long> fileIds, List<Long> folderIds) {
    perms.requireRole(spaceId, callerId, "EDITOR");
    // 같은 id 를 두 번 넣으면 두 번째가 이미 휴지통이라 404 로 전부 실패했다 — 한 번만, 개수는 상한까지(WP-795).
    DriveBulkSelection selection = DriveBulkSelection.of(fileIds, folderIds);
    fileIds = selection.fileIds();
    folderIds = selection.folderIds();
    // 1) 표시 전에 모두 확인한다 — 없는 항목·다른 공간 항목이 있으면 아무것도 지우지 않고 같은 404 로 거절.
    Map<Long, DriveFileRepository.DriveFileRow> fileRows = new LinkedHashMap<>();
    if (folderIds != null) {
      for (Long folderId : folderIds) {
        long fSpace =
            folders
                .findSpaceId(folderId)
                .orElseThrow(() -> new DriveFolderNotFoundException(folderId));
        if (fSpace != spaceId) {
          // 다른 공간 항목은 없는 항목과 같은 404 — 400 으로 갈리면 다른 사람 공간의 id 존재가 드러난다(WP-2627, WP-1422·1424 와 같은
          // 기준).
          throw new DriveFolderNotFoundException(folderId);
        }
      }
    }
    if (fileIds != null) {
      for (Long fileId : fileIds) {
        DriveFileRepository.DriveFileRow row =
            files.findRow(fileId).orElseThrow(() -> new DriveFileNotFoundException(fileId));
        if (row.spaceId() != spaceId) {
          throw new DriveFileNotFoundException(fileId);
        }
        fileRows.put(fileId, row);
      }
    }

    // 감사 로그에서 한 번의 벌크 삭제로 지운 파일들을 묶어 보기 위한 배치 키(bulkOpId).
    // 복원 단위(trash_op_id)로는 쓰지 않는다 — 복원 단위는 아래에서 최상위 항목마다 따로 받는다(WP-1467).
    long batchId = dsl.nextval(com.workplace.jooq.Sequences.DRIVE_TRASH_OP_SEQ);
    String username = usernameOf(callerId);
    // 2) 부모 폴더와 그 안의 폴더·파일을 함께 고르면 안쪽 항목은 부모와 함께 지워지므로 따로 표시하지 않는다(WP-782). 예전엔 부모를 먼저 표시한 뒤
    // 안쪽 항목을 「찾을 수 없음」 404 로 보고 전체를 실패시켰다. 안쪽 폴더를 따로 표시하면 휴지통 최상위(trash_root)로도 잘못 남는다.
    // 고른 폴더마다 하위(자기 제외)를 한 번씩만 모은다 — 어느 고른 폴더의 하위인 고른 폴더는 최상위로 표시하지 않는다.
    Set<Long> nested = new HashSet<>(); // 다른 고른 폴더의 하위
    // 최상위 폴더마다 표시한 서브트리(op id 포함) — 파일 잠금·표시가 이를 다시 조회하지 않고 그대로 쓴다(WP-2532).
    List<DriveFolderRepository.TrashedSubtree> trashedSubtrees = new ArrayList<>();
    if (folderIds != null && !folderIds.isEmpty()) {
      // 고른 폴더가 있으면 공간 구조 잠금(advisory)을 먼저 잡는다(WP-2545) — 겹치는 서브트리를 지우는 다른 삭제·이동·복사와 차례를 정해
      // 폴더 행 잠금 순서가 어긋나 생기는 교착(40P01)을 막는다. 파일만 고른 일괄 삭제는 폴더 구조를 건드리지 않아 잡지 않는다.
      // 이 잠금보다 앞선 검증(findSpaceId·findRow)은 행을 잠그지 않는 일반 조회여야 한다 — 행을 먼저 잡으면 공간 잠금과 순서가 뒤집혀 다시
      // 교착한다.
      folders.lockSpaceTree(spaceId);
      // WP-3316: 잠금을 기다리는 동안 다른 공간으로 옮겨진 폴더는 권한을 본 공간의 것이 아니다 — 404 로 전체를 되돌린다.
      // 그사이 휴지통으로 간 폴더(빈 값)는 전처럼 아래에서 건너뛴다.
      for (Long folderId : folderIds) {
        if (folders.findSpaceId(folderId).filter(id -> id != spaceId).isPresent()) {
          throw new DriveFolderNotFoundException(folderId);
        }
      }
    }
    // 영구 삭제와 차례를 정한다(WP-3382) — 구조 잠금을 잡지 않는 파일만의 삭제도 포함한다. 반드시 구조 잠금 뒤다: 공간 행을 쥔 채 구조 잠금을
    // 기다리면, 구조 잠금을 쥐고 공간 행을 기다리는 영구 삭제와 교착한다.
    perms.lockSpaceForInsert(spaceId); // 폴더·파일 행보다 먼저
    if (folderIds != null) {
      for (Long folderId : folderIds) {
        for (Long sub : folders.findSubtreeFolderIds(folderId)) {
          if (!sub.equals(folderId)) nested.add(sub);
        }
      }
      // 2-1) 폴더 행 먼저(WP-2532) — 최상위 폴더마다 폴더 행만 휴지통 표시한다. 파일 잠금 순서 규칙은
      // DriveFolderService#trashSubtreeFiles.
      for (Long folderId : folderIds) {
        // 최상위 폴더마다 새 op-id — 그 서브트리(안쪽 폴더·파일, 함께 고른 안쪽 항목 포함)는 이 op 로 묶여 부모와 함께 복원된다.
        if (!nested.contains(folderId)) {
          long opId = dsl.nextval(com.workplace.jooq.Sequences.DRIVE_TRASH_OP_SEQ);
          trashedSubtrees.add(folders.markSubtreeFoldersTrashed(folderId, opId));
        }
      }
    }
    // 2-2) 표시한 서브트리의 파일과 고른 파일을 잠그고 표시한다(WP-2532) — 서브트리 파일은 각 폴더의 op 로 묶인다.
    Set<Long> lockedIds =
        new HashSet<>(
            folderService.trashSubtreeFiles(
                trashedSubtrees, fileIds == null ? List.of() : fileIds));
    // 2-3) 잠근 뒤의 실제 상태로 고른 파일을 가른다(WP-2535). 잠그기 전에 읽은 행(폴더·삭제 여부)은 그사이 동시 이동·삭제로 어긋날 수 있어,
    // 이 파일이 폴더와 함께 지워졌는지·이미 다른 곳에서 지워졌는지를 지금의 trash_op_id 로 판단한다.
    // 판정은 잠근 행만 한다 — 잠근 행은 이 트랜잭션이 끝날 때까지 안 바뀐다. 잠금 때 이미 휴지통이라 빠진 고른 파일은 이 요청이 지운 것이 아니므로
    // 건너뛴다. 그사이 복원돼 살아 있더라도 여기서 지우면 WP-2532 잠금 순서(id 오름차순 일괄 잠금) 밖에서 행을 잠가 벌크 이동과 교착할 수 있다.
    // 잠근 행은 살아 있었고 이 트랜잭션만 바꾸므로, 지금 op 가 있으면 이 요청의 서브트리 표시로 고른 폴더와 함께 지워진 것이다.
    // 조회는 고른 파일 중 잠근 것만 넘긴다 — lockedIds 에는 고른 폴더 서브트리의 모든 파일이 들어 있어 그대로 넘기면 폴더 크기만큼의
    // IN 조회가 돌고, 아주 큰 폴더면 바인드 값 상한(32767)에 닿아 일괄 삭제 전체가 실패한다.
    Set<Long> pickedLocked = new HashSet<>(fileRows.keySet());
    pickedLocked.retainAll(lockedIds);
    // WP-3316: 잠그기 전에 다른 공간으로 옮겨진 파일이 있으면 404 로 전체를 되돌린다(권한은 이 공간만 봤다).
    files
        .findAnyOutsideSpace(pickedLocked, spaceId)
        .ifPresent(
            id -> {
              throw new DriveFileNotFoundException(id);
            });
    // 잠금을 기다리는 사이 권한이 빠졌을 수 있어 다시 본다 — 거절되면 앞의 휴지통 표시도 되돌아간다(WP-3366).
    perms.requireRole(spaceId, callerId, "EDITOR");
    Map<Long, Long> trashOps = files.findTrashOpIds(pickedLocked);
    List<Long> notifiedFileIds = new ArrayList<>();
    for (DriveFileRepository.DriveFileRow row : fileRows.values()) {
      long fileId = row.id();
      if (!pickedLocked.contains(fileId)) continue; // 잠금 때 이미 휴지통·없음 — 이 요청이 지운 것이 아니다
      if (trashOps.get(fileId) != null) {
        notifiedFileIds.add(fileId); // 고른 폴더와 함께 지워짐 — 알림만(감사는 폴더 몫)
        continue;
      }
      // 아직 살아 있는 최상위 파일 — 자기 op-id 로 표시한다(WP-1467). 바꾼 행이 없으면 건너뛴다(방어).
      long fileOpId = dsl.nextval(com.workplace.jooq.Sequences.DRIVE_TRASH_OP_SEQ);
      if (files.markTrashed(fileId, fileOpId) == 0) continue;
      notifiedFileIds.add(fileId);
      // 단건 삭제와 동일하게 FILE_DELETE 감사 로그를 남긴다(#81).
      auditLogService.log(
          callerId,
          username,
          "FILE_DELETE",
          "drive",
          String.valueOf(fileId),
          "드라이브 파일 삭제(벌크): " + row.name(),
          null,
          null,
          "SUCCESS",
          null,
          // bulkOpId = 한 번의 벌크 삭제 묶음, trashOpId = 이 파일의 복원 단위(휴지통 행과 이어 보기 위함, WP-1467).
          Map.of(
              "spaceId",
              spaceId,
              "fileName",
              row.name(),
              "bulkOpId",
              batchId,
              "trashOpId",
              fileOpId));
    }
    // 파일 알림은 실제로 지워진 파일만 — 고른 파일이 모두 동시에 지워졌고 고른 폴더도 없으면 내지 않는다.
    // 고른 폴더는 이 요청이 표시한 것만 알린다(WP-2539) — 동시 요청이 먼저 휴지통으로 보낸 폴더는 이 요청이 지운 것이 아니다.
    Set<Long> markedFolders = new HashSet<>();
    trashedSubtrees.forEach(s -> markedFolders.addAll(s.markedFolderIds()));
    List<Long> notifiedFolderIds =
        folderIds == null ? List.of() : folderIds.stream().filter(markedFolders::contains).toList();
    List<Long> notified = union(notifiedFileIds, notifiedFolderIds);
    if (!notified.isEmpty()) {
      notifier.itemsChanged(OP_DELETED, spaceId, notified, callerId);
    }
  }

  /**
   * 벌크 이동 — 선택된 파일/폴더를 targetFolderId 로 이동. 단건 move 로직(권한·같은공간·self/subtree·이름충돌 검증 포함)을 그대로 재사용하며,
   * 한 항목이라도 실패하면 단일 트랜잭션으로 전체 롤백한다.
   */
  @Transactional
  public void bulkMove(
      long callerId, long spaceId, List<Long> fileIds, List<Long> folderIds, Long targetFolderId) {
    bulkMove(callerId, spaceId, fileIds, folderIds, targetFolderId, null, null);
  }

  /** 벌크 이동 + 기대 출발 폴더 검사 — 항목이 있어야 하는 공간은 따지지 않는다(아래 본체에 null). */
  @Transactional
  public void bulkMove(
      long callerId,
      long spaceId,
      List<Long> fileIds,
      List<Long> folderIds,
      Long targetFolderId,
      BulkMoveRequest.ExpectedSource expectedSource) {
    bulkMove(callerId, spaceId, fileIds, folderIds, targetFolderId, expectedSource, null);
  }

  /**
   * 벌크 이동 + 기대 출발 폴더 검사(WP-2522). expectedSource 가 있으면 모든 항목의 현재 부모가 그 폴더(null=루트)일 때만 옮기고, 하나라도
   * 다르면 아무것도 옮기지 않고 DriveMoveSourceChangedException(409)을 던진다. 되돌리기가 그사이 다른 곳으로 옮겨진 항목을 덮지 않게 한다.
   *
   * @param expectedSpaceId 모든 항목이 있어야 하는 공간(WP-3316) — 다른 공간 항목이 있으면 없는 항목과 같은 404 로 전체를 되돌린다. null
   *     이면 전처럼 항목마다 자기 공간에서 옮긴다
   */
  @Transactional
  public void bulkMove(
      long callerId,
      long spaceId,
      List<Long> fileIds,
      List<Long> folderIds,
      Long targetFolderId,
      BulkMoveRequest.ExpectedSource expectedSource,
      Long expectedSpaceId) {
    perms.requireRole(spaceId, callerId, "EDITOR");
    // 같은 id 반복은 한 번만, 개수는 상한까지(WP-795) — 같은 id 2만 개로 요청 하나가 16초 걸렸다.
    DriveBulkSelection selection = DriveBulkSelection.of(fileIds, folderIds);
    // 파일은 id 오름차순으로 옮긴다 — 단건 move 가 파일 행을 하나씩 잠그므로(UPDATE), 겹치는 벌크 이동끼리 같은 순서로 잠가 교착하지 않게 한다.
    fileIds = selection.fileIds().stream().sorted().toList();
    folderIds = selection.folderIds();
    if (expectedSource != null) {
      requireFolderSource(spaceId, folderIds, expectedSource.folderId());
      // 파일도 옮기기 전에 잠그지 않고 한 번 본다 — 폴더 이동의 오류(이름 충돌 등)가 「그사이 옮겨짐」 409 를 가리지 않게. 잠근 확인은 아래에서 다시 한다.
      requireFileSource(spaceId, fileIds, expectedSource.folderId(), false);
      // 영구 삭제와 차례를 정한다(WP-3382) — 파일만 되돌릴 때는 구조 잠금이 없다. 구조 잠금 뒤, 폴더·파일 행보다 먼저다.
      if (!fileIds.isEmpty()) {
        perms.lockSpaceForInsert(spaceId);
      }
    }
    if (expectedSource == null) {
      lockTreesInOrder(callerId, folderIds);
    }
    // 항목별 단건 move 는 각자의 공간에서 검증되므로, 통지는 실제 이동된 항목의 공간별로 묶는다.
    // 단건 move 가 해결한 공간 id 를 반환하므로 항목마다 공간을 사전 조회하지 않는다(없는 항목은 move 가 404 를 던진다).
    Map<Long, List<Long>> idsBySpace = new LinkedHashMap<>();
    if (folderIds != null) {
      for (Long folderId : folderIds) {
        long fSpace =
            folderService.move(callerId, folderId, targetFolderId, false, expectedSpaceId);
        idsBySpace.computeIfAbsent(fSpace, k -> new ArrayList<>()).add(folderId);
      }
    }
    if (expectedSource != null && !fileIds.isEmpty()) {
      // 파일 행 잠금은 폴더 행 잠금 뒤에 잡는다 — 삭제(DriveFolderService#trashSubtreeFiles)가
      // 폴더 행을 먼저 표시한 뒤 파일 행을 잠그므로 같은 「폴더 → 파일」 순서여야 교착하지 않는다.
      // 파일만 되돌릴 때는 위 폴더 이동이 없어 대상 폴더가 아직 안 잠겼으므로, 단건 move 가 잡을 대상 폴더 공유 잠금을 여기서 먼저 잡는다.
      // 여기서 409 가 나도 단일 트랜잭션이라 위에서 옮긴 폴더까지 함께 롤백된다.
      if (targetFolderId != null) {
        folders
            .lockLiveSpaceId(targetFolderId)
            .orElseThrow(() -> new DriveFolderNotFoundException(targetFolderId));
      }
      requireFileSource(spaceId, fileIds, expectedSource.folderId(), true);
    }
    for (Long fileId : fileIds) {
      long fSpace = fileService.move(callerId, fileId, targetFolderId, false, expectedSpaceId);
      idsBySpace.computeIfAbsent(fSpace, k -> new ArrayList<>()).add(fileId);
    }
    // 단건 move 는 자기 공간만 다시 본다 — 뒤 항목을 기다리는 사이 앞 항목 공간의 권한을 잃었으면 모두 되돌린다(WP-3405).
    idsBySpace.keySet().forEach(sid -> perms.requireRole(sid, callerId, "EDITOR"));
    // 단건 move 는 notify=false 로 발행을 껐으므로 여기서 공간당 1건으로 묶어 발행한다(같은 공간이면 1건).
    idsBySpace.forEach((sid, ids) -> notifier.itemsChanged(OP_UPDATED, sid, ids, callerId));
  }

  /**
   * 고른 폴더가 여러 공간에 걸치면 트리 잠금을 공간 id 오름차순으로 먼저 잡는다(WP-3316) — 고른 순서대로 단건 move 가 잡으면 공간을 넘는 이동(오름차순)과
   * 교착할 수 있다. 결과는 바꾸지 않는다: 없는 폴더·권한 없는 공간은 잠그지 않고 넘겨 단건 move 가 전과 같은 오류를 낸다. 한 개면 순서 문제가 없어 조회하지
   * 않는다.
   */
  private void lockTreesInOrder(long callerId, List<Long> folderIds) {
    if (folderIds.size() < 2) {
      return;
    }
    Set<Long> spaceIds = new TreeSet<>();
    for (Long folderId : folderIds) {
      folders.findSpaceId(folderId).ifPresent(spaceIds::add);
    }
    for (Long id : spaceIds) {
      if (canEdit(id, callerId)) {
        folders.lockSpaceTree(id);
      }
    }
  }

  /** 편집할 수 있는 공간인지 — 오류를 내지 않고 묻는다. */
  private boolean canEdit(long spaceId, long callerId) {
    try {
      perms.requireRole(spaceId, callerId, "EDITOR");
      return true;
    } catch (DriveSpaceNotFoundException | DriveForbiddenException e) {
      return false;
    }
  }

  /**
   * 기대 출발 폴더 검사 — 폴더 몫(WP-2522). 모든 폴더의 지금 부모가 expectedParentId(null=루트)여야 하고, 하나라도 다르면 아무것도 옮기기 전에
   * DriveMoveSourceChangedException(409). 다른 공간 폴더는 부모 비교 전에 '없음'으로 거절한다 — 409/403 차이로 타 공간 구조를 엿보지
   * 못하게 한다. 목록은 DriveBulkSelection 이 정리한 것이라 null 이 아니다.
   */
  private void requireFolderSource(long spaceId, List<Long> folderIds, Long expectedParentId) {
    if (folderIds.isEmpty()) {
      return;
    }
    // 검사 뒤 이동 사이에 다른 폴더 이동이 끼어들지 못하게 공간 폴더 구조를 잠근 뒤 판정한다(파일만이면 잡지 않는다).
    folders.lockSpaceTree(spaceId);
    for (Long folderId : folderIds) {
      if (!Objects.equals(folders.findSpaceId(folderId).orElse(null), spaceId)) {
        throw new DriveFolderNotFoundException(folderId);
      }
      DriveFolderResponse f =
          folders.findById(folderId).orElseThrow(() -> new DriveFolderNotFoundException(folderId));
      if (!Objects.equals(f.parentId(), expectedParentId)) {
        throw new DriveMoveSourceChangedException();
      }
    }
  }

  /**
   * 기대 출발 폴더 검사 — 파일 몫(WP-2522). 옮기기 전에 lock=false 로 한 번 보고(오류 우선순위용), 폴더를 옮긴 뒤 파일을 옮기기 직전에
   * lock=true 로 다시 본다. 파일 단건 이동은 공간 트리 잠금을 잡지 않으므로 lock 이면 파일 행을 잠가(SELECT … FOR UPDATE) 읽는다 — 검사 뒤
   * 이동 사이에 다른 이동이 커밋돼 덮이지 않게 한다.
   *
   * <p>잠금 순서: 테넌트 advisory 는 기다리지 않으므로 lockActiveRow 의 「advisory → 행」 순서(업로드 쪽)와 순환하지 않는다. 폴더 행보다
   * 뒤에 잡아 삭제의 「폴더 → 파일」 순서와 맞추고, fileIds 는 bulkMove 가 id 오름차순으로 정렬해 넘기므로 다른 벌크 이동과도 같은 순서다.
   */
  private void requireFileSource(
      long spaceId, List<Long> fileIds, Long expectedParentId, boolean lock) {
    for (Long fileId : fileIds) {
      DriveFileRepository.DriveFileRow row =
          (lock ? files.lockActiveRow(fileId) : files.findRow(fileId))
              .orElseThrow(() -> new DriveFileNotFoundException(fileId));
      if (row.spaceId() != spaceId) {
        throw new DriveFileNotFoundException(fileId);
      }
      if (!Objects.equals(row.folderId(), expectedParentId)) {
        throw new DriveMoveSourceChangedException();
      }
    }
  }

  /** null 허용 두 id 목록의 합집합(이벤트 ids 용). */
  private static List<Long> union(List<Long> a, List<Long> b) {
    List<Long> all = new ArrayList<>();
    if (a != null) all.addAll(a);
    if (b != null) all.addAll(b);
    return all;
  }

  /** 감사 로그용 사용자명. 없으면 id 문자열. */
  private String usernameOf(long userId) {
    return userRepository
        .findById(userId)
        .map(com.workplace.user.dto.UserResponse::username)
        .orElse(String.valueOf(userId));
  }
}
