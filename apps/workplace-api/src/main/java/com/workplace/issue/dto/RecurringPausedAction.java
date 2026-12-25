package com.workplace.issue.dto;

import java.util.List;
import java.util.Map;

/**
 * 반복 작업의 테스트 실행(「지금 실행」, WP-1313)이 실행하지 않고 멈춘 되돌릴 수 없는 쓰기 하나 — 메일 보내기·일정 만들기 같은 도구 호출이다.
 *
 * <p>ai-agent 가 도구 래퍼에서 기록해(모델이 쓴 글이 아니다) 결과 보고로 보내면, API 는 테스트 질문과 함께 그대로 보관했다가 사람이 답하면 이어 처리 이벤트에
 * 「허락된 쓰기」로 돌려준다. 이어 처리는 이 목록의 도구만(하나당 한 번) 실제로 실행할 수 있다. 지우기(일정·연락처·사용자 그룹)는 인자의 대상까지 대조하므로, 인자를 뺀
 * 허락으로는 지우지 않고 다시 묻는다(WP-3602). API 는 내용을 해석하지 않는다.
 *
 * <p>도구 이름이 {@code no_permit} 인 항목은 허락 없음 표지다(WP-3613). 막힌 실행이 멈춘 쓰기 없이 물을 때 실리며, 아무것도 허락하지 않고 이어
 * 처리를 계속 막는다.
 *
 * <p>정기 회차나 맡긴 사람의 직접 실행처럼 쓰기를 멈추지 않는 뒤 실행을 보낼 때도, API 가 앞선 「지금 실행」 질문의 목록을 이 표지로 바꾼다({@link
 * #revoked}, WP-3622). 이때만 표지에 인자가 있다.
 *
 * @param tool 도구 이름(예: send_mail)
 * @param args 모델이 넘긴 인자 — 이어 처리 지시문이 같은 쓰기를 다시 하도록 보여 주고, ai-agent 가 지우기의 허락을 대조할 때 쓴다. 목록이 너무 크면
 *     API 가 긴 인자부터 빼고 보관한다
 */
public record RecurringPausedAction(String tool, Map<String, Object> args) {

  /** 아무것도 허락하지 않는 표지의 도구 이름(WP-3613) — ai-agent 와의 약속이라 바꾸지 않는다. */
  private static final String NO_PERMIT = "no_permit";

  /** 허락을 거둔 표지가 거둔 쓰기 목록을 싣는 인자(WP-3622) — ai-agent 와의 약속이라 바꾸지 않는다. */
  private static final String REVOKED = "revoked";

  /**
   * 뒤 실행 때문에 허락을 거뒀다는 표지(WP-3622) — 거둔 쓰기를 확인용으로 싣는다(허락이 아니다). ai-agent 는 이것으로 이미 한 일인지 먼저 확인하고 다시
   * 묻는 까닭을 적으며, 멈춘 쓰기가 있던 질문인지도 가린다(없던 질문이면 목록이 빈다).
   *
   * @param before 거두기 전 목록
   */
  public static RecurringPausedAction revoked(List<RecurringPausedAction> before) {
    return new RecurringPausedAction(
        NO_PERMIT,
        Map.of(REVOKED, before.stream().filter(a -> !NO_PERMIT.equals(a.tool())).toList()));
  }

  /** 뒤 실행 때문에 허락을 거뒀다는 표지인가. 이름을 is·get 으로 시작하지 않는다 — JSON 항목으로 저장되지 않게. */
  public boolean marksRevoked() {
    return NO_PERMIT.equals(tool) && args != null && args.containsKey(REVOKED);
  }
}
