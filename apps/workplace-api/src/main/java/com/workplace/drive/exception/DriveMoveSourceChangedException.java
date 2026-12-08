package com.workplace.drive.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * 벌크 이동 출발 폴더 불일치(WP-2522, 409) — 끌어 옮기기 「되돌리기」가 요청한 기대 출발 폴더와 항목의 지금 위치가 다르다. 그사이 다른 곳으로 옮겨진 항목을
 * 덮어쓰지 않도록 아무것도 옮기지 않고 막는다. 웹은 {@code errors.code} 로 가려 안내한다.
 */
public class DriveMoveSourceChangedException extends RuntimeException implements CodedException {

  /** errors.code 로 싣는 사유 코드. */
  public static final String CODE = "DRIVE_MOVE_SOURCE_CHANGED";

  public DriveMoveSourceChangedException() {
    super("그사이 다른 곳으로 옮겨진 항목이 있어 옮기지 않았습니다.");
  }

  @Override
  public HttpStatus status() {
    return HttpStatus.CONFLICT;
  }

  @Override
  public Map<String, String> errors() {
    return Map.of("code", CODE);
  }
}
