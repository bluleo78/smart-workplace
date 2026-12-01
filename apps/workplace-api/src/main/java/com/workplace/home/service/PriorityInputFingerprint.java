package com.workplace.home.service;

import com.workplace.global.util.CapabilityTokens;
import java.util.Comparator;
import java.util.List;

/**
 * 홈 우선순위 분류 입력의 지문(WP-2234) — 이번 회차 입력이 마지막 성공 분류와 같은지 가리는 SHA-256 hex.
 *
 * <p>후보마다 (sourceType, sourceId, title, context, deepLink), 그리고 모델과 비서 id(바꾸면 다시 분류되게)를 넣는다.
 * deepLink 는 AI 입력은 아니지만 저장 행에 함께 남는 값이라 넣는다(WP-2234 리뷰) — 빼면 지문이 같아 건너뛰는 동안 이슈가 다른 프로젝트로 옮겨져도 옛
 * 링크(404)가 최대 6시간 남는다. maxTurns·timeoutMs 는 입력도 저장 값도 아니라 넣지 않는다. 후보는 (sourceType, sourceId) 로 정렬해
 * 수집 순서가 흔들려도 같은 입력이면 같은 지문이 나오게 한다.
 *
 * <p>칸마다 「길이:값」으로 적어 경계를 남긴다 — 구분자만 쓰면 title 「ab」+context 「c」와 title 「a」+context 「bc」처럼 이어붙인 문자열이
 * 같은 서로 다른 입력이 같은 지문이 될 수 있고, 그러면 바뀐 입력을 놓치고 AI 를 건너뛴다.
 */
final class PriorityInputFingerprint {

  /** 정렬 기준 — 같은 (sourceType, sourceId) 는 수집 단계에서 하나뿐이다. */
  private static final Comparator<PriorityCandidate> ORDER =
      Comparator.comparing(
              PriorityCandidate::sourceType, Comparator.nullsFirst(Comparator.naturalOrder()))
          .thenComparing(
              PriorityCandidate::sourceId, Comparator.nullsFirst(Comparator.naturalOrder()));

  private PriorityInputFingerprint() {}

  /**
   * 분류 입력의 지문.
   *
   * @return 64자 소문자 hex(SHA-256)
   */
  static String of(List<PriorityCandidate> items, String model, long assistantAgentId) {
    StringBuilder sb = new StringBuilder();
    field(sb, model);
    field(sb, String.valueOf(assistantAgentId));
    // 후보 수도 남겨 칸 묶음의 경계를 분명히 한다.
    field(sb, String.valueOf(items.size()));
    for (PriorityCandidate c : items.stream().sorted(ORDER).toList()) {
      field(sb, c.sourceType());
      field(sb, c.sourceId());
      field(sb, c.title());
      field(sb, c.context());
      field(sb, c.deepLink());
    }
    // 공용 SHA-256 hex(CapabilityTokens) 를 그대로 쓴다 — 같은 해시 도우미를 또 만들지 않게.
    return CapabilityTokens.sha256Hex(sb.toString());
  }

  /** 한 칸을 「길이:값」으로 적는다. null 은 빈 문자열(길이 0)과 구분되게 「-1:」로 적는다. */
  private static void field(StringBuilder sb, String value) {
    if (value == null) {
      sb.append("-1:");
      return;
    }
    sb.append(value.length()).append(':').append(value);
  }
}
