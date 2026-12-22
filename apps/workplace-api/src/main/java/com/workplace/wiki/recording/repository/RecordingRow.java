package com.workplace.wiki.recording.repository;

import com.workplace.wiki.recording.dto.RecordingStatus;
import java.time.OffsetDateTime;
import java.util.Set;

/** wiki_recording 한 행(열과 1:1). */
public record RecordingRow(
    long id,
    long tenantId,
    long pageId,
    long createdBy,
    OffsetDateTime startedAt,
    boolean startedAtConfirmed,
    Long durationMs,
    RecordingStatus status,
    String failedStage,
    String errorCode,
    int attempts,
    int interruptions,
    OffsetDateTime leaseUntil,
    String engine,
    String engineJobId,
    int engineSubmitNo,
    OffsetDateTime engineWaitingSince,
    OffsetDateTime engineSubmittedAt,
    boolean diarized,
    String fileName,
    long totalBytes,
    long receivedBytes,
    Long sourceFileId,
    OffsetDateTime readyAt,
    OffsetDateTime audioDeletedAt,
    OffsetDateTime createdAt,
    OffsetDateTime updatedAt) {

  /** 다시 해도 결과가 같은 실패 사유 — 「다시 시도」를 내지 않는다. */
  private static final Set<String> PERMANENT_ERRORS =
      Set.of("NOT_AUDIO", "TOO_LARGE", "TOO_LONG", "AUDIO_REJECTED", "AUDIO_MISSING");

  /** 실패한 녹음을 「다시 시도」할 수 있는지 — 소리가 이미 지워졌으면 다시 해도 409 라서 내지 않는다. */
  public boolean canRetry() {
    return status == RecordingStatus.FAILED
        && audioDeletedAt == null
        && (errorCode == null || !PERMANENT_ERRORS.contains(errorCode));
  }
}
