package com.workplace.issue.workflow;

import static com.workplace.issue.workflow.RunModels.byRole;
import static com.workplace.issue.workflow.RunModels.end;
import static com.workplace.issue.workflow.RunModels.out;
import static com.workplace.issue.workflow.RunModels.role;
import static com.workplace.issue.workflow.RunModels.start;
import static com.workplace.issue.workflow.RunModels.task;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.workflow.domain.ActiveMember;
import com.workplace.issue.workflow.domain.StartOverlap;
import com.workplace.issue.workflow.domain.StartOverlap.Overlap;
import com.workplace.issue.workflow.domain.WorkflowAssignments;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.Condition;
import com.workplace.issue.workflow.domain.WorkflowModel.Trigger;
import com.workplace.issue.workflow.domain.WorkflowModel.TriggerKind;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** 두 정의의 시작 겹침 판정(트리거 종류·거르기·시작 단계)을 DB·Spring 없이 확인한다(WP-2182). */
class StartOverlapTest {

  private static final List<ActiveMember> ACTIVE =
      List.of(new ActiveMember(1L, "kim"), new ActiveMember(2L, "lee"));

  private static Trigger assigned(String role) {
    return new Trigger(TriggerKind.ASSIGNED, role, null, null, null);
  }

  private static Trigger created(String type, String label) {
    return new Trigger(TriggerKind.ISSUE_CREATED, null, type, label, null);
  }

  private static Condition type(String name) {
    return new Condition(null, null, null, null, "a", name);
  }

  private static Condition label(String name) {
    return new Condition(null, null, null, null, "a", null, name, null);
  }

  /** kim 이 dev, lee 가 qa 인 모델 — 시작 단계·트리거를 고른다(triggers=null 이면 키 없음). */
  private static WorkflowModel model(List<Condition> startLines, List<Trigger> triggers) {
    WorkflowModel base =
        RunModels.model(
            List.of(role("dev", "kim"), role("qa", "lee")),
            startLines,
            start("start"),
            task("a", "dev", out("go", "z", null)),
            end("z"));
    return new WorkflowModel(
        base.schema(),
        base.name(),
        base.roles(),
        base.shared(),
        base.nodes(),
        base.start(),
        null,
        triggers);
  }

  private static Optional<Overlap> find(WorkflowModel mine, WorkflowModel other) {
    // 각 모델의 memberUsernames 로 만든 자기 지정표를 쓴다(다른 워크플로우도 자기 표로 푼다, WP-2230).
    return StartOverlap.find(
        mine,
        RunModels.assignmentsFrom(mine, ACTIVE),
        List.of(new StartOverlap.Other("다른", other, RunModels.assignmentsFrom(other, ACTIVE))),
        ACTIVE);
  }

  @Test
  @DisplayName("담당 지정 — 같은 사람이 시작 역할에 있으면 겹친다")
  void assigned_samePerson_overlaps() {
    WorkflowModel a = model(List.of(byRole("dev", "a")), null);
    WorkflowModel b = model(List.of(byRole("dev", "a")), List.of(assigned(null)));
    Optional<Overlap> o = find(a, b);
    assertThat(o).isPresent();
    assertThat(o.get().otherName()).isEqualTo("다른");
    assertThat(o.get().personName()).isEqualTo("kim");
    assertThat(o.get().triggerText()).isEqualTo("담당 지정");
  }

  @Test
  @DisplayName("다른 정의는 자기 지정표로 푼다 — 내 표로 풀면 겹칠 사람이 다른 정의의 표로는 안 겹친다(WP-2230)")
  void otherDefinition_resolvedWithItsOwnAssignments() {
    WorkflowModel a = model(List.of(byRole("dev", "a")), null);
    WorkflowModel b = model(List.of(byRole("dev", "a")), List.of(assigned(null)));
    WorkflowAssignments mine = RunModels.assignmentsFrom(a, ACTIVE); // dev = kim
    // 다른 정의의 dev 는 lee 한 명이라 kim 과 겹치지 않는다. 내 표를 둘 다에 쓰면 kim 으로 잘못 겹친다.
    WorkflowAssignments others =
        new WorkflowAssignments(Map.of("dev", Set.of(2L), "qa", Set.of(2L)), Map.of());

    Optional<Overlap> o =
        StartOverlap.find(a, mine, List.of(new StartOverlap.Other("다른", b, others)), ACTIVE);
    assertThat(o).isEmpty();

    // 다른 정의의 dev 가 kim 이면 그 표로 겹친다.
    WorkflowAssignments sameKim =
        new WorkflowAssignments(Map.of("dev", Set.of(1L), "qa", Set.of(2L)), Map.of());
    Optional<Overlap> hit =
        StartOverlap.find(a, mine, List.of(new StartOverlap.Other("다른", b, sameKim)), ACTIVE);
    assertThat(hit).isPresent();
    assertThat(hit.get().personName()).isEqualTo("kim");
  }

