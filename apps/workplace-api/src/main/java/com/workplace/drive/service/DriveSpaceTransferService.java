package com.workplace.drive.service;

import static com.workplace.global.realtime.ResourceChangedEvent.OP_CREATED;
import static com.workplace.global.realtime.ResourceChangedEvent.OP_UPDATED;

import com.workplace.drive.dto.BulkMoveRequest;
import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.DriveFolderResponse;
import com.workplace.drive.dto.DriveMoveResult;
import com.workplace.drive.dto.LinkCount;
import com.workplace.drive.exception.DriveDuplicateNameException;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveMoveSourceChangedException;
import com.workplace.drive.exception.DriveSpaceNotFoundException;
import com.workplace.drive.outbound.DriveChangeNotifier;
import com.workplace.drive.repository.DriveFileRefRepository;
import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.drive.repository.DriveFolderRepository;
import com.workplace.drive.repository.DriveShareLinkRepository;
import com.workplace.drive.repository.DriveSpaceRepository;
import com.workplace.drive.repository.DriveTransferLinkRepository;
import com.workplace.drive.repository.DriveUploadSessionRepository;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 공간을 넘는 이동·복사(WP-3316). 같은 공간 이동과 달리 옮긴 항목의 공유 링크를 끊고, 이슈·메시지 연결에 원래 공간을 적고, 휴지통 항목은 원본 공간에 남긴다.
 * 복사는 원본을 건드리지 않는다. 한 요청은 단일 트랜잭션이라 하나라도 실패하면 모두 되돌아간다.
 *
 * <p>잠금 순서: 두 공간의 트리 잠금(id 오름차순) → 공간 행(오름차순) → 폴더 행 → 파일 행(id 오름차순). 업로드·삭제의 「폴더 → 파일」 순서와 같아 교착하지
 * 않는다.
 */
@Service
@RequiredArgsConstructor
public class DriveSpaceTransferService {
  private final DriveFileRepository files;
  private final DriveFolderRepository folders;
  private final DriveSpaceRepository spaces;
  private final DriveShareLinkRepository shareLinks;
  private final DriveFileRefRepository refs;
  private final DriveTransferLinkRepository transferLinks;
  private final DriveUploadSessionRepository uploadSessions;
  private final DrivePermissions perms;
  private final DriveChangeNotifier notifier;
  private final DriveFileService fileService;
  private final DriveFolderService folderService;
  private final DriveQuotaService quota;
  private final DriveSpaceTransferAudit audit;

  /**
   * 파일이 대상과 다른 공간에 있으면 그 공간 id(원본 편집 권한까지 확인). 파일이 없거나 이미 대상 공간에 있으면 권한을 보지 않고 빈 값 — 기존 이동 경로가 지금과
   * 같은 응답을 낸다. 비멤버는 없는 파일과 같은 404.
   */
  @Transactional(readOnly = true)
  public Optional<Long> otherSourceSpaceOfFile(long callerId, long fileId, long targetSpaceId) {
    Optional<Long> source =
        files
            .findRow(fileId)
            .map(DriveFileRepository.DriveFileRow::spaceId)
            .filter(id -> id != targetSpaceId);
    source.ifPresent(id -> perms.requireFileRole(id, callerId, fileId, "EDITOR"));
    return source;
  }

  /** {@link #otherSourceSpaceOfFile} 의 폴더판 — 비멤버는 없는 폴더와 같은 404. */
  @Transactional(readOnly = true)
  public Optional<Long> otherSourceSpaceOfFolder(long callerId, long folderId, long targetSpaceId) {
    Optional<Long> source = folders.findSpaceId(folderId).filter(id -> id != targetSpaceId);
    source.ifPresent(
        id ->
            perms.hidingNonMember(
                () -> perms.requireRole(id, callerId, "EDITOR"),
                () -> new DriveFolderNotFoundException(folderId)));
    return source;
  }

