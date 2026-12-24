package com.workplace.drive.service;

import static com.workplace.global.realtime.ResourceChangedEvent.OP_DELETED;
import static com.workplace.global.realtime.ResourceChangedEvent.OP_UPDATED;

import com.workplace.drive.dto.DriveFolderResponse;
import com.workplace.drive.dto.DriveTrashItemResponse;
import com.workplace.drive.dto.DriveTrashListResponse;
import com.workplace.drive.exception.DriveDuplicateNameException;
import com.workplace.drive.exception.DriveNotInTrashException;
import com.workplace.drive.outbound.DriveChangeNotifier;
import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.drive.repository.DriveFileVersionRepository;
import com.workplace.drive.repository.DriveFolderRepository;
import com.workplace.drive.repository.ExpiredTrashRoot;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 휴지통 조회·복원·영구삭제·비우기. trash_op_id 단위로 복원하고, 영구삭제 시 file core 에 blob 정리를 위임한다.
 *
 * <p>복원에는 용량 검사가 없다(WP-1391) — 휴지통 파일도 이미 사용량에 들어가 있어 복원해도 사용량이 늘지 않는다. 예전에는 휴지통이 사용량에서 빠져 「휴지통에 넣기
 * → 빈 자리에 업로드 → 복원」으로 한도를 넘길 수 있어 복원 때 다시 셌지만(WP-696), 휴지통을 세면서 그 우회 경로가 없어졌다.
 */
@Slf4j
@Service
public class DriveTrashService {
  private final DriveFolderRepository folders;
  private final DriveFileRepository files;
  private final DriveFileVersionRepository versions; // 전 버전 blob file_id 조회 (#79)
  private final DrivePermissions perms;

  /** 드라이브 변경 resource.changed 발행(WP-63). purgeExpired(스케줄 잡)는 발행하지 않는다 — 결정 6. */
  private final DriveChangeNotifier notifier;

  /** 만료 정리의 항목별 짧은 트랜잭션 경계(WP-2551) — TenantAwareTransactionManager 가 GUC 를 주입한다. */
  private final TransactionTemplate tx;

  /** 복원 이름 경합 재시도를 감싸는 savepoint(NESTED) 트랜잭션 — 한 번 만들어 둔다(WP-2552). */
  private final TransactionTemplate nestedTx;

  /** 복원 이름 경합 재시도 상한(첫 시도 포함, WP-2552). */
  private static final int MAX_RESTORE_ATTEMPTS = 3;

  /** 휴지통 보존기간(일). 경과 시 자동 영구삭제. */
  @Value("${drive.trash.retention-days:30}")
  private int retentionDays;

  /** 의존성 주입 — 만료 정리용 기본 트랜잭션(WP-2551)과 복원 재시도용 NESTED 트랜잭션 템플릿(WP-2552)을 여기서 한 번 만든다. */
  public DriveTrashService(
      DriveFolderRepository folders,
      DriveFileRepository files,
      DriveFileVersionRepository versions,
      DrivePermissions perms,
      DriveChangeNotifier notifier,
      PlatformTransactionManager txManager) {
    this.folders = folders;
    this.files = files;
    this.versions = versions;
    this.perms = perms;
    this.notifier = notifier;
    this.tx = new TransactionTemplate(txManager);
    this.nestedTx = new TransactionTemplate(txManager);
    this.nestedTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
  }

  /** 공간 휴지통 목록 — trash_root 폴더+파일, 원래 경로·자동삭제예정일 포함. VIEWER 이상. */
  @Transactional(readOnly = true)
  public DriveTrashListResponse listTrash(long callerId, long spaceId) {
    perms.requireRole(spaceId, callerId, "VIEWER");
    Map<Long, DriveFolderResponse> byId = new HashMap<>();
    for (DriveFolderResponse f : folders.listAllFolders(spaceId)) byId.put(f.id(), f);

    List<DriveTrashItemResponse> items = new ArrayList<>();
    for (var r : folders.listTrashedFolders(spaceId)) {
      items.add(
          new DriveTrashItemResponse(
              "FOLDER",
              r.id(),
              r.name(),
              DriveFolderPaths.pathOf(r.parentId(), byId),
              r.trashedAt(),
              r.trashedAt().plusDays(retentionDays),
              null));
    }
    for (var r : files.listTrashedFiles(spaceId)) {
      items.add(
          new DriveTrashItemResponse(
              "FILE",
              r.id(),
              r.name(),
              DriveFolderPaths.pathOf(r.folderId(), byId),
              r.trashedAt(),
              r.trashedAt().plusDays(retentionDays),
              r.sizeBytes()));
    }
    return new DriveTrashListResponse(items);
  }