  @Test
  @DisplayName("담당 지정 — 시작 역할이 달라 사람이 안 겹치면 겹치지 않는다")
  void assigned_differentPeople_noOverlap() {
    WorkflowModel a = model(List.of(byRole("dev", "a")), null);
    WorkflowModel b = model(List.of(byRole("qa", "a")), null);
    assertThat(find(a, b)).isEmpty();
  }

  @Test
  @DisplayName("담당 지정 — 담당 역할 거르기가 서로 겹치지 않으면 겹치지 않는다")
  void assigned_roleFilterDisjoint_noOverlap() {
    List<Condition> both = List.of(byRole("dev", "a"), byRole("qa", "a"));
    WorkflowModel a = model(both, List.of(assigned("dev")));
    WorkflowModel b = model(both, List.of(assigned("qa")));
    assertThat(find(a, b)).isEmpty();
  }

  @Test
  @DisplayName("담당 지정 — 거르기가 겹치면 문구에 담당 역할을 적는다")
  void assigned_roleFilterSame_overlapsWithRoleText() {
    List<Condition> both = List.of(byRole("dev", "a"), byRole("qa", "a"));
    WorkflowModel a = model(both, List.of(assigned("dev")));
    WorkflowModel b = model(both, List.of(assigned(null)));
    Optional<Overlap> o = find(a, b);
    assertThat(o).isPresent();
    assertThat(o.get().personName()).isEqualTo("kim");
    assertThat(o.get().triggerText()).isEqualTo("담당 지정 · dev");
  }

  @Test
  @DisplayName("이슈 생성 — 한쪽이 유형을 생략(전체)하면 버그와 겹친다")
  void issueCreated_allVsBug_overlaps() {
    WorkflowModel a = model(List.of(type("버그")), List.of(created(null, null)));
    WorkflowModel b = model(List.of(type("버그")), List.of(created("버그", null)));
    Optional<Overlap> o = find(a, b);
    assertThat(o).isPresent();
    assertThat(o.get().triggerText()).isEqualTo("이슈 생성 · 버그");
  }

  @Test
  @DisplayName("이슈 생성 — 시작 단계 유형 줄을 저장 코드(BUG)와 화면 이름(버그)으로 섞어 적어도 겹친다(WP-2182 리뷰 후속)")
  void issueCreated_typeLineCodeVsLabel_overlaps() {
    WorkflowModel a = model(List.of(type("BUG")), List.of(created(null, null)));
    WorkflowModel b = model(List.of(type("버그")), List.of(created(null, null)));
    assertThat(find(a, b)).isPresent();
  }

  @Test
  @DisplayName("이슈 생성 — 트리거 유형 거르기를 저장 코드(bug)와 화면 이름(버그)으로 섞어 적어도 겹친다(WP-2182 리뷰 후속)")
  void issueCreated_triggerTypeCodeVsLabel_overlaps() {
    WorkflowModel a = model(List.of(byRole("dev", "a")), List.of(created("bug", null)));
    WorkflowModel b = model(List.of(byRole("dev", "a")), List.of(created("버그", null)));
    assertThat(find(a, b)).isPresent();
  }

  @Test
  @DisplayName("이슈 생성 · 버그 트리거 vs 작업 유형 줄만 있는 정의 — 함께 시작할 수 없어 겹치지 않는다(WP-2182 리뷰 후속)")
  void issueCreated_bugTriggerVsOtherTypeLine_noOverlap() {
    WorkflowModel a = model(List.of(byRole("dev", "a")), List.of(created("버그", null)));
    WorkflowModel b = model(List.of(type("작업")), List.of(created(null, null)));
    assertThat(find(a, b)).isEmpty();
    assertThat(find(b, a)).isEmpty();
  }

