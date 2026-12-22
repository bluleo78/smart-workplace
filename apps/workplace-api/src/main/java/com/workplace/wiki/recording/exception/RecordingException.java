package com.workplace.wiki.recording.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/** 녹음 요청 거절 — 상태와 사유 코드(errors.code)를 예외가 정한다. 문구·errors 에 파일 이름은 싣지 않는다. */
public class RecordingException extends RuntimeException implements CodedException {
  private final HttpStatus status;
  private final Map<String, String> errors;

  private RecordingException(HttpStatus status, String message, Map<String, String> errors) {
    super(message);
    this.status = status;
    this.errors = errors;
  }

  @Override
  public HttpStatus status() {
    return status;
  }

  @Override
  public Map<String, String> errors() {
    return errors;
  }

  private static RecordingException of(HttpStatus status, String code, String message) {
    return new RecordingException(status, message, Map.of("code", code));
  }

  /** 서버가 받은 바이트를 errors.receivedBytes(문자열 숫자)로 함께 싣는 409 — 화면이 그 위치부터 이어 보낸다. */
  private static RecordingException conflictAt(String code, String message, long receivedBytes) {
    return new RecordingException(
        HttpStatus.CONFLICT,
        message,
        Map.of("code", code, "receivedBytes", String.valueOf(receivedBytes)));
  }

  /** 워크스페이스에서 꺼졌거나 음성 변환 엔진이 없음(409). */
  public static RecordingException disabled() {
    return of(HttpStatus.CONFLICT, "RECORDING_DISABLED", "녹음 기능을 사용할 수 없습니다");
  }

  /** 파일 크기 상한 초과(400). */
  public static RecordingException tooLarge(long maxBytes) {
    return of(
        HttpStatus.BAD_REQUEST, "RECORDING_TOO_LARGE", "녹음 파일이 너무 큽니다 (최대 " + maxBytes + " 바이트)");
  }

  /** 노트당 개수 상한(409). */
  public static RecordingException limit(int maxPerPage) {
    return of(HttpStatus.CONFLICT, "RECORDING_LIMIT", "노트 하나에는 녹음을 " + maxPerPage + "개까지 둘 수 있습니다");
  }

  /** 조각 위치가 받은 바이트와 다름(409). */
  public static RecordingException offsetMismatch(long receivedBytes) {
    return conflictAt(
        "UPLOAD_OFFSET_MISMATCH", "업로드 위치가 맞지 않습니다. 받은 위치부터 이어서 올려 주세요", receivedBytes);
  }

  /** 다 받기 전에 완료를 요청함(409). */
  public static RecordingException incomplete(long receivedBytes) {
    return conflictAt("UPLOAD_INCOMPLETE", "아직 다 올라가지 않았습니다", receivedBytes);
  }

  /** 올리는 중이 아닌 녹음에 조각을 보냄(409). */
  public static RecordingException notUploading() {
    return of(HttpStatus.CONFLICT, "RECORDING_NOT_UPLOADING", "이미 올리기를 마친 녹음입니다");
  }

  /** 조각 하나가 허용 길이를 넘음(413). */
  public static RecordingException chunkTooLarge(long maxChunkBytes) {
    return of(
        HttpStatus.valueOf(413),
        "UPLOAD_CHUNK_TOO_LARGE",
        "조각이 너무 큽니다 (최대 " + maxChunkBytes + " 바이트)");
  }

  /** 조각이 비었거나, 파일 크기를 넘었거나, 끝까지 받지 못함(400). */
  public static RecordingException invalidChunk(String message) {
    return of(HttpStatus.BAD_REQUEST, "UPLOAD_INVALID_CHUNK", message);
  }

  /** 진행 중이거나 다시 해도 결과가 같은 녹음을 다시 시도함(409). */
  public static RecordingException notRetryable() {
    return of(HttpStatus.CONFLICT, "RECORDING_NOT_RETRYABLE", "지금은 다시 시도할 수 없는 녹음입니다");
  }

