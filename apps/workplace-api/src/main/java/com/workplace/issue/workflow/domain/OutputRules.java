package com.workplace.issue.workflow.domain;

import com.workplace.global.json.JsonMappers;
import com.workplace.global.util.KoreanParticles;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import com.workplace.issue.workflow.domain.WorkflowModel.Outcome;
import com.workplace.issue.workflow.domain.WorkflowModel.OutputSpec;
import com.workplace.issue.workflow.dto.StorableText;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 이동 출력의 형식 판정(설계 §7 「출력」). DB·Spring 없는 순수 함수.
 *
 * <p>왜: 출력은 context 에 남아 decision 이 읽고 화면에 링크로 보인다. 형식이 틀린 값(javascript: 링크, NaN)이나 저장할 수 없는 글을
 * 처음부터 받지 않는다.
 */
public final class OutputRules {

  /** 출력 JSON 전체 상한(UTF-8 바이트). */
  public static final int MAX_JSON_BYTES = 64 * 1024;

  private OutputRules() {}

  /** 질문 결과인지 — 목적 노드의 returnTo 가 지금 노드면 질문이다. 질문은 required 출력을 묻지 않는다(아니면 개발 중 질문을 못 한다). */
  public static boolean isQuestion(WorkflowModel model, Node from, Outcome outcome) {
    if (from == null || outcome == null || outcome.to() == null) {
      return false;
    }
    Node target = model.nodes().get(outcome.to());
    return target != null && from.key().equals(target.returnTo());
  }

  /**
   * 질문 경로 노드인지 — 질문의 답을 받는 노드(returnTo 가 있는 human_task 이고 결과가 모두 answered). 복구 「노드로 옮기기」가 이 노드로 보낼
   * 때 남길 말을 질문 글로 받는 판정이며 웹 isQuestionPathNode 와 같은 조건이다.
   */
  public static boolean isQuestionPathNode(Node node) {
    return node != null
        && NodeTypes.HUMAN_TASK.equals(node.type())
        && node.returnTo() != null
        && !node.outcomes().isEmpty()
        && node.outcomes().keySet().stream().allMatch(ReservedOutcomes.ANSWERED::equals);
  }

  /**
   * 이 결과로 넘길 때 의견이 꼭 있어야 하는지 — 정의의 requireComment, 또는 질문 결과(WP-3073: 의견이 이슈 챗 질문 글이 되므로 비면 확인자가 답할
   * 질문이 남지 않는다). 서버 이동 판정(MoveRules)과 화면에 내보내는 결과 뷰가 이 한 곳을 같이 써 둘이 어긋나지 않게 한다.
   */
  public static boolean commentRequired(WorkflowModel model, Node from, Outcome outcome) {
    return outcome.requireComment() || isQuestion(model, from, outcome);
  }

  /**
   * 출력 위반 — MISSING(빠진 required) 다음 INVALID(형식·선언 밖·크기) 순서, 각각 한 건에 키를 모은다.
   *
   * @param outputs 요청 출력(null 은 빈 맵). 값이 null 인 키는 보내지 않은 것으로 본다
   */
  public static List<MoveViolation> check(
      WorkflowModel model, Node from, Outcome outcome, Map<String, Object> outputs) {
    Map<String, Object> sent = outputs == null ? Map.of() : outputs;
    List<MoveViolation> violations = new ArrayList<>();
    Set<String> missing = new LinkedHashSet<>();
    Set<String> invalid = new LinkedHashSet<>();

    // 선언 밖·형식 — 선언 밖 키는 저장할 수 있는 글일 때만 되비춘다(깨진 글을 응답에 싣지 않는다).
    for (Map.Entry<String, Object> e : sent.entrySet()) {
      String key = e.getKey();
      if (e.getValue() == null) {
        continue;
      }
      OutputSpec spec = key == null ? null : from.outputs().get(key);
      if (spec == null) {
        if (key != null && StorableText.Validator.isStorable(key)) {
          invalid.add(key);
        } else {
          invalid.add("");
        }
      } else if (!isValid(spec, e.getValue())) {
        invalid.add(key);
      }
    }

    // required — 질문 결과는 묻지 않는다. 빠졌거나 공백이면 MISSING 으로만 알린다(INVALID 와 겹쳐 내지 않는다).
    if (!isQuestion(model, from, outcome)) {
      from.outputs()
          .forEach(
              (key, spec) -> {
                if (spec.required()) {
                  Object v = sent.get(key);
                  if (v == null || (v instanceof String s && s.isBlank())) {
                    missing.add(key);
                    invalid.remove(key);
                  }
                }
              });
    }

    if (!missing.isEmpty()) {
      violations.add(MoveViolation.outputMissing(String.join(",", missing)));
    }
    if (!invalid.isEmpty()) {
      invalid.remove("");
      violations.add(
          MoveViolation.outputInvalid(
              String.join(",", invalid),
              "내놓은 값의 형식이 맞지 않거나 이 단계에 없는 값입니다." + choiceHints(from, invalid)));
    } else if (!sent.isEmpty() && tooLarge(sent)) {
      // 키마다 형식이 맞을 때만 크기를 잰다(형식이 틀린 값은 직렬화할 수 없을 수 있다).
      violations.add(MoveViolation.outputInvalid("", "내놓은 값이 너무 큽니다. 모두 합쳐 64 KiB 까지입니다."));
    }
    return violations;
  }

