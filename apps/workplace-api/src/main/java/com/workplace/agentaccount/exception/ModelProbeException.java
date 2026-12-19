package com.workplace.agentaccount.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * Gemini 계정 모델 목록 다시 받기 규칙 위반(WP-3014) — 상태와 사유 코드는 만드는 정적 메서드가 정한다. 메시지는 화면에 그대로 보인다.
 *
 * <ul>
 *   <li>{@code MODEL_PROBE_IN_PROGRESS}(409) — 이미 받는 중(유효한 PENDING)이라 다시 받을 수 없다.
 *   <li>{@code MODEL_PROBE_NOT_SUPPORTED}(400) — 묶인 Gemini 계정이 없어 받을 목록이 없다.
 * </ul>
 */
public class ModelProbeException extends RuntimeException implements CodedException {

  private final HttpStatus status;
  private final String code;

  private ModelProbeException(HttpStatus status, String code, String message) {
    super(message);
    this.status = status;
    this.code = code;
  }

  /** 이미 받는 중(409) — 중복 요청이 runner 를 두 번 돌리지 않게 막는다. */
  public static ModelProbeException inProgress() {
    return new ModelProbeException(
        HttpStatus.CONFLICT, "MODEL_PROBE_IN_PROGRESS", "모델 목록을 받는 중입니다 — 잠시 뒤에 다시 확인해 주세요");
  }

  /** 묶인 Gemini 계정이 없다(400) — 다시 받기는 Gemini 계정에만 있다. */
  public static ModelProbeException notSupported() {
    return new ModelProbeException(
        HttpStatus.BAD_REQUEST,
        "MODEL_PROBE_NOT_SUPPORTED",
        "Gemini 계정이 묶인 AI 만 모델 목록을 다시 받을 수 있습니다");
  }

  /** 응답 상태. */
  @Override
  public HttpStatus status() {
    return status;
  }

  /** 응답 {@code errors} — 사유 코드 하나. */
  @Override
  public Map<String, String> errors() {
    return Map.of("code", code);
  }
}