  @Test
  @DisplayName("이슈 생성 · 버그 트리거 vs 같은 유형(BUG) 줄 — 유형이 고정돼도 맞으면 겹친다(WP-2182 리뷰 후속)")
  void issueCreated_bugTriggerVsSameTypeLine_overlaps() {
    WorkflowModel a = model(List.of(byRole("dev", "a")), List.of(created("버그", null)));
    WorkflowModel b = model(List.of(type("BUG")), List.of(created(null, null)));
    assertThat(find(a, b)).isPresent();
  }

  @Test
  @DisplayName("이슈 생성 — 유형 거르기가 다르면 겹치지 않는다")
  void issueCreated_bugVsTask_noOverlap() {
    WorkflowModel a = model(List.of(byRole("dev", "a")), List.of(created("버그", null)));
    WorkflowModel b = model(List.of(byRole("dev", "a")), List.of(created("작업", null)));
    assertThat(find(a, b)).isEmpty();
  }

  @Test
  @DisplayName("이슈 생성 — 유형·라벨이 모두 같으면 문구에 둘 다 적는다(대소문자·공백 무시)")
  void issueCreated_typeAndLabel_text() {
    WorkflowModel a = model(List.of(byRole("dev", "a")), List.of(created("버그", "AI")));
    WorkflowModel b = model(List.of(byRole("dev", "a")), List.of(created(" 버그 ", "ai")));
    assertThat(find(a, b).get().triggerText()).isEqualTo("이슈 생성 · 버그 · AI");
  }

  @Test
  @DisplayName("이슈 생성 — 다른 라벨을 트리거와 시작 조건에 각각 써도 두 라벨이 함께 붙으면 겹친다")
  void issueCreated_differentLabelFiltersAndStartLabels_overlap() {
    WorkflowModel a = model(List.of(label("Queue")), List.of(created(null, "Queue")));
    WorkflowModel b = model(List.of(label("Review")), List.of(created(null, "Review")));

    assertThat(find(a, b)).isPresent();
    assertThat(find(b, a)).isPresent();
  }

  @Test
  @DisplayName("라벨 추가 — 같은 라벨이면 겹친다")
  void labelAdded_sameLabel_overlaps() {
    Trigger t = new Trigger(TriggerKind.LABEL_ADDED, null, null, "AI", null);
    WorkflowModel a = model(List.of(byRole("dev", "a")), List.of(t));
    WorkflowModel b = model(List.of(byRole("dev", "a")), List.of(t));
    Optional<Overlap> o = find(a, b);
    assertThat(o).isPresent();
    assertThat(o.get().triggerText()).isEqualTo("라벨 추가 · AI");
  }

  @Test
  @DisplayName("라벨 추가 — 시작 구성원이 겹쳐도 라벨이 다르면 겹치지 않는다(라벨로 흐름을 나누는 기본 사용, WP-2186 리뷰 후속)")
  void labelAdded_differentLabels_sameStartMembers_noOverlap() {
    Trigger bug = new Trigger(TriggerKind.LABEL_ADDED, null, null, "bug", null);
    Trigger feature = new Trigger(TriggerKind.LABEL_ADDED, null, null, "feature", null);
    WorkflowModel a = model(List.of(byRole("dev", "a")), List.of(bug));
    WorkflowModel b = model(List.of(byRole("dev", "a")), List.of(feature));

    assertThat(find(a, b)).isEmpty();
    assertThat(find(b, a)).isEmpty();
  }

  @Test
  @DisplayName("라벨 추가 — 대소문자·앞뒤 공백만 다른 같은 라벨이면 시작 구성원이 겹쳐 겹친다")
  void labelAdded_sameLabelDifferentCase_overlaps() {
    WorkflowModel a =
        model(
            List.of(byRole("dev", "a")),
            List.of(new Trigger(TriggerKind.LABEL_ADDED, null, null, "Bug", null)));
    WorkflowModel b =
        model(
            List.of(byRole("dev", "a")),
            List.of(new Trigger(TriggerKind.LABEL_ADDED, null, null, " bug ", null)));

    assertThat(find(a, b)).isPresent();
  }

