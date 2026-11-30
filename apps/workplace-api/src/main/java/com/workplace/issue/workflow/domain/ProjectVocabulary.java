package com.workplace.issue.workflow.domain;

import java.util.Collection;
import java.util.Locale;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * 프로젝트 어휘(WP-2182) — 검사기가 트리거 거르기·시작 단계 유형 조건의 이름이 프로젝트에 있는지 보려고 받는 유형·라벨·상태 이름 집합. YAML 에는 프로젝트의
 * 이름으로 적고 비교는 대소문자·앞뒤 공백을 무시하므로, 담을 때 소문자·trim 으로 정규화해 둔다.
 *
 * <p>{@link #EMPTY} 는 「어휘를 모름 = 이름 검사 안 함」이다(검사기 단독 호출·옛 오버로드). 실제 프로젝트는 유형·상태가 늘 있어 세 집합이 모두 빈 어휘는
 * EMPTY 와 같게 본다.
 *
 * @param types 이슈 유형 이름(시스템 유형은 저장 이름과 화면 이름 둘 다)
 * @param labels 라벨 이름
 * @param statuses 프로젝트 상태 이름
 */
public record ProjectVocabulary(Set<String> types, Set<String> labels, Set<String> statuses) {

  /** 어휘를 모를 때 — 이름 검사를 하지 않는다. */
  public static final ProjectVocabulary EMPTY = new ProjectVocabulary(Set.of(), Set.of(), Set.of());

  /** 받은 이름들을 정규화해 불변 집합으로 담는다(null 집합·항목은 뺀다). */
  public ProjectVocabulary {
    types = normalized(types);
    labels = normalized(labels);
    statuses = normalized(statuses);
  }

  /** 이름 검사를 할 수 있는지 — EMPTY(세 집합이 모두 빔)면 거짓. */
  public boolean known() {
    return !types.isEmpty() || !labels.isEmpty() || !statuses.isEmpty();
  }

  /** 유형 이름이 프로젝트에 있는지(대소문자·앞뒤 공백 무시). */
  public boolean hasType(String name) {
    return name != null && types.contains(norm(name));
  }

  /** 라벨 이름이 프로젝트에 있는지(대소문자·앞뒤 공백 무시). */
  public boolean hasLabel(String name) {
    return name != null && labels.contains(norm(name));
  }

  /** 상태 이름이 프로젝트에 있는지(대소문자·앞뒤 공백 무시). */
  public boolean hasStatus(String name) {
    return name != null && statuses.contains(norm(name));
  }

  /** 비교 열쇠 — 앞뒤 공백을 없애고 소문자로. 트리거 고르기도 같은 열쇠로 이름을 견준다(WP-2182). */
  public static String norm(String s) {
    return s.strip().toLowerCase(Locale.ROOT);
  }

  /** 이름들을 비교 열쇠 집합으로(null 집합·null·빈 이름은 뺀다) — 트리거 고르기도 같은 규칙으로 담는다(WP-2182). */
  public static Set<String> normalized(Collection<String> names) {
    if (names == null) {
      return Set.of();
    }
    return names.stream()
        .filter(n -> n != null && !n.isBlank())
        .map(ProjectVocabulary::norm)
        .collect(Collectors.toUnmodifiableSet());
  }
}