  /**
   * 원본 공간의 파일·폴더를 다른 공간의 폴더(null = 루트)로 옮긴다. 단건도 목록 하나로 부른다. 폴더와 그 안 항목을 함께 고르면 같은 공간 일괄 이동처럼 고른
   * 항목이 모두 대상 바로 아래에 펼쳐진다.
   *
   * @param expected 있으면 모든 항목의 지금 부모가 그 폴더일 때만 옮긴다(되돌리기, WP-2522) — 아니면 409
   * @return 옮기면서 끊긴, 그때까지 쓸 수 있던 공유 링크 수
   */
  @Transactional
  public DriveMoveResult moveItems(
      long callerId,
      long sourceSpaceId,
      List<Long> fileIds,
      List<Long> folderIds,
      long targetSpaceId,
      Long targetFolderId,
      BulkMoveRequest.ExpectedSource expected) {
    requireBothEditable(callerId, sourceSpaceId, targetSpaceId);
    DriveBulkSelection selection = DriveBulkSelection.of(fileIds, folderIds);
    List<Long> pickedFiles = selection.fileIds().stream().sorted().toList();
    List<Long> pickedFolders = selection.folderIds();
    if (pickedFiles.isEmpty() && pickedFolders.isEmpty()) {
      return new DriveMoveResult(0, 0);
    }
    lockForTransfer(callerId, sourceSpaceId, targetSpaceId);

    // 없는 항목(404)이 「그사이 옮겨짐」(409)보다 먼저 — 다른 공간 항목의 위치가 응답 차이로 드러나지 않게 한다.
    requireFoldersInSpace(sourceSpaceId, pickedFolders);
    requireFiles(sourceSpaceId, pickedFiles, null);
    if (expected != null) {
      requireExpectedParent(pickedFolders, expected);
      requireFiles(sourceSpaceId, pickedFiles, expected);
    }
    fileService.validateTargetSameSpace(targetSpaceId, targetFolderId, true);

    // 옮길 폴더를 모두 잠근 뒤에야 파일을 잠근다 — 먼저 옮긴 파일을 쥔 채 폴더를 기다리면 업로드·삭제와 교착한다.
    Map<Long, List<Long>> subtrees = new LinkedHashMap<>();
    for (Long folderId : pickedFolders) {
      List<Long> subtree = folders.lockLiveSubtree(folderId);
      if (subtree.isEmpty()) {
        throw new DriveFolderNotFoundException(folderId);
      }
      subtrees.put(folderId, subtree);
    }
    Set<Long> movedFolders = new LinkedHashSet<>();
    subtrees.values().forEach(movedFolders::addAll);
    files.lockLiveRowsByIdsOrFolders(pickedFiles, movedFolders);
    // 파일 단건 이동·삭제는 트리 잠금을 잡지 않아 그사이 옮겨지거나 지워졌을 수 있다 — 잠근 상태로 다시 본다.
    List<DriveFileRepository.DriveFileRow> lockedFiles =
        requireFiles(sourceSpaceId, pickedFiles, expected);

    // 고른 파일을 먼저 빼내야 폴더와 함께 고른 안쪽 파일도 대상 바로 아래로 간다.
    for (DriveFileRepository.DriveFileRow row : lockedFiles) {
      moveFile(row, targetSpaceId, targetFolderId);
    }
    Set<Long> movedFiles = new LinkedHashSet<>(pickedFiles);
    movedFiles.addAll(moveFolders(subtrees, sourceSpaceId, targetSpaceId, targetFolderId));

    LinkCount revoked = shareLinks.revokeAndRebind(movedFiles, movedFolders, targetSpaceId);
    refs.stampLinkedSpace(movedFiles, sourceSpaceId);
    transferLinks.moveToSpace(movedFiles, movedFolders, targetSpaceId);
    uploadSessions.moveToSpace(movedFolders, targetSpaceId);

    // 두 공간 구성원의 목록이 모두 바뀐다.
    List<Long> changed = new ArrayList<>(pickedFiles);
    changed.addAll(pickedFolders);
    notifier.itemsChanged(OP_UPDATED, sourceSpaceId, changed, callerId);
    notifier.itemsChanged(OP_UPDATED, targetSpaceId, changed, callerId);
    audit.moved(
        new DriveSpaceTransferAudit.Request(
            callerId, sourceSpaceId, targetSpaceId, targetFolderId, pickedFiles, pickedFolders),
        revoked);
    return new DriveMoveResult(revoked.external(), revoked.internal());
  }

