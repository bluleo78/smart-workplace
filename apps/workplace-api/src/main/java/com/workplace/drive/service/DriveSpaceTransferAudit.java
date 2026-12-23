package com.workplace.drive.service;

import com.workplace.audit.service.AuditLogService;
import com.workplace.drive.dto.LinkCount;
import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.drive.repository.DriveFolderRepository;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 공간을 넘는 이동·복사의 감사 로그(WP-3316). 리소스는 {@code drive}, resourceId 는 원본 공간 id. 성공은 이동·복사 트랜잭션 안에서 남겨 함께
 * 커밋·롤백되고, 거절은 그 트랜잭션이 롤백된 뒤 {@link DriveSpaceTransfers} 가 따로 남긴다.
 *
 * <p>액션 값은 이 클래스의 상수를 같은 파일 도우미로만 넘긴다 — 웹 감사 라벨 스캔(auditLogLabels.backend.test.ts)이 값을 풀 수 있어야 한다.
 */
@Component
@RequiredArgsConstructor
public class DriveSpaceTransferAudit {
  public static final String MOVE = "DRIVE_SPACE_MOVE";
  public static final String COPY = "DRIVE_SPACE_COPY";

  /** 감사 로그 description — 웹 auditLogLabels 와 같은 말. */
  private static final String MOVE_LABEL = "드라이브 공간 이동";

  private static final String COPY_LABEL = "드라이브 공간 복사";
  private static final LinkCount NONE = new LinkCount(0, 0);

  private final AuditLogService auditLogService;
  private final DriveFileService fileService;
  private final DriveFileRepository files;
  private final DriveFolderRepository folders;

  /**
   * 요청 한 건의 내용.
   *
   * @param sourceSpaceId 원본 공간. 원본 권한 확인에서 거절돼 호출자가 모르면 null — 기록할 때 고른 항목에서 찾는다
   */
  public record Request(
      long callerId,
      Long sourceSpaceId,
      long targetSpaceId,
      Long targetFolderId,
      List<Long> fileIds,
      List<Long> folderIds) {}

  /** 이동 성공 — 이동 트랜잭션 안에서만 부른다. */
  @Transactional(propagation = Propagation.MANDATORY)
  public void moved(Request request, LinkCount revoked) {
    write(MOVE, MOVE_LABEL, request, revoked, Map.of(), null);
  }

  /**
   * 복사 성공 — 복사 트랜잭션 안에서만 부른다. 복사는 링크를 끊지 않는다. createdIds 는 새로 생긴 항목(키:
   * createdFileIds·createdFolderIds).
   */
  @Transactional(propagation = Propagation.MANDATORY)
  public void copied(Request request, Map<String, List<Long>> createdIds) {
    write(COPY, COPY_LABEL, request, NONE, createdIds, null);
  }

  /** 이동 거절 — 롤백된 이동과 무관하게 남도록 트랜잭션 밖에서 불러 따로 커밋한다. */
  @Transactional
  public void moveRejected(Request request, Exception cause) {
    write(MOVE, MOVE_LABEL, request, NONE, Map.of(), cause);
  }

  /** {@link #moveRejected} 의 복사판. */
  @Transactional
  public void copyRejected(Request request, Exception cause) {
    write(COPY, COPY_LABEL, request, NONE, Map.of(), cause);
  }

  /** cause 가 있으면 FAILURE 와 예외 단순 이름을 남긴다. */
  private void write(
      String action,
      String label,
      Request request,
      LinkCount revoked,
      Map<String, List<Long>> createdIds,
      Exception cause) {
    Long source =
        request.sourceSpaceId() != null
            ? request.sourceSpaceId()
            : findSource(request).orElse(null);
    Map<String, Object> metadata = new LinkedHashMap<>();
    metadata.put("sourceSpaceId", source);
    metadata.put("targetSpaceId", request.targetSpaceId());
    // null = 대상 공간의 루트
    metadata.put("targetFolderId", request.targetFolderId());
    metadata.put("fileIds", capped(request.fileIds()));
    metadata.put("folderIds", capped(request.folderIds()));
    metadata.put("revokedExternal", revoked.external());
    metadata.put("revokedInternal", revoked.internal());
    metadata.putAll(createdIds);
    auditLogService.log(
        request.callerId(),
        fileService.usernameOf(request.callerId()),
        action,
        "drive",
        source == null ? null : String.valueOf(source),
        label,
        null,
        null,
        cause == null ? "SUCCESS" : "FAILURE",
        cause == null ? null : cause.getClass().getSimpleName(),
        metadata);
  }

  /** 고른 첫 항목이 있는 공간 — 단건 요청의 원본 공간을 찾는 데 쓴다. */
  private Optional<Long> findSource(Request request) {
    if (request.fileIds() != null && !request.fileIds().isEmpty()) {
      return files.findRow(request.fileIds().get(0)).map(DriveFileRepository.DriveFileRow::spaceId);
    }
    if (request.folderIds() != null && !request.folderIds().isEmpty()) {
      return folders.findSpaceId(request.folderIds().get(0));
    }
    return Optional.empty();
  }

  /** 중복을 걷고 선택 상한까지만 남긴다 — 상한을 넘겨 거절된 요청이 거대한 metadata 를 남기지 않게. */
  private static List<Long> capped(List<Long> ids) {
    return ids == null
        ? List.of()
        : ids.stream().distinct().limit(DriveBulkSelection.MAX_ITEMS).toList();
  }
}
