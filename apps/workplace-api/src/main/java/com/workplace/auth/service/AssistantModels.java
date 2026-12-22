package com.workplace.auth.service;

import com.workplace.auth.dto.ModelOption;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.regex.Pattern;

/**
 * anthropic provider 의 정적 모델 목록 — #873 부터는 Anthropic Models API 실시간 조회 실패 시에만 쓰는 폴백. id 는 실시간 조회
 * 응답과 동일한 식별자로 맞춰(haiku 는 dated id) 폴백↔실시간 전환 시 선택값이 어긋나지 않게 한다.
 *
 * <p>WP-3207: 목록 맨 앞에 별칭(opus·sonnet)을 둔다 — 별칭을 저장하면 새 모델이 나와도 마이그레이션 없이 SDK 가 최신으로 푼다.
 */
public final class AssistantModels {

  private AssistantModels() {}

  /** 별칭 한 종류 — 별칭 id·표시명과, 그 계열 실제 모델 id 를 알아보는 패턴(접두 id 는 계열이 아니다). */
  private record Alias(String id, String label, Pattern family) {}

  /** 목록 맨 앞에 붙는 별칭 — opus, sonnet 순. */
  private static final List<Alias> ALIASES =
      List.of(
          new Alias("opus", "Opus(최신)", Pattern.compile("^claude-opus-[0-9]")),
          new Alias("sonnet", "Sonnet(최신)", Pattern.compile("^claude-sonnet-[0-9]")));

  /** 버전이 박힌 Claude 모델 — 별칭 뒤에 이어진다. */
  private static final List<ModelOption> VERSIONED =
      List.of(
          new ModelOption("claude-sonnet-5-6", "Claude Sonnet 5.6"),
          new ModelOption("claude-opus-5-6", "Claude Opus 5.6"),
          new ModelOption("claude-fable-5-2", "Claude Fable 5.2"),
          new ModelOption("claude-haiku-5-5", "Claude Haiku 5.5"),
          new ModelOption("claude-haiku-4-5-20251001", "Claude Haiku 4.5"));

  /** 정적 폴백 목록 — 별칭(opus·sonnet) + 버전 모델. 별칭은 여기서 한 번만 붙여, 폴백을 쓰는 곳마다 감쌀 필요가 없게 한다. */
  public static final List<ModelOption> ANTHROPIC = withAliases(VERSIONED);

  /** 별칭 id(opus·sonnet)면 표시명을 단 옵션(efforts 없음)을 돌려준다 — 저장된 별칭이 목록에 없을 때 같은 이름으로 보이게 한다. */
  public static Optional<ModelOption> aliasOption(String id) {
    return ALIASES.stream()
        .filter(a -> a.id().equals(id))
        .findFirst()
        .map(a -> new ModelOption(a.id(), a.label(), null));
  }

  /**
   * 목록 맨 앞에 별칭(opus·sonnet)을 덧붙인다. 입력에 그 계열(별칭 패턴에 맞는 id)의 모델이 있을 때만 붙인다 — 계열 모델을 못 쓰는 키(예: Haiku 만
   * 가능)에서 별칭을 고르면 실행이 모두 실패하기 때문이다. 별칭의 생각의 깊이(efforts)는 그 계열의 첫 항목(실시간 목록은 최신순)에서 복사한다. 입력에 이미 같은
   * id 가 있으면 그 별칭은 더하지 않는다. 정적 폴백은 두 계열을 모두 담으므로 항상 두 별칭이 붙는다.
   */
  public static List<ModelOption> withAliases(List<ModelOption> models) {
    List<ModelOption> out = new ArrayList<>();
    for (Alias a : ALIASES) {
      if (models.stream().anyMatch(m -> m.id().equals(a.id()))) continue;
      var first = models.stream().filter(m -> a.family().matcher(m.id()).find()).findFirst();
      if (first.isEmpty()) continue;
      out.add(new ModelOption(a.id(), a.label(), first.get().efforts()));
    }
    out.addAll(models);
    return List.copyOf(out);
  }
}