  /**
   * 파일 하나를 다른 공간의 폴더(null = 루트)로 복사한다. 원본·대상 모두 편집 권한이 필요하다. 공유 링크·이슈/메시지 연결·이전 버전은 따라가지 않고, 알림은 대상
   * 공간에만 보낸다. 잠금 순서는 이동과 같고 용량 잠금은 파일 행보다 먼저 잡는다(업로드와 같은 순서).
   */
  @Transactional(rollbackFor = IOException.class)
  public DriveFileResponse copyFile(
      long callerId, long fileId, long targetSpaceId, Long targetFolderId) throws IOException {
    long sourceSpaceId =
        otherSourceSpaceOfFile(callerId, fileId, targetSpaceId)
            .orElseThrow(() -> new DriveFileNotFoundException(fileId));
    lockForTransfer(callerId, sourceSpaceId, targetSpaceId);
    fileService.validateTargetSameSpace(targetSpaceId, targetFolderId, true);
    quota.lockTenant();
    // 잠금을 기다리는 사이 지워지거나 옮겨졌으면 없는 파일과 같다. 이름·본문은 잠근 행의 것을 복사한다.
    DriveFileRepository.DriveFileRow row =
        files
            .lockShareRow(fileId)
            .filter(r -> r.spaceId() == sourceSpaceId)
            .orElseThrow(() -> new DriveFileNotFoundException(fileId));
    DriveFileResponse copied = fileService.copyLocked(callerId, row, targetSpaceId, targetFolderId);
    audit.copied(
        new DriveSpaceTransferAudit.Request(
            callerId, sourceSpaceId, targetSpaceId, targetFolderId, List.of(fileId), List.of()),
        Map.of("createdFileIds", List.of(copied.id())));
    return copied;
  }

  /** {@link #copyFile} 의 폴더판 — 살아 있는 하위 폴더·파일만 복사한다(휴지통 항목 제외). */
  @Transactional(rollbackFor = IOException.class)
  public DriveFolderResponse copyFolder(
      long callerId, long folderId, long targetSpaceId, Long targetParentId) throws IOException {
    long sourceSpaceId =
        otherSourceSpaceOfFolder(callerId, folderId, targetSpaceId)
            .orElseThrow(() -> new DriveFolderNotFoundException(folderId));
    lockForTransfer(callerId, sourceSpaceId, targetSpaceId);
    requireFoldersInSpace(sourceSpaceId, List.of(folderId));
    fileService.validateTargetSameSpace(targetSpaceId, targetParentId, true);
    // 원본은 읽기만 하므로 공유 잠금 — 복사하는 동안 원본 폴더에 새 폴더를 만들거나 파일을 넣는 일을 막지 않는다.
    List<Long> subtree = folders.lockShareLiveSubtree(folderId);
    if (subtree.isEmpty()) {
      throw new DriveFolderNotFoundException(folderId);
    }
    String name = liveFolder(folderId).name();
    if (folders.existsInSpace(targetSpaceId, targetParentId, name)) {
      throw new DriveDuplicateNameException(name);
    }
    // 용량 잠금 뒤에 파일을 잠그고 크기를 센다 — 센 파일은 복사하는 동안 지워지거나 커지지 않는다. 넘치면 blob 을 하나도 만들지 않는다.
    quota.lockTenant();
    files.lockShareRowsInFolders(subtree);
    quota.assertWithinQuota(folders.sumLiveFileBytesInSubtree(folderId));
    long newRootId =
        folderService.copyTree(
            callerId,
            sourceSpaceId,
            targetSpaceId,
            folderId,
            targetParentId,
            name,
            new HashSet<>());
    // 폴더는 공유 잠금이라 센 뒤에 다른 곳에서 옮겨 온 파일까지 복제했을 수 있다 — 다 만든 뒤 한도를 다시 보고, 넘었으면 모두 되돌린다.
    quota.assertWithinQuota(0);
    notifier.itemsChanged(OP_CREATED, targetSpaceId, List.of(newRootId), callerId);
    audit.copied(
        new DriveSpaceTransferAudit.Request(
            callerId, sourceSpaceId, targetSpaceId, targetParentId, List.of(), List.of(folderId)),
        Map.of("createdFolderIds", List.of(newRootId)));
    return liveFolder(newRootId);
  }