  /**
   * 폴더 복원 — 부모 보정·이름충돌 자동리네임을 '아직 trashed 인 상태'에서 먼저 처리한 뒤 op 단위 일괄 복원. EDITOR.
   *
   * <p>부분 유니크 인덱스 uq_drive_folder_name 은 trashed_at IS NULL 행만 검사한다. 따라서 이름/부모는 trashed 상태에서 확정해야
   * 하며, 그 뒤에야 restoreByOp 의 trashed_at=NULL 갱신이 유니크 위반 없이 통과한다(순서를 바꾸면 동명 충돌 시 롤백됨). 충돌은 trash_root
   * 에서만 발생 가능(아직 trashed 인 부모 밑에는 살아있는 동명 폴더를 만들 수 없으므로 하위는 충돌하지 않음).
   */
  @Transactional
  public void restoreFolder(long callerId, long folderId) {
    var meta = folderTrashRoot(folderId);
    requireTrashEditor(meta.spaceId(), callerId, "folder", folderId);
    // WP-2547: 부모 생존 확인과 되살리기 사이에 부모 삭제·이동이 끼지 않게 공간 구조 잠금을 먼저 잡고,
    // 기다리는 사이 바뀐 휴지통 상태(이미 복원·부모 삭제)를 다시 읽어 그 값으로 진행한다.
    folders.lockSpaceTree(meta.spaceId());
    meta = folderTrashRootIn(meta.spaceId(), folderId);
    // 1) 부모 보정 — 원래 부모가 없거나(영구삭제) 아직 휴지통이면 루트로. 부모 행을 공유 잠금하며 확인한다(WP-2547) —
    // 공간 잠금을 잡지 않는 삭제와도 차례가 정해진다: 삭제가 먼저면 커밋을 기다렸다가 휴지통으로 보고 루트로, 복원이 먼저면
    // 삭제의 서브트리 표시가 이 잠금을 기다렸다가 되살린 폴더까지 함께 표시한다(폴더 안으로 넣는 쓰기와 같은 방식, WP-764).
    Long parent = meta.parentId();
    if (parent != null && folders.lockLiveSpaceId(parent).isEmpty()) {
      folders.setParentToRoot(folderId);
      parent = null;
    }
    // 2)~3) 이름 고르기·rename·op 단위 복원 — 이름을 고른 뒤 되살리기 전에 같은 이름의 살아 있는 폴더가 커밋되면(WP-2552)
    // 활성 이름 인덱스 위반이 나므로, savepoint 안에서 이름을 다시 골라 재시도한다(부모 보정·잠금은 savepoint 밖).
    final var folderMeta = meta;
    final Long parentForName = parent;
    restoreWithNameRetry(
        DriveNameIndexes.FOLDER_ACTIVE_NAME,
        folderMeta.name(),
        () -> {
          // 살아있는 형제와 이름 충돌 시 자동 리네임 — 아직 trashed 라 부분 인덱스에 안 걸림
          String name =
              resolveFolderName(folderMeta.spaceId(), parentForName, folderMeta.name(), folderId);
          if (!name.equals(folderMeta.name())) folders.rename(folderId, name);
          // 안전한 이름/부모 확정 후 op 단위 일괄 복원(trashed_at=NULL)
          // WP-2551: 공간 잠금을 잡지 않는 삭제(테넌트·계정 정리 등 바깥 경로)가 그 사이 행을 지웠으면 바꾼 행이 없다 —
          // 공간 잠금으로는 막지 못하는 이 겹침의 안전망으로, 성공·알림 대신 404 로 끝낸다.
          int restoredFolders = folders.restoreByOp(folderMeta.opId());
          files.restoreByOp(folderMeta.opId());
          if (restoredFolders == 0) {
            throw new DriveNotInTrashException("folder", folderId);
          }
        });
    // 부모 행·이름 인덱스도 기다릴 수 있어 쓰기 뒤에 권한을 다시 본다 — 거절되면 롤백(WP-3366).
    requireTrashEditor(meta.spaceId(), callerId, "folder", folderId);
    notifier.itemsChanged(OP_UPDATED, meta.spaceId(), List.of(folderId), callerId);
  }

