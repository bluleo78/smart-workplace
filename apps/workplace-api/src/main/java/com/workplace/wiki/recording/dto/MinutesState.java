package com.workplace.wiki.recording.dto;

/**
 * 노트의 회의록 작성 상태(WP-3233) — 녹음 칸의 「회의록 작성」 단추가 쓴다. 작업이 없으면 jobId·status·requestedBy 가 null 이다.
 *
 * @param jobId 가장 최근 작업
 * @param status 그 작업의 상태
 * @param requestedBy 그 작업을 누른 사람
 * @param errorCode 실패 사유 코드(FAILED 일 때만)
 * @param errorMessage 화면에 그대로 보일 서버 문구 — 사용 한도 대기(ASSISTANT_LIMIT)처럼 서버만 아는 시각이 든 실패에만 싣는다
 * @param skippedRecordings 아직 변환 중이라 작성에 쓰지 못하는 녹음 수
 * @param hasMinutes 본문의 마지막 틀 안에 회의록(근거 링크)이 있는지
 * @param canAdd 본문에 근거 링크가 하나도 없는 녹음이 있어 「새로 추가」를 할 수 있는지
 * @param canUndo 이 사람이 본문에 넣은 가장 최근 회의록을 되돌릴 수 있는지(누른 사람·넣은 지 7일 안). 그 뒤 실패한 작업은 막지 않는다. {@code
 *     undoJobId != null} 과 같다 — 기존 화면 호환으로 남긴다
 * @param undoJobId 되돌릴 작업 id(canUndo 일 때만) — 가장 최근 작업(jobId)이 넣은 뒤 실패한 「새로 추가」 면 jobId 와 다르다
 */
public record MinutesState(
    Long jobId,
    MinutesStatus status,
    Long requestedBy,
    String errorCode,
    String errorMessage,
    int skippedRecordings,
    boolean hasMinutes,
    boolean canAdd,
    boolean canUndo,
    Long undoJobId) {}