  /**
   * 고른 항목(폴더는 살아 있는 하위까지)을 옮기면 끊길, 지금 쓸 수 있는 공유 링크 수. 원본 편집 권한이 있어야 하고, 그 공간에 없는 항목이 있으면 404. 휴지통
   * 항목은 옮기지 않으므로 세지 않는다.
   */
  @Transactional(readOnly = true)
  public LinkCount linkCount(
      long callerId, long spaceId, List<Long> fileIds, List<Long> folderIds) {
    perms.requireRole(spaceId, callerId, "EDITOR");
    DriveBulkSelection selection = DriveBulkSelection.of(fileIds, folderIds);
    requireFoldersInSpace(spaceId, selection.folderIds());
    requireFiles(spaceId, selection.fileIds(), null);
    Set<Long> allFolders = new HashSet<>();
    for (Long folderId : selection.folderIds()) {
      allFolders.addAll(folders.findLiveSubtreeIds(folderId));
    }
    Set<Long> allFiles = new HashSet<>(selection.fileIds());
    allFiles.addAll(files.findLiveIdsInFolders(allFolders));
    return shareLinks.countActive(allFiles, allFolders);
  }

  /** 원본 → 대상 순으로 편집 권한을 본다(보관 공간은 403, 비멤버는 없는 공간과 같은 404). */
  private void requireBothEditable(long callerId, long sourceSpaceId, long targetSpaceId) {
    perms.requireRole(sourceSpaceId, callerId, "EDITOR");
    perms.requireRole(targetSpaceId, callerId, "EDITOR");
  }

  /** 권한 확인 → 두 공간 잠금 → 권한 재확인. 잠금을 기다리는 사이 권한이 빠지거나 공간이 보관됐을 수 있어 잠근 뒤 다시 본다. */
  private void lockForTransfer(long callerId, long sourceSpaceId, long targetSpaceId) {
    requireBothEditable(callerId, sourceSpaceId, targetSpaceId);
    lockSpaces(sourceSpaceId, targetSpaceId);
    requireBothEditable(callerId, sourceSpaceId, targetSpaceId);
  }

  /** 두 공간의 폴더 구조와 공간 행을 id 오름차순으로 잠근다 — 서로 반대 방향 이동끼리 교착하지 않고, 옮기는 동안 공간이 영구 삭제되지 않는다. */
  private void lockSpaces(long sourceSpaceId, long targetSpaceId) {
    List<Long> ordered =
        List.of(Math.min(sourceSpaceId, targetSpaceId), Math.max(sourceSpaceId, targetSpaceId));
    ordered.forEach(folders::lockSpaceTree);
    for (long spaceId : ordered) {
      if (!spaces.lockForShare(spaceId)) {
        throw new DriveSpaceNotFoundException(spaceId);
      }
    }
  }

  /** 폴더가 모두 그 공간에 살아 있는지 — 다른 공간 폴더도 없는 폴더와 같은 404. */
  private void requireFoldersInSpace(long spaceId, List<Long> folderIds) {
    for (Long folderId : folderIds) {
      folderService.requireStillInSpace(folderId, spaceId);
    }
  }

