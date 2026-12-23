package com.workplace.drive.service;

import com.workplace.drive.dto.BulkMoveRequest;
import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.DriveFolderResponse;
import com.workplace.drive.dto.DriveMoveResult;
import com.workplace.drive.dto.LinkCount;
import java.io.IOException;
import java.util.List;
import java.util.Optional;
import java.util.function.Consumer;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * 이동·복사 요청이 공간을 넘는지 갈라 보내는 바깥 층(WP-3316). 넘으면 {@link DriveSpaceTransferService} 로 처리하고 결과를, 같은 공간이면
 * 빈 값을 돌려줘 컨트롤러가 기존 서비스를 그대로 부르게 한다. 이때 요청의 targetSpaceId 를 기대 공간으로 넘겨, 판정 뒤 다른 공간으로 간 항목은 404 가 되게
 * 한다.
 *
 * <p>일부러 트랜잭션을 열지 않는다 — 이동이 롤백된 뒤에 할 일을 이 층이 맡을 수 있어야 한다(거절 감사). 그래서 저장소를 직접 읽지 않는다(트랜잭션 밖 조회는 RLS
 * 로 비어 보인다).
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class DriveSpaceTransfers {
  private final DriveSpaceTransferService transfers;
  private final DriveSpaceTransferAudit audit;

  /** 파일 하나 이동. 같은 공간(또는 targetSpaceId 없음)이면 빈 값. */
  public Optional<DriveMoveResult> moveFile(
      long callerId, long fileId, Long targetSpaceId, Long targetFolderId) {
    if (targetSpaceId == null) {
      return Optional.empty();
    }
    var request =
        request(callerId, null, targetSpaceId, targetFolderId, List.of(fileId), List.of());
    return audited(
            () -> transfers.otherSourceSpaceOfFile(callerId, fileId, targetSpaceId),
            e -> audit.moveRejected(request, e))
        .map(
            source ->
                move(callerId, source, List.of(fileId), List.of(), targetSpaceId, targetFolderId));
  }

  /** 폴더 하나 이동. 같은 공간(또는 targetSpaceId 없음)이면 빈 값. */
  public Optional<DriveMoveResult> moveFolder(
      long callerId, long folderId, Long targetSpaceId, Long targetParentId) {
    if (targetSpaceId == null) {
      return Optional.empty();
    }
    var request =
        request(callerId, null, targetSpaceId, targetParentId, List.of(), List.of(folderId));
    return audited(
            () -> transfers.otherSourceSpaceOfFolder(callerId, folderId, targetSpaceId),
            e -> audit.moveRejected(request, e))
        .map(
            source ->
                move(
                    callerId, source, List.of(), List.of(folderId), targetSpaceId, targetParentId));
  }

  /** 일괄 이동 — 원본 공간은 요청 경로의 공간이다. 같은 공간(또는 targetSpaceId 없음)이면 빈 값. */
  public Optional<DriveMoveResult> bulkMove(
      long callerId,
      long spaceId,
      List<Long> fileIds,
      List<Long> folderIds,
      Long targetSpaceId,
      Long targetFolderId,
      BulkMoveRequest.ExpectedSource expected) {
    if (targetSpaceId == null || targetSpaceId == spaceId) {
      return Optional.empty();
    }
    var request = request(callerId, spaceId, targetSpaceId, targetFolderId, fileIds, folderIds);
    return Optional.of(
        audited(
            () ->
                transfers.moveItems(
                    callerId, spaceId, fileIds, folderIds, targetSpaceId, targetFolderId, expected),
            e -> audit.moveRejected(request, e)));
  }

  /** 파일 하나를 다른 공간으로 복사. 같은 공간(또는 targetSpaceId 없음)이면 빈 값. */
  public Optional<DriveFileResponse> copyFile(
      long callerId, long fileId, Long targetSpaceId, Long targetFolderId) throws IOException {
    if (targetSpaceId == null) {
      return Optional.empty();
    }
    var request =
        request(callerId, null, targetSpaceId, targetFolderId, List.of(fileId), List.of());
    Optional<Long> source =
        audited(
            () -> transfers.otherSourceSpaceOfFile(callerId, fileId, targetSpaceId),
            e -> audit.copyRejected(request, e));
    if (source.isEmpty()) {
      return Optional.empty();
    }
    var known =
        request(callerId, source.get(), targetSpaceId, targetFolderId, List.of(fileId), List.of());
    return Optional.of(
        audited(
            () -> transfers.copyFile(callerId, fileId, targetSpaceId, targetFolderId),
            e -> audit.copyRejected(known, e)));
  }

  /** 폴더 하나를 다른 공간으로 복사. 같은 공간(또는 targetSpaceId 없음)이면 빈 값. */
  public Optional<DriveFolderResponse> copyFolder(
      long callerId, long folderId, Long targetSpaceId, Long targetParentId) throws IOException {
    if (targetSpaceId == null) {
      return Optional.empty();
    }
    var request =
        request(callerId, null, targetSpaceId, targetParentId, List.of(), List.of(folderId));
    Optional<Long> source =
        audited(
            () -> transfers.otherSourceSpaceOfFolder(callerId, folderId, targetSpaceId),
            e -> audit.copyRejected(request, e));
    if (source.isEmpty()) {
      return Optional.empty();
    }
    var known =
        request(
            callerId, source.get(), targetSpaceId, targetParentId, List.of(), List.of(folderId));
    return Optional.of(
        audited(
            () -> transfers.copyFolder(callerId, folderId, targetSpaceId, targetParentId),
            e -> audit.copyRejected(known, e)));
  }

  /** 옮기면 끊길 공유 링크 수. */
  public LinkCount linkCount(
      long callerId, long spaceId, List<Long> fileIds, List<Long> folderIds) {
    return transfers.linkCount(callerId, spaceId, fileIds, folderIds);
  }

  /** 원본 공간을 확인한 뒤의 단건 이동 — 거절되면 감사에 남긴다. */
  private DriveMoveResult move(
      long callerId,
      long sourceSpaceId,
      List<Long> fileIds,
      List<Long> folderIds,
      long targetSpaceId,
      Long targetFolderId) {
    var request =
        request(callerId, sourceSpaceId, targetSpaceId, targetFolderId, fileIds, folderIds);
    return audited(
        () ->
            transfers.moveItems(
                callerId, sourceSpaceId, fileIds, folderIds, targetSpaceId, targetFolderId, null),
        e -> audit.moveRejected(request, e));
  }

  /** 감사에 남길 요청 내용을 만든다 — sourceSpaceId 는 원본 공간을 아직 모르면 null. */
  private static DriveSpaceTransferAudit.Request request(
      long callerId,
      Long sourceSpaceId,
      long targetSpaceId,
      Long targetFolderId,
      List<Long> fileIds,
      List<Long> folderIds) {
    return new DriveSpaceTransferAudit.Request(
        callerId, sourceSpaceId, targetSpaceId, targetFolderId, fileIds, folderIds);
  }

  /** 예외를 그대로 던지는 호출. */
  @FunctionalInterface
  private interface Attempt<T, E extends Exception> {
    T run() throws E;
  }

  /** body 가 실패하면(트랜잭션은 이미 롤백됨) 거절을 남기고 원래 예외를 그대로 던진다. 기록 실패는 경고만 남긴다. */
  private static <T, E extends Exception> T audited(
      Attempt<T, E> body, Consumer<Exception> rejected) throws E {
    try {
      return body.run();
    } catch (Exception e) {
      try {
        rejected.accept(e);
      } catch (RuntimeException auditFailure) {
        log.warn("드라이브 공간 이동·복사 거절 감사 기록 실패", auditFailure);
      }
      throw e;
    }
  }
}