  @Test
  @DisplayName("이슈 생성 — 서로 다른 라벨 거르기라도 시작 구성원이 겹치면 지금처럼 겹친다(생성 때 라벨이 여럿 붙을 수 있다)")
  void issueCreated_differentLabelFilters_sameStartMembers_overlap() {
    WorkflowModel a = model(List.of(byRole("dev", "a")), List.of(created(null, "bug")));
    WorkflowModel b = model(List.of(byRole("dev", "a")), List.of(created(null, "feature")));

    assertThat(find(a, b)).isPresent();
  }

  @Test
  @DisplayName("상태 변경 — 상태가 다르면 겹치지 않고 같으면 겹친다")
  void statusChanged_differentStatus_noOverlap() {
    Trigger todo = new Trigger(TriggerKind.STATUS_CHANGED, null, null, null, "할 일");
    Trigger doing = new Trigger(TriggerKind.STATUS_CHANGED, null, null, null, "진행 중");
    WorkflowModel a = model(List.of(byRole("dev", "a")), List.of(todo));
    assertThat(find(a, model(List.of(byRole("dev", "a")), List.of(doing)))).isEmpty();
    Optional<Overlap> o =
        find(
            model(List.of(byRole("dev", "a")), List.of(doing)),
            model(List.of(byRole("dev", "a")), List.of(doing)));
    assertThat(o.get().triggerText()).isEqualTo("상태 변경 · 진행 중");
  }

  @Test
  @DisplayName("수동 시작만 있는 정의는 겹치지 않는다")
  void manualOnly_neverOverlaps() {
    Trigger manual = new Trigger(TriggerKind.MANUAL, null, null, null, null);
    WorkflowModel a = model(List.of(byRole("dev", "a")), List.of(manual));
    WorkflowModel b = model(List.of(byRole("dev", "a")), List.of(manual));
    assertThat(find(a, b)).isEmpty();
  }

  @Test
  @DisplayName("같은 트리거라도 두 정의의 시작 단계가 모두 유형 줄이고 유형이 다르면 겹치지 않는다")
  void startSteps_disjointTypes_noOverlap() {
    WorkflowModel a = model(List.of(type("버그")), List.of(created(null, null)));
    WorkflowModel b = model(List.of(type("작업")), List.of(created(null, null)));
    assertThat(find(a, b)).isEmpty();
  }

  @Test
  @DisplayName("같은 이슈에 서로 다른 시작 라벨이 붙을 수 있어 이슈 생성으로 겹친다")
  void startSteps_differentLabels_overlap() {
    List<Trigger> triggers = List.of(created(null, null));
    WorkflowModel a = model(List.of(label("AI Queue")), triggers);
    WorkflowModel b = model(List.of(label("AI Review")), triggers);

    assertThat(find(a, b)).isPresent();
  }

  @Test
  @DisplayName("이슈에 라벨이 붙고 담당이 역할에 속하면 시작 조건이 함께 맞는다")
  void startSteps_labelAndRole_overlap() {
    List<Trigger> triggers = List.of(created(null, null));
    WorkflowModel a = model(List.of(label("AI Queue")), triggers);
    WorkflowModel b = model(List.of(byRole("dev", "a")), triggers);

    assertThat(find(a, b)).isPresent();
    assertThat(find(b, a)).isPresent();
  }

  @Test
  @DisplayName("이슈 라벨과 유형은 같은 이슈의 시작 조건으로 함께 맞는다")
  void startSteps_labelAndType_overlap() {
    List<Trigger> triggers = List.of(created(null, null));
    WorkflowModel a = model(List.of(label("AI Queue")), triggers);
    WorkflowModel b = model(List.of(type("버그")), triggers);

    assertThat(find(a, b)).isPresent();
    assertThat(find(b, a)).isPresent();
  }

  @Test
  @DisplayName("트리거가 없으면(빈 목록) 겹치지 않는다")
  void noTriggers_neverOverlaps() {
    WorkflowModel a = model(List.of(byRole("dev", "a")), List.of());
    WorkflowModel b = model(List.of(byRole("dev", "a")), null);
    assertThat(find(a, b)).isEmpty();
    assertThat(find(b, a)).isEmpty();
  }
}