  /** 소리가 지워져 다시 변환할 수 없음(409). */
  public static RecordingException audioDeleted() {
    return of(HttpStatus.CONFLICT, "RECORDING_AUDIO_DELETED", "녹음 소리가 지워져 다시 변환할 수 없습니다");
  }

  /** 변환이 끝나지 않아(READY 전) 들을 소리가 아직 없음(409). */
  public static RecordingException notReady() {
    return of(HttpStatus.CONFLICT, "RECORDING_NOT_READY", "녹음이 아직 준비되지 않았습니다");
  }

  /** 화자 구분이 없는 녹음이거나 전문에 없는 화자 번호, 또는 이름이 1~80자가 아님(400). */
  public static RecordingException invalidSpeaker() {
    return of(HttpStatus.BAD_REQUEST, "RECORDING_INVALID_SPEAKER", "화자를 바꿀 수 없습니다");
  }

  /** 소리 보관 기간이 정한 값(30·90·365일, 계속 보관)이 아님(400). */
  public static RecordingException invalidRetention() {
    return of(
        HttpStatus.BAD_REQUEST,
        "RECORDING_INVALID_RETENTION",
        "소리 보관 기간은 30일·90일·365일·계속 보관 중에서 고릅니다");
  }

  /** 내용이 지원하는 소리 형식이 아님(400). */
  public static RecordingException notAudio() {
    return of(HttpStatus.BAD_REQUEST, "NOT_AUDIO", "지원하는 소리 파일이 아닙니다");
  }

  // ── 회의록(WP-3233) ──────────────────────────────────────────────────────

  /** 이미 회의록이 있는 노트에 방식 없이 작성을 요청함(409) — errors.canAdd 로 「새로 추가」를 보일지 알린다. */
  public static RecordingException minutesExists(boolean canAdd) {
    return new RecordingException(
        HttpStatus.CONFLICT,
        "이미 작성된 회의록이 있습니다. 새로 추가하거나 바꿔 주세요",
        Map.of("code", "MINUTES_EXISTS", "canAdd", String.valueOf(canAdd)));
  }

  /** 회의록에 쓸(변환이 끝나고 말이 있는) 녹음이 없음(409). */
  public static RecordingException noMinutesRecordings() {
    return of(HttpStatus.CONFLICT, "MINUTES_NO_RECORDINGS", "회의록을 쓸 녹음이 없습니다");
  }

  /** 이 노트에 없는 회의록 작업(404). */
  public static RecordingException minutesNotFound() {
    return of(HttpStatus.NOT_FOUND, "MINUTES_NOT_FOUND", "회의록 작업을 찾을 수 없습니다");
  }

  /** 누른 사람이 아닌 사람이 되돌리려 함(403). */
  public static RecordingException notMinutesRequester() {
    return of(HttpStatus.FORBIDDEN, "MINUTES_NOT_REQUESTER", "회의록을 작성한 사람만 되돌릴 수 있습니다");
  }

  /** 본문에 넣은 상태가 아니라 되돌릴 수 없음 — 이미 되돌렸거나 진행 중·실패(409). */
  public static RecordingException minutesNotUndoable() {
    return of(HttpStatus.CONFLICT, "MINUTES_NOT_UNDOABLE", "되돌릴 수 있는 회의록이 아닙니다");
  }

  /** 넣은 지 오래돼 되돌리기 자료를 지움(409). 버전 기록으로 되돌린다. */
  public static RecordingException minutesUndoExpired() {
    return of(HttpStatus.CONFLICT, "MINUTES_UNDO_EXPIRED", "되돌릴 수 있는 기간이 지났습니다. 버전 기록에서 되돌려 주세요");
  }

  /** 같은 회의록을 되돌리는 중(409). */
  public static RecordingException minutesUndoBusy() {
    return of(HttpStatus.CONFLICT, "MINUTES_UNDO_BUSY", "회의록을 되돌리는 중입니다");
  }
}
