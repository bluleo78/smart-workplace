package com.workplace.drive.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.Instant;

/**
 * 이슈/메시지에 걸린 드라이브 링크 1건. availability: ACTIVE|TRASHED|DELETED.
 *
 * <p>linkId 는 연결(drive_file_ref) id 다. locked(WP-3317)는 건 뒤에 파일이 다른 공간으로 옮겨졌고 보는 사람이 지금 공간에 역할이 없는
 * 링크다 — 이때는 파일·공간을 알 수 있는 값을 모두 비워 JSON 에서 뺀다({@link #locked(long, long, Instant)}).
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record DriveLinkResponse(
    long linkId,
    boolean locked,
    Long driveFileId,
    Long fileId,
    String name,
    String mimeType,
    Long sizeBytes,
    Boolean hasThumbnail,
    Long spaceId,
    String spaceName,
    String availability,
    long createdById,
    Instant createdAt) {

  /** 잠긴 링크 — 연결 id·만든 사람·만든 시각만 남긴다. */
  public static DriveLinkResponse locked(long linkId, long createdById, Instant createdAt) {
    return new DriveLinkResponse(
        linkId, true, null, null, null, null, null, null, null, null, null, createdById, createdAt);
  }
}