  /** 파일이 모두 그 공간에 살아 있는지(404), expected 가 있으면 지금 폴더가 그 폴더인지(409) 확인하고 읽은 행을 순서대로 돌려준다. */
  private List<DriveFileRepository.DriveFileRow> requireFiles(
      long spaceId, List<Long> fileIds, BulkMoveRequest.ExpectedSource expected) {
    List<DriveFileRepository.DriveFileRow> rows = new ArrayList<>();
    for (Long fileId : fileIds) {
      DriveFileRepository.DriveFileRow row =
          files
              .findRow(fileId)
              .filter(r -> r.spaceId() == spaceId)
              .orElseThrow(() -> new DriveFileNotFoundException(fileId));
      if (expected != null && !Objects.equals(row.folderId(), expected.folderId())) {
        throw new DriveMoveSourceChangedException();
      }
      rows.add(row);
    }
    return rows;
  }

  /** 고른 폴더의 지금 부모가 모두 기대한 폴더인지 확인한다(409). */
  private void requireExpectedParent(
      List<Long> folderIds, BulkMoveRequest.ExpectedSource expected) {
    for (Long folderId : folderIds) {
      if (!Objects.equals(liveFolder(folderId).parentId(), expected.folderId())) {
        throw new DriveMoveSourceChangedException();
      }
    }
  }

  /** 잠근 파일 하나를 원본(행의 공간)에서 옮긴다. 대상에 같은 이름이 있으면 409. */
  private void moveFile(
      DriveFileRepository.DriveFileRow row, long targetSpaceId, Long targetFolderId) {
    fileService.requireNameFree(targetSpaceId, targetFolderId, row.name());
    if (files.moveToSpace(row.id(), row.spaceId(), targetSpaceId, targetFolderId) == 0) {
      throw new DriveFileNotFoundException(row.id());
    }
  }

  /**
   * 잠근 폴더들을 깊은 것부터 옮기고, 함께 옮긴 안쪽 파일 id 를 돌려준다. 고른 폴더끼리 겹치면 안쪽 폴더가 먼저 빠져나가 대상 바로 아래로 간다 — 하위 폴더의
   * 서브트리는 상위보다 늘 작으므로 크기순이 곧 깊은 순이다.
   *
   * @param subtrees 고른 폴더 id → 잠근 서브트리(자기 포함)
   */
  private Set<Long> moveFolders(
      Map<Long, List<Long>> subtrees, long sourceSpaceId, long targetSpaceId, Long targetFolderId) {
    Set<Long> movedFiles = new LinkedHashSet<>();
    Set<Long> done = new HashSet<>();
    List<Map.Entry<Long, List<Long>>> deepestFirst =
        subtrees.entrySet().stream()
            .sorted(Comparator.comparingInt(e -> e.getValue().size()))
            .toList();
    for (var entry : deepestFirst) {
      long folderId = entry.getKey();
      List<Long> subtree = entry.getValue().stream().filter(id -> !done.contains(id)).toList();
      DriveFolderResponse self = liveFolder(folderId);
      if (folders.existsInSpace(targetSpaceId, targetFolderId, self.name())) {
        throw new DriveDuplicateNameException(self.name());
      }
      // 이름 유일 인덱스가 (공간, 부모, 이름) 이라, 중간 상태가 어느 루트의 동명 폴더와도 부딪치지 않는 순서를 고른다.
      boolean parentFirst = self.parentId() == null && targetFolderId != null;
      if (parentFirst) {
        folders.updateParent(folderId, targetFolderId);
      }
      folders.moveToSpace(subtree, targetSpaceId);
      if (!parentFirst) {
        folders.updateParent(folderId, targetFolderId);
      }
      movedFiles.addAll(files.moveFolderFilesToSpace(subtree, sourceSpaceId, targetSpaceId));
      // 원본 공간에 남은 자식은 휴지통 항목뿐이다 — 부모를 끊어 원본 루트로 복원되게 한다.
      folders.detachTrashedChildren(subtree, sourceSpaceId);
      files.detachTrashedFiles(subtree, sourceSpaceId);
      done.addAll(subtree);
    }
    return movedFiles;
  }

  /** 살아 있는 폴더를 읽는다 — 없거나 휴지통이면 404. */
  private DriveFolderResponse liveFolder(long folderId) {
    return folders.findById(folderId).orElseThrow(() -> new DriveFolderNotFoundException(folderId));
  }
}