  /** 출력 JSON 이 상한을 넘는지(직렬화할 수 없으면 넘친 것으로 본다). */
  private static boolean tooLarge(Map<String, Object> sent) {
    try {
      return JsonMappers.JACKSON2.writeValueAsBytes(sent).length > MAX_JSON_BYTES;
    } catch (RuntimeException e) {
      return true;
    }
  }

  /**
   * 틀린 출력 중 선택 출력이 있으면 고를 수 있는 항목을 알리는 문구(WP-2181) — AI·사람이 다시 낼 값을 바로 알게 한다. 없으면 빈 글.
   *
   * @param invalid 형식이 틀린 출력 키(선언 밖 키는 from 에 없어 건너뛴다)
   */
  private static String choiceHints(Node from, Set<String> invalid) {
    StringBuilder hints = new StringBuilder();
    for (String key : invalid) {
      OutputSpec spec = from.outputs().get(key);
      if (spec == null || !"choice".equals(spec.type()) || spec.options() == null) {
        continue;
      }
      String name = WorkflowDisplayNames.output(key, spec.name());
      List<String> quoted = spec.options().stream().map(o -> "「" + o + "」").toList();
      hints
          .append(" 「")
          .append(name)
          .append("」")
          .append(KoreanParticles.topic(name))
          .append(" ")
          .append(String.join("·", quoted))
          .append(" 중 하나여야 합니다.");
    }
    return hints.toString();
  }

  /**
   * 선언한 형식에 맞는지 — string=글, url=host 있는 http(s), number=유한 수, boolean=참/거짓, choice=선택 항목 중 하나인 글.
   * 글은 저장할 수 있어야 한다.
   */
  static boolean isValid(OutputSpec spec, Object value) {
    String type = spec.type();
    if (type == null) {
      return false;
    }
    return switch (type) {
      case "choice" ->
          value instanceof String s && spec.options() != null && spec.options().contains(s);
      case "string" -> value instanceof String s && StorableText.Validator.isStorable(s);
      case "url" ->
          value instanceof String s && StorableText.Validator.isStorable(s) && isHttpUrl(s);
      case "number" -> value instanceof Number n && isFinite(n);
      case "boolean" -> value instanceof Boolean;
      default -> false;
    };
  }

  /** host 있는 http(s) 주소인지. 공백·깨진 주소는 URI 해석에서 걸린다. */
  private static boolean isHttpUrl(String s) {
    try {
      URI uri = new URI(s);
      String scheme = uri.getScheme();
      if (scheme == null) {
        return false;
      }
      String lower = scheme.toLowerCase(Locale.ROOT);
      String host = uri.getHost();
      return (lower.equals("http") || lower.equals("https")) && host != null && !host.isBlank();
    } catch (URISyntaxException e) {
      return false;
    }
  }

  /** 유한한 수인지(NaN·무한 거절). */
  private static boolean isFinite(Number n) {
    if (n instanceof BigDecimal || n instanceof BigInteger) {
      return true;
    }
    if (n instanceof Long || n instanceof Integer || n instanceof Short || n instanceof Byte) {
      return true;
    }
    return Double.isFinite(n.doubleValue());
  }
}
