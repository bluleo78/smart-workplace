package com.workplace.issue.workflow.domain;

import com.workplace.global.util.Texts;

/**
 * 워크플로우가 노드를 넘겨 AI 에게 일을 맡길 때 작업 행(agent_work.note)에 남기는 「넘어온 경로」 문구(WP-2711). DB·Spring 없는 순수 함수.
 *
 * <p>왜: 넘겨받은 AI 의 작업 행은 「작업 예정」에 빈 「최근 보고」뿐이라, 앞 노드가 끝나 넘어온 일인지 처음 맡은 일인지 사람이 알 수 없었다. 노드 이름·결과 이름은
 * 정의에서만 가져오므로 여기에는 특정 노드 이름을 박지 않는다.
 */
public final class WorkflowHandoffNote {

  /** agent_work.note 칼럼 길이(VARCHAR(120)). */
  static final int MAX_LENGTH = 120;

  private WorkflowHandoffNote() {}

  /**
   * 「앞 노드(결과) → 지금 노드」 문구를 만든다. 앞 노드와 결과가 둘 다 있으면 {@code from(outcome) → to}, 앞 노드만 있으면 {@code from
   * → to}, 앞 노드를 모르면 {@code → to}. 공백뿐인 값은 빈 값으로 본다. 120자(code point)를 넘으면 앞 119자 + 「…」 로 자른다.
   *
   * @param fromNodeName 떠난 노드 이름(모르면 null)
   * @param outcomeName 떠난 결과 이름(없으면 null)
   * @param toNodeName 지금 머무는 노드 이름(없거나 공백뿐이면 문구를 만들지 않고 null 을 돌려준다)
   * @return 문구, 지금 노드 이름이 없으면 null
   */
  public static String of(String fromNodeName, String outcomeName, String toNodeName) {
    String from = Texts.stripToNull(fromNodeName);
    String outcome = Texts.stripToNull(outcomeName);
    String to = Texts.stripToNull(toNodeName);
    // 지금 노드 이름이 없으면 「→ 」 만 덩그러니 남는 note 가 되므로 문구를 만들지 않는다(null = note 없음, 이전 동작).
    if (to == null) return null;
    String text;
    if (from == null) {
      // 앞 노드를 모르면 결과 이름만 있어도 뜻이 없어 쓰지 않는다.
      text = "→ " + to;
    } else if (outcome == null) {
      text = from + " → " + to;
    } else {
      text = from + "(" + outcome + ") → " + to;
    }
    // 글자 수는 code point 로 센다 — char 단위로 자르면 이모지 같은 서로게이트 쌍이 반쪽으로 잘려 깨진 글자가 note 에 남는다.
    if (text.codePointCount(0, text.length()) <= MAX_LENGTH) return text;
    return Texts.headCodePoints(text, MAX_LENGTH - 1) + "…";
  }

  /**
   * 앞 노드를 모르는 진입(시작·담당만 바꾼 진입·빈 담당 노드 채우기)의 「→ 지금 노드」 문구 — {@code of(null, null, toNodeName)} 의 이름
   * 붙은 형태다.
   *
   * @param toNodeName 지금 머무는 노드 이름(없거나 공백뿐이면 null 을 돌려준다)
   */
  public static String arrivedAt(String toNodeName) {
    return of(null, null, toNodeName);
  }
}