  /**
   * 파일 복원 — 이름 충돌 자동 리네임을 '아직 trashed 인 상태'에서 먼저 처리한 뒤 op 단위 복원 + 폴더 보정. EDITOR.
   *
   * <p>부분 유니크 인덱스 uq_drive_file_active_name(V81)은 trashed_at IS NULL 행만 검사한다. 따라서 이름 확정은 반드시
   * trashed 상태에서 먼저 완료해야 하며, 그 뒤에야 restoreByOp 의 trashed_at=NULL 갱신이 충돌 없이 통과한다.
   */
  @Transactional
  public void restoreFile(long callerId, long driveFileId) {
    var meta = fileTrashRoot(driveFileId);
    requireTrashEditor(meta.spaceId(), callerId, "file", driveFileId);
    // WP-2547: 폴더 복원과 같다 — 공간 구조 잠금을 먼저 잡고, 기다리는 사이 바뀐 휴지통 상태를 다시 읽는다.
    folders.lockSpaceTree(meta.spaceId());
    meta = fileTrashRootIn(meta.spaceId(), driveFileId);
    // 1) 복원 대상 폴더 확정 — 원래 부모가 없거나 아직 휴지통이면 루트. 폴더 복원처럼 부모 행을 공유 잠금하며 확인한다(WP-2547).
    Long targetFolderId = meta.folderId();
    if (targetFolderId != null && folders.lockLiveSpaceId(targetFolderId).isEmpty()) {
      files.setFolderToRoot(driveFileId);
      targetFolderId = null;
    }
    // 2)~3) 이름 고르기·rename·op 단위 복원 — 이름을 고른 뒤 되살리기 전에 같은 이름의 살아 있는 파일이 커밋되면(WP-2552)
    // 활성 이름 인덱스 위반이 나므로, savepoint 안에서 이름을 다시 골라 재시도한다.
    final var fileMeta = meta;
    final Long folderForName = targetFolderId;
    restoreWithNameRetry(
        DriveNameIndexes.FILE_ACTIVE_NAME,
        fileMeta.name(),
        () -> {
          // 살아있는 동명 파일과 충돌 시 자동 리네임 — 아직 trashed 라 부분 인덱스에 안 걸림
          String name = resolveFileName(fileMeta.spaceId(), folderForName, fileMeta.name());
          if (!name.equals(fileMeta.name())) files.rename(driveFileId, name);
          // 안전한 이름 확정 후 op 단위 복원(trashed_at=NULL)
          // WP-2551: 공간 잠금을 잡지 않는 삭제(테넌트·계정 정리 등 바깥 경로)가 그 사이 지웠으면 바꾼 행이 없다 —
          // 그 겹침의 안전망으로 성공·알림 대신 404.
          folders.restoreByOp(fileMeta.opId());
          if (files.restoreByOp(fileMeta.opId()) == 0) {
            throw new DriveNotInTrashException("file", driveFileId);
          }
        });
    // 부모 행·이름 인덱스도 기다릴 수 있어 쓰기 뒤에 권한을 다시 본다 — 거절되면 롤백(WP-3366).
    requireTrashEditor(meta.spaceId(), callerId, "file", driveFileId);
    notifier.itemsChanged(OP_UPDATED, meta.spaceId(), List.of(driveFileId), callerId);
  }

