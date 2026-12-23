package com.workplace.user.exception;

import com.workplace.global.exception.CodedException;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * 삭제하는 쪽이 모르는 하위 그룹이 있어 그룹을 지우지 않음(409, WP-3360) — 화면·AI 가 트리를 본 뒤 하위가 생기거나 옮겨 온 경우, 또는 아는 하위를 싣지
 * 않고 하위 있는 그룹을 지우려 한 경우. 삭제는 하위까지 함께 지우고 되돌릴 수 없어, 무엇이 있는지 이름으로 알리고 거절한다.
 */
public class UserGroupSubtreeChangedException extends RuntimeException implements CodedException {

  /** 응답 errors.code — 웹·AI 가 사유를 가르는 기준. */
  public static final String CODE = "USER_GROUP_SUBTREE_CHANGED";

  /** 문구에 싣는 이름 수 — 나머지는 개수로 줄인다. */
  private static final int NAME_LIMIT = 3;

  /**
   * @param names 삭제하는 쪽이 모르는 하위 그룹 이름(트리 순서)
   * @param known 아는 하위를 실어 보냈는지 — 실었으면 「그사이 추가」, 안 실었으면 「하위가 있음」으로 알린다
   */
  public UserGroupSubtreeChangedException(List<String> names, boolean known) {
    super((known ? "그사이 하위 그룹이 추가되어 삭제하지 않았습니다: " : "하위 그룹이 있어 삭제하지 않았습니다: ") + summarize(names));
  }

  /** 이름을 3개까지 잇고 넘는 만큼은 「외 N개」로 줄인다. */
  private static String summarize(List<String> names) {
    String shown = String.join(", ", names.subList(0, Math.min(names.size(), NAME_LIMIT)));
    return names.size() > NAME_LIMIT ? shown + " 외 " + (names.size() - NAME_LIMIT) + "개" : shown;
  }

  /** 응답 상태 — 항상 409. */
  @Override
  public HttpStatus status() {
    return HttpStatus.CONFLICT;
  }

  /** 응답 {@code errors} — 사유 코드 하나. */
  @Override
  public Map<String, String> errors() {
    return Map.of("code", CODE);
  }
}
