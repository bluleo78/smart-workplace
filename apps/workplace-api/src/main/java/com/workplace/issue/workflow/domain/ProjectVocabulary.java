package com.workplace.issue.workflow.domain;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * 프로젝트 어휘(WP-2182) — 검사기가 트리거 거르기·시작 단계 유형·라벨 조건의 이름이 프로젝트에 있는지 보려고 받는 유형·라벨·상태 이름 집합. YAML 에는
 * 프로젝트의 이름으로 적고 비교는 대소문자·앞뒤 공백을 무시하므로, 담을 때 소문자로 바꾸고 앞뒤 공백을 잘라 둔다.
 *
 * <p>{@link #EMPTY} 는 「어휘를 모름 = 이름 검사 안 함」이다(검사기 단독 호출·옛 오버로드). 실제 프로젝트는 유형·상태가 늘 있어 세 집합이 모두 빈 어휘는
 * EMPTY 와 같게 본다.
 *
 * @param types 이슈 유형 이름(시스템 유형은 저장 이름과 화면 이름 둘 다)
 *     <p>라벨 표 둘(이름 → ID 목록, ID → 이름)은 원래 라벨 이름 표에서 {@link #of} 가 한 번 훑어 함께 만든다. 정식 생성자는 이미 만든 표를
 *     그대로 받는다 — 원래 이름 표로 만들 때는 {@link #of} 를 쓴다.
 * @param labelIds 정규화한 라벨 이름 → 그 이름의 프로젝트 라벨 ID 목록
 * @param statuses 프로젝트 상태 이름
 * @param labelNames 라벨 ID → 지금 이름(정규화 전 원래 글, 앞뒤 공백만 자름) — 게시한 라벨 ID 가 아직 있는데 이름만 바뀐 경우를 알아보고 경고
 *     문구에 지금 이름을 보이려고 둔다(WP-2186 리뷰 후속)
 */
public record ProjectVocabulary(
    Set<String> types,
    Map<String, List<Long>> labelIds,
    Set<String> statuses,
    Map<Long, String> labelNames) {

  /** 어휘를 모를 때 — 이름 검사를 하지 않는다. */
  public static final ProjectVocabulary EMPTY = of(Set.of(), Map.of(), Set.of());

  /** 유형과 상태 이름을 정규화하고 라벨 표는 받은 그대로 불변으로 담는다. null 은 빈 값으로 본다. */
  public ProjectVocabulary {
    types = normalized(types);
    labelIds = labelIds == null ? Map.of() : Map.copyOf(labelIds);
    statuses = normalized(statuses);
    labelNames = labelNames == null ? Map.of() : Map.copyOf(labelNames);
  }

  /**
   * 원래 라벨 이름 표(이름 → ID 목록)로 어휘를 만든다 — 어휘 조회·시험이 쓰는 꼴. 라벨 표 둘은 {@link #labelTables} 가 같은 거르기로 한 번에
   * 만든다.
   */
  public static ProjectVocabulary of(
      Collection<String> types, Map<String, List<Long>> rawLabelIds, Collection<String> statuses) {
    LabelTables tables = labelTables(rawLabelIds);
    return new ProjectVocabulary(
        normalized(types), tables.ids(), normalized(statuses), tables.names());
  }

  /** 이름 검사를 할 수 있는지 — EMPTY(세 집합이 모두 빔)면 거짓. */
  public boolean known() {
    return !types.isEmpty() || !labelIds.isEmpty() || !statuses.isEmpty();
  }

  /** 유형 이름이 프로젝트에 있는지(대소문자·앞뒤 공백 무시). */
  public boolean hasType(String name) {
    return name != null && types.contains(norm(name));
  }

  /** 라벨 이름이 프로젝트에 있는지(대소문자·앞뒤 공백 무시). 빈 ID 목록은 담지 않으므로 목록이 있으면 라벨이 있다. */
  public boolean hasLabel(String name) {
    return name != null && !ids(name).isEmpty();
  }

  /** 이름으로 새 참조를 연결할 때는 현재 라벨이 정확히 하나여야 한다. */
  public Long labelId(String name) {
    List<Long> ids = ids(name);
    return ids.size() == 1 ? ids.getFirst() : null;
  }

  /** 이름이 같은 라벨이 더 생겨도, 게시본이 가리킨 ID 와 이름이 모두 남아 있으면 유효하다. */
  public boolean hasLabel(String name, Long id) {
    return id != null && ids(name).contains(id);
  }

  /**
   * 라벨 ID 의 지금 이름 — 프로젝트에 그 ID 의 라벨이 없으면(지워졌으면) null. 게시한 시작 라벨이 이름만 바뀌었는지 볼 때 쓴다(WP-2186 리뷰 후속).
   */
  public String labelName(Long id) {
    return id == null ? null : labelNames.get(id);
  }

  /** 그 ID 의 라벨이 프로젝트에 아직 있는지(이름과 무관) — 게시한 시작 라벨 연결을 지킬지 정할 때 쓴다(WP-2186 리뷰 후속). */
  public boolean hasLabelId(Long id) {
    return id != null && labelNames.containsKey(id);
  }

  /** 이름(정규화 전)의 프로젝트 라벨 ID 목록 — 없으면 빈 목록. 라벨 조회 세 곳이 같은 열쇠로 찾게 한 곳에 둔다. */
  private List<Long> ids(String name) {
    return labelIds.getOrDefault(norm(name), List.of());
  }

  /** 상태 이름이 프로젝트에 있는지(대소문자·앞뒤 공백 무시). */
  public boolean hasStatus(String name) {
    return name != null && statuses.contains(norm(name));
  }

  /** 비교 열쇠 — 앞뒤 공백을 없애고 소문자로. 트리거 고르기도 같은 열쇠로 이름을 견준다(WP-2182). */
  public static String norm(String s) {
    return s.strip().toLowerCase(Locale.ROOT);
  }

  /** 라벨 표 둘 — 정규화한 이름 → ID 목록, ID → 지금 이름. */
  private record LabelTables(Map<String, List<Long>> ids, Map<Long, String> names) {}

  /**
   * 원래 라벨 이름 표를 한 번 훑어 라벨 표 둘을 함께 만든다. 이름 → ID 목록은 비교 열쇠로 바꿔 담고, 정규화 뒤 같아지는 키는 ID 목록을 합친다(공백·대소문자만
   * 다른 두 라벨은 같은 이름이라 새 연결이 모호해야 한다). ID → 이름은 정규화 전 원래 글(앞뒤 공백만 자름)을 담는다 — 정규화 뒤에는 소문자라 경고 문구에 보일
   * 지금 이름을 잃는다. 두 표 모두 null 맵·null·빈 키·null 목록·null ID 를 빼고, 같은 ID 는 처음 자리만 남긴다.
   *
   * <p>왜: 정규화는 여기 한 곳에서만 한다 — 호출자(어휘 조회)는 원래 라벨 이름 그대로 넘기고, 정규화하지 않은 키로도 hasLabel·labelId 가 찾게 한다.
   * 두 표를 한 순회로 만들어 거르기 규칙이 갈라지지 않게 한다.
   */
  private static LabelTables labelTables(Map<String, List<Long>> raw) {
    if (raw == null) {
      return new LabelTables(Map.of(), Map.of());
    }
    Map<String, Set<Long>> merged = new LinkedHashMap<>();
    Map<Long, String> names = new LinkedHashMap<>();
    raw.forEach(
        (name, ids) -> {
          if (name == null || name.isBlank() || ids == null) {
            return;
          }
          for (Long id : ids) {
            if (id != null) {
              merged.computeIfAbsent(norm(name), k -> new LinkedHashSet<>()).add(id);
              names.putIfAbsent(id, name.strip());
            }
          }
        });
    Map<String, List<Long>> idsByName =
        merged.entrySet().stream()
            .collect(
                Collectors.toUnmodifiableMap(Map.Entry::getKey, e -> List.copyOf(e.getValue())));
    return new LabelTables(idsByName, Map.copyOf(names));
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