  /**
   * 복원의 「이름 고르기 → 되살리기」를 savepoint(NESTED) 안에서 시도하고, 활성 이름 유일 인덱스({@code indexName}) 위반이면 그 시도만 되돌려
   * 처음부터 다시 한다(WP-2552). 이름을 고른 시점과 되살리는 UPDATE 사이에 같은 이름의 살아 있는 항목이 커밋되면 위반이 나는데, 재시도에서는 커밋된 항목이
   * 보여 다른 이름을 고른다. 최대 {@link #MAX_RESTORE_ATTEMPTS}회(첫 시도 포함) 시도하고, 끝내 못 하면 500 이 아닌 409({@link
   * DriveDuplicateNameException})로 알린다. 다른 유일 위반은 삼키지 않고 그대로 던진다.
   *
   * <p>공간 잠금·부모 보정은 호출자가 savepoint 밖에서 이미 마친 상태여야 한다(WP-2547) — 되돌려도 그 잠금·보정은 유지된다.
   *
   * @param indexName 잡을 활성 이름 인덱스(파일 uq_drive_file_active_name, 폴더 uq_drive_folder_name)
   * @param originalName 모두 실패했을 때 409 에 담을 원래 이름
   * @param attempt 이름 고르기·rename·restoreByOp 를 한 묶음으로 하는 한 번의 시도
   */
  private void restoreWithNameRetry(String indexName, String originalName, Runnable attempt) {
    for (int i = 1; i <= MAX_RESTORE_ATTEMPTS; i++) {
      try {
        nestedTx.executeWithoutResult(status -> attempt.run());
        return;
      } catch (DuplicateKeyException e) {
        if (!DriveNameIndexes.violates(e, indexName)) throw e;
        // 이 시도의 변경은 savepoint 롤백으로 사라졌다 — 다음 시도가 새로 이름을 고른다.
      }
    }
    throw new DriveDuplicateNameException(originalName);
  }

  /** 휴지통 최상위 폴더의 복원 정보 — 없으면(휴지통이 아님·이미 복원) 404. */
  private DriveFolderRepository.TrashRootMeta folderTrashRoot(long folderId) {
    return folders
        .findTrashRoot(folderId)
        .orElseThrow(() -> new DriveNotInTrashException("folder", folderId));
  }

  /**
   * 공간 잠금 뒤 다시 읽는 휴지통 폴더 정보(WP-3316) — 기다리는 사이 복원돼 다른 공간으로 옮겨진 뒤 다시 휴지통에 들어갔으면 권한을 본 공간이 아니므로, 볼 수
   * 없는 항목과 같은 404 다.
   */
  private DriveFolderRepository.TrashRootMeta folderTrashRootIn(long spaceId, long folderId) {
    var meta = folderTrashRoot(folderId);
    if (meta.spaceId() != spaceId) {
      throw new DriveNotInTrashException("folder", folderId);
    }
    return meta;
  }

  /** 휴지통 최상위 파일의 복원 정보 — 없으면(휴지통이 아님·이미 복원) 404. */
  private DriveFileRepository.TrashRootMeta fileTrashRoot(long driveFileId) {
    return files
        .findTrashRoot(driveFileId)
        .orElseThrow(() -> new DriveNotInTrashException("file", driveFileId));
  }

  /**
   * 공간 잠금 뒤 다시 읽는 휴지통 파일 정보(WP-3316) — 기다리는 사이 복원돼 다른 공간으로 옮겨진 뒤 다시 휴지통에 들어갔으면 권한을 본 공간이 아니므로, 볼 수
   * 없는 항목과 같은 404 다.
   */
  private DriveFileRepository.TrashRootMeta fileTrashRootIn(long spaceId, long driveFileId) {
    var meta = fileTrashRoot(driveFileId);
    if (meta.spaceId() != spaceId) {
      throw new DriveNotInTrashException("file", driveFileId);
    }
    return meta;
  }

  /** 파일 영구삭제 — trash_root 확인 후 blob 만료 + 행 하드삭제. EDITOR. */
  @Transactional
  public void purgeFile(long callerId, long driveFileId) {
    var meta = fileTrashRoot(driveFileId);
    requireTrashEditor(meta.spaceId(), callerId, "file", driveFileId);
    // WP-2551: 복원과 같은 공간 구조 잠금을 먼저 잡고 상태를 다시 읽는다 — 그 사이 복원됐으면 404, 살아난 파일은 지우지 않는다.
    folders.lockSpaceTree(meta.spaceId());
    meta = fileTrashRootIn(meta.spaceId(), driveFileId);
    expireDriveFiles(List.of(driveFileId));
    files.delete(driveFileId);
    // 공간·파일 행 잠금을 기다리는 사이 권한이 빠졌을 수 있어 다시 본다 — 거절되면 삭제도 롤백된다(WP-3366).
    requireTrashEditor(meta.spaceId(), callerId, "file", driveFileId);
    notifier.itemsChanged(OP_DELETED, meta.spaceId(), List.of(driveFileId), callerId);
  }

