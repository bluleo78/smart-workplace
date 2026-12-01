package com.workplace.issue.workflow;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.workflow.domain.ProjectVocabulary;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.Trigger;
import com.workplace.issue.workflow.domain.WorkflowModel.TriggerKind;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** 트리거 라벨을 게시 때 라벨 ID 로 잇는 규칙과 matchesLabel 술어(WP-2225). 순수 단위 테스트. */
class WorkflowModelLabelIdsTest {

  private static ProjectVocabulary vocab(Map<String, List<Long>> labels) {
    return ProjectVocabulary.of(List.of(), labels, List.of());
  }

  private static WorkflowModel model(Trigger... triggers) {
    return new WorkflowModel(
        "genia/workflow@1", "n", null, null, null, null, null, List.of(triggers));
  }

  private static Trigger added(String label, Long id) {
    return new Trigger(TriggerKind.LABEL_ADDED, null, null, label, null, null, id);
  }

  @Test
  @DisplayName("트리거 라벨은 어휘에서 이름이 하나뿐이면 그 ID 로 이어진다")
  void triggerLabel_linkedById() {
    WorkflowModel m = model(added("Queue", null));
    WorkflowModel linked = m.withStartLabelIds(vocab(Map.of("Queue", List.of(5L))), null);
    assertThat(linked.triggers().get(0).labelId()).isEqualTo(5L);
  }

  @Test
  @DisplayName("게시한 라벨이 이름만 바뀌었으면 게시본의 ID 를 유지한다")
  void triggerLabel_renamed_keepsPublishedId() {
    WorkflowModel published = model(added("Queue", 5L));
    WorkflowModel draft = model(added("Queue", null));
    WorkflowModel linked =
        draft.withStartLabelIds(
            vocab(Map.of("Moved", List.of(5L), "Queue", List.of(9L))), published);
    assertThat(linked.triggers().get(0).labelId()).isEqualTo(5L);
  }

  @Test
  @DisplayName("게시한 라벨이 지워졌으면 이름으로 다시 잇는다")
  void triggerLabel_publishedDeleted_relinksByName() {
    WorkflowModel published = model(added("Queue", 5L));
    WorkflowModel draft = model(added("Queue", null));
    WorkflowModel linked = draft.withStartLabelIds(vocab(Map.of("Queue", List.of(9L))), published);
    assertThat(linked.triggers().get(0).labelId()).isEqualTo(9L);
  }

  @Test
  @DisplayName("같은 이름 라벨이 여럿이고 게시본도 없으면 잇지 않는다")
  void triggerLabel_ambiguous_null() {
    WorkflowModel m = model(added("Queue", null));
    WorkflowModel linked =
        m.withStartLabelIds(vocab(Map.of("Queue", List.of(5L), " queue ", List.of(6L))), null);
    assertThat(linked.triggers().get(0).labelId()).isNull();
  }

  @Test
  @DisplayName("라벨 추가·이슈 생성 트리거가 같은 라벨을 쓰면 같은 ID 로 이어진다")
  void sameLabel_bothKinds_linkSameId() {
    WorkflowModel m =
        model(
            added("Queue", null),
            new Trigger(TriggerKind.ISSUE_CREATED, null, null, "Queue", null, null, null));
    WorkflowModel linked = m.withStartLabelIds(vocab(Map.of("Queue", List.of(5L))), null);
    assertThat(linked.triggers()).extracting(Trigger::labelId).containsExactly(5L, 5L);
    assertThat(m.hasLabelFilter()).isTrue();
  }

  @Test
  @DisplayName("라벨 거르기를 쓰지 않는 종류(상태 변경)에 적힌 라벨은 ID 를 잇지 않는다(WP-2225 리뷰)")
  void ignoredLabel_notLinked() {
    Trigger status =
        new Trigger(TriggerKind.STATUS_CHANGED, null, null, "Queue", "Done", null, null);
    WorkflowModel linked =
        model(status).withStartLabelIds(vocab(Map.of("Queue", List.of(5L))), null);
    assertThat(linked.triggers().get(0).labelId()).isNull();
    assertThat(status.usesLabelFilter()).isFalse();
    assertThat(model(status).hasLabelFilter()).isFalse();
  }

  @Test
  @DisplayName("matchesLabel 은 ID 가 있으면 ID 로, 없으면 이름으로 견준다")
  void matchesLabel() {
    Trigger byId = added("Queue", 5L);
    assertThat(byId.matchesLabel(5L, "x")).isTrue();
    assertThat(byId.matchesLabel(9L, "Queue")).isFalse();
    Trigger byName = added("Queue", null);
    assertThat(byName.matchesLabel(9L, " queue ")).isTrue();
    assertThat(added(null, null).matchesLabel(5L, "Queue")).isFalse();
  }
}
