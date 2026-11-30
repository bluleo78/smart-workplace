package com.workplace.issue.workflow;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.workflow.domain.ProjectVocabulary;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** 프로젝트 어휘 생성자가 null·정규화 안 된 라벨 키를 받아도 안전하게 담는지 확인한다(WP-2186 리뷰). */
class ProjectVocabularyTest {

  @Test
  @DisplayName("null 집합·맵은 빈 값으로 담아 EMPTY 와 같게 본다")
  void nullInputs_areEmpty() {
    ProjectVocabulary vocab = new ProjectVocabulary(null, null, null);

    assertThat(vocab.known()).isFalse();
    assertThat(vocab.labelIds()).isEmpty();
    assertThat(vocab.hasLabel("bug")).isFalse();
  }

  @Test
  @DisplayName("라벨 키를 정규화하고, 정규화 뒤 같은 키는 ID 목록을 합친다")
  void labelKeys_areNormalizedAndMerged() {
    Map<String, List<Long>> raw = new LinkedHashMap<>();
    raw.put("  Bug ", List.of(1L));
    raw.put("bug", List.of(2L));
    raw.put("Docs", List.of(3L));

    ProjectVocabulary vocab = new ProjectVocabulary(Set.of(), raw, Set.of());

    assertThat(vocab.labelIds()).containsOnlyKeys("bug", "docs");
    assertThat(vocab.labelIds().get("bug")).containsExactlyInAnyOrder(1L, 2L);
    assertThat(vocab.hasLabel("BUG", 1L)).isTrue();
    assertThat(vocab.hasLabel("bug", 2L)).isTrue();
    assertThat(vocab.labelId("Docs")).isEqualTo(3L);
    // 두 라벨이 한 이름이 되면 새 연결은 모호하다.
    assertThat(vocab.labelId("bug")).isNull();
  }

  @Test
  @DisplayName("null·빈 키와 null ID 목록은 건너뛴다")
  void blankKeysAndNullLists_areSkipped() {
    Map<String, List<Long>> raw = new LinkedHashMap<>();
    raw.put(null, List.of(1L));
    raw.put("  ", List.of(2L));
    raw.put("ok", null);
    Set<String> types = new HashSet<>();
    types.add(null);

    ProjectVocabulary vocab = new ProjectVocabulary(types, raw, Set.of());

    assertThat(vocab.labelIds()).isEmpty();
    assertThat(vocab.types()).isEmpty();
  }
}