  /** 폴더 영구삭제 — 서브트리 blob 만료 + 행 하드삭제(CASCADE). EDITOR. */
  @Transactional
  public void purgeFolder(long callerId, long folderId) {
    var meta = folderTrashRoot(folderId);
    requireTrashEditor(meta.spaceId(), callerId, "folder", folderId);
    // WP-2551: 공간 잠금 후 재확인 — 복원이 먼저 끝났으면 404, 살아난 폴더·하위 파일 blob 은 유지한다.
    folders.lockSpaceTree(meta.spaceId());
    meta = folderTrashRootIn(meta.spaceId(), folderId);
    expireDriveFiles(folders.driveFileIdsUnderFolder(folderId)); // 서브트리(중첩 op 포함) 전체
    folders.delete(folderId); // CASCADE
    // 파일 영구삭제와 같은 재확인(WP-3366).
    requireTrashEditor(meta.spaceId(), callerId, "folder", folderId);
    notifier.itemsChanged(OP_DELETED, meta.spaceId(), List.of(folderId), callerId);
  }

  /**
   * 드라이브 파일들의 저장 파일(지금 file + 전 버전, #79)을 만료한다. 버전 행 없이 남은 파일(WP-3459 이전 서버가 첨부에서 가져온 것)은 버전만 보면
   * 빠진다(WP-3402). 버전 행은 drive_file 삭제와 함께 사라지므로 행을 지우기 전에 부른다.
   */
  private void expireDriveFiles(Collection<Long> driveFileIds) {
    files.expireFiles(versions.blobIdsForDriveFiles(driveFileIds));
  }

  /** 비멤버에게 없는 휴지통 항목과 같은 응답을 돌려 id 로 존재 여부가 새지 않게 한다. 멤버의 403 은 유지한다. */
  private void requireTrashEditor(long spaceId, long callerId, String type, long id) {
    perms.hidingNonMember(
        () -> perms.requireRole(spaceId, callerId, "EDITOR"),
        () -> new DriveNotInTrashException(type, id));
  }

  /** 휴지통 비우기 — 공간의 모든 trashed 행 제거. EDITOR. */
  @Transactional
  public void emptyTrash(long callerId, long spaceId) {
    perms.requireRole(spaceId, callerId, "EDITOR");
    // WP-2551: 복원과 차례를 정한다 — 잠금 뒤에 휴지통 상태를 읽으므로 먼저 복원된 항목은 지우지 않는다.
    folders.lockSpaceTree(spaceId);
    // WP-3402: 지울 행을 먼저 고정한다 — 파일 하나 삭제는 공간 구조 잠금을 잡지 않아 그 사이 휴지통에 파일이 들어올 수 있고,
    // 「휴지통 전체」 조건으로 다시 지우면 그 파일은 만료 없이 사라진다. 고른 id 만 만료하고 지운다.
    List<Long> trashedIds = files.trashedIds(spaceId);
    expireDriveFiles(trashedIds);
    files.deleteAll(trashedIds); // 파일 행 먼저
    folders.deleteTrashedRootsInSpace(spaceId); // 폴더(CASCADE)
    // 파일 영구삭제와 같은 재확인(WP-3366).
    perms.requireRole(spaceId, callerId, "EDITOR");
    // 대상이 다수·불특정이라 ids 는 비우고 spaceId 로 목록 전체를 무효화하게 한다.
    notifier.itemsChanged(OP_DELETED, spaceId, List.of(), callerId);
  }

