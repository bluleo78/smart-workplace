package com.workplace.wiki.recording.dto;

import java.time.OffsetDateTime;
import java.util.List;

/**
 * 녹음 한 건.
 *
 * @param startedAtConfirmed 녹음 시작 시각을 사람이 확인했는지
 * @param audioExpiresAt 소리를 지울 예정 시각, 계속 보관이면 null
 * @param canRetry 실패했고 다시 해서 나아질 수 있는지
 * @param utteranceCount 전문의 발화 줄 수 — 전문을 펼치기 전에 있는지 알린다
 */
public record RecordingResponse(
    long id,
    OffsetDateTime startedAt,
    boolean startedAtConfirmed,
    Long durationMs,
    RecordingStatus status,
    String failedStage,
    String errorCode,
    boolean diarized,
    List<Speaker> speakers,
    OffsetDateTime audioDeletedAt,
    OffsetDateTime audioExpiresAt,
    boolean canRetry,
    int utteranceCount) {

  /** 화자 번호에 붙인 이름 — userId 는 구성원을 고른 경우에만. */
  public record Speaker(int no, String name, Long userId) {}
}