  /**
   * cutoff 이전 trash_root 전체 영구삭제(스케줄 잡 진입). 권한 검사 없음(시스템).
   *
   * <p>WP-2551: 이 메서드는 트랜잭션을 열지 않고, 후보 조회와 항목 하나 지우기를 각각 짧은 트랜잭션으로 돌린다. 테넌트 전체를 한 트랜잭션으로 묶으면 공간 잠금이
   * 커밋까지 쌓여 그 공간들의 구조 작업이 정리 전체가 끝날 때까지 막히고, 스케줄러 문장 제한(30초)이 잠금 대기에도 걸려 한 공간의 긴 작업 때문에 정리 전체가
   * 롤백된다. 항목마다 트랜잭션이면 잠금은 항목 하나의 길이만 쥐고(한 트랜잭션에 공간 잠금 하나라 오름차순 일관성 문제도 없다), 한 항목의 실패는 그 항목만 롤백한다.
   * 호출자가 이미 트랜잭션을 열었으면(테스트) 그 트랜잭션에 합류한다. 잡 경로는 {@code forEachActiveTenantWithoutTx} 로 테넌트 컨텍스트만 세워
   * 부른다.
   */
  public void purgeExpired(java.time.OffsetDateTime cutoff) {
    for (var root : tx.execute(st -> folders.expiredTrashRoots(cutoff))) {
      purgeOne(
          "folder",
          root,
          () -> {
            if (!folders.isExpiredTrashRoot(root.id(), cutoff)) return; // 그 사이 복원·삭제됨
            expireDriveFiles(folders.driveFileIdsUnderFolder(root.id()));
            folders.delete(root.id());
          });
    }
    // driveFileId 단위로 전 버전 blob 만료 후 행 삭제(ON DELETE CASCADE 로 drive_file_version 정리)
    for (var root : tx.execute(st -> files.expiredTrashRoots(cutoff))) {
      purgeOne(
          "file",
          root,
          () -> {
            if (!files.isExpiredTrashRoot(root.id(), cutoff)) return;
            expireDriveFiles(List.of(root.id()));
            files.delete(root.id());
          });
    }
  }

  /**
   * 항목 하나를 자기 트랜잭션에서 공간 잠금을 먼저 잡은 뒤 지운다. 실패하면(잠금 대기 시간 초과 같은 DB 오류뿐 아니라 파일 만료 처리의 예외·트랜잭션을 열지 못함 등
   * 모든 런타임 예외) 그 항목만 롤백하고 경고 로그 뒤 다음 회차로 미룬다 — 한 항목 때문에 테넌트의 나머지 만료 항목이 매 회차 건너뛰어지지 않게(WP-2551 리뷰
   * 후속). 호출자 트랜잭션에 합류한 경우는 삼키면 바깥 트랜잭션이 rollback-only 가 되므로 그대로 던진다.
   */
  private void purgeOne(String kind, ExpiredTrashRoot root, Runnable body) {
    try {
      tx.executeWithoutResult(
          st -> {
            folders.lockSpaceTree(root.spaceId());
            body.run();
          });
    } catch (RuntimeException e) {
      if (TransactionSynchronizationManager.isActualTransactionActive()) throw e;
      // 잠금 대기 같은 DB 오류는 다음 회차에 풀릴 수 있어 경고로, 그 밖의 예외는 코드 결함일 수 있어 매 회차 되풀이되면 눈에 띄게 오류로 남긴다.
      if (e instanceof DataAccessException) {
        log.warn("휴지통 만료 정리 건너뜀 — 다음 회차에 재시도({} {})", kind, root.id(), e);
      } else {
        log.error("휴지통 만료 정리 실패 — 그 항목만 건너뜀({} {})", kind, root.id(), e);
      }
    }
  }

  /** 보존기간(일) — 잡이 cutoff 계산에 사용. */
  public int retentionDays() {
    return retentionDays;
  }

  /**
   * 살아있는 형제 파일과 충돌하면 " (복원됨)", 그래도 충돌하면 " (2)", " (3)"… 부여. 파일은 아직 trashed 상태이므로 findActiveByName 의
   * trashed_at IS NULL 조건에 걸리지 않아 자기 자신과 충돌하지 않는다.
   */
  private String resolveFileName(long spaceId, Long folderId, String base) {
    if (files.findActiveByName(spaceId, folderId, base).isEmpty()) return base;
    String candidate = base + " (복원됨)";
    int n = 2;
    while (files.findActiveByName(spaceId, folderId, candidate).isPresent()) {
      candidate = base + " (" + n++ + ")";
    }
    return candidate;
  }

  /** 살아있는 형제 폴더와 충돌하면 " (복원됨)", 그래도 충돌하면 " (2)", " (3)"… 부여. */
  private String resolveFolderName(long spaceId, Long parentId, String base, long selfId) {
    if (!folders.existsInSpaceExcluding(spaceId, parentId, base, selfId)) return base;
    String candidate = base + " (복원됨)";
    int n = 2;
    while (folders.existsInSpaceExcluding(spaceId, parentId, candidate, selfId)) {
      candidate = base + " (" + n++ + ")";
    }
    return candidate;
  }
}
