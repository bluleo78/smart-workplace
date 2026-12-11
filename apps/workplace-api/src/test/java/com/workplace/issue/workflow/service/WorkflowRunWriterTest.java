package com.workplace.issue.workflow.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isA;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.outbound.IssueChangeNotifier;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowAssigneesChanged;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeEntered;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowRunEnded;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowVisitLimitReached;
import com.workplace.issue.service.IssueAssigneeService;
import com.workplace.issue.service.IssueCommentService;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowModel.Node;
import com.workplace.issue.workflow.domain.WorkflowModel.Outcome;
import com.workplace.issue.workflow.domain.WorkflowRouting.Route;
import com.workplace.issue.workflow.domain.WorkflowRouting.Step;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.context.ApplicationEventPublisher;
import tools.jackson.databind.json.JsonMapper;

/**
 * WP-1985 후처리의 실행 이벤트 actor_id 규칙(단위 테스트, Spring 없음) — 자동으로 지난 노드에서 낸 VISIT_LIMIT 은 actor_id 가 null
 * 이고, 알림 이벤트의 행위자는 이동을 일으킨 사람 그대로다.
 *
 * <p>왜 단위 테스트: 게시 검증기가 decision·start 에 maxVisits 를 받지 않아(x-nodeTypes) 게시본으로는 이 경로를 만들 수 없다. 모델을 직접
 * 만들어 후처리 규칙만 확인한다(저장된 모델이 검증을 거치지 않은 경우의 방어).
 */
class WorkflowRunWriterTest {

  private static final long ACTOR = 7L;
  private static final long RUN = 100L;
  private static final long ISSUE = 200L;

  private final WorkflowRunRepository runRepository = mock(WorkflowRunRepository.class);
  private final ApplicationEventPublisher publisher = mock(ApplicationEventPublisher.class);
  private final WorkflowRunWriter writer =
      new WorkflowRunWriter(
          runRepository,
          mock(IssueAssigneeService.class),
          mock(IssueCommentService.class),
          mock(IssueChangeNotifier.class),
          mock(com.workplace.issue.outbound.WorkflowRunChangeNotifier.class),
          publisher,
          JsonMapper.builder().build());

  @BeforeEach
  void tenant() {
    TenantContext.set(1L);
  }

  @AfterEach
  void clear() {
    TenantContext.clear();
  }

  /** maxVisits 가 있는 노드 하나(나머지 칸은 비움). */
  private static Node node(String key, String type, String role, String defaultTo, Integer max) {
    LinkedHashMap<String, Outcome> outcomes = new LinkedHashMap<>();
    if ("human_task".equals(type)) {
      outcomes.put("done", new Outcome("done", "end", null, false, null));
    }
    return new Node(
        key, type, null, role, null, null, null, null, outcomes, null, defaultTo, max, null, null,
        null);
  }

  @Test
  @DisplayName("decision 을 자동으로 지나며 되돌림 한도에 이르면 VISIT_LIMIT 의 actor_id 는 null, 알림 행위자는 이동한 사람")
  void autoPassedDecision_visitLimit_actorNull() {
    LinkedHashMap<String, Node> nodes = new LinkedHashMap<>();
    nodes.put("d", node("d", "decision", null, "t", 1));
    nodes.put("t", node("t", "human_task", "r", null, null));
    nodes.put("end", node("end", "end", null, null, null));
    WorkflowModel model = new WorkflowModel(null, null, null, null, nodes, null, null);
    Instant now = Instant.parse("2026-11-23T00:00:00Z");

    writer.enter(
        new WorkflowRunWriter.Entry(
            RUN,
            ISSUE,
            model,
            List.of(),
            null,
            null,
            new Route(List.of(new Step("d", "t")), "t", false),
            List.of(ACTOR),
            List.of(),
            List.of(),
            List.of(),
            ACTOR,
            now));

    verify(runRepository)
        .insertEvent(eq(RUN), eq(WorkflowRunWriter.VISIT_LIMIT), anyString(), isNull(), eq(now));
    ArgumentCaptor<Object> published = ArgumentCaptor.forClass(Object.class);
    verify(publisher, org.mockito.Mockito.atLeastOnce()).publishEvent(published.capture());
    List<WorkflowVisitLimitReached> limits =
        published.getAllValues().stream()
            .filter(WorkflowVisitLimitReached.class::isInstance)
            .map(WorkflowVisitLimitReached.class::cast)
            .toList();
    assertThat(limits).hasSize(1);
    assertThat(limits.getFirst().nodeKey()).isEqualTo("d");
    assertThat(limits.getFirst().actorId()).isEqualTo(ACTOR);
  }

  @Test
  @DisplayName("사람이 직접 들어간(머무는) 노드의 VISIT_LIMIT 은 요청자를 적는다")
  void stopNode_visitLimit_actorIsRequester() {
    LinkedHashMap<String, Node> nodes = new LinkedHashMap<>();
    nodes.put("t", node("t", "human_task", "r", null, 1));
    nodes.put("end", node("end", "end", null, null, null));
    WorkflowModel model = new WorkflowModel(null, null, null, null, nodes, null, null);
    Instant now = Instant.parse("2026-11-23T00:00:00Z");

    writer.enter(
        new WorkflowRunWriter.Entry(
            RUN,
            ISSUE,
            model,
            List.of(),
            null,
            null,
            new Route(List.of(), "t", false),
            List.of(ACTOR),
            List.of(),
            List.of(),
            List.of(),
            ACTOR,
            now));

    verify(runRepository)
        .insertEvent(eq(RUN), eq(WorkflowRunWriter.VISIT_LIMIT), anyString(), eq(ACTOR), any());
    verify(runRepository, org.mockito.Mockito.never())
        .insertEvent(anyLong(), eq(WorkflowRunWriter.VISIT_LIMIT), anyString(), isNull(), any());
  }

  /** end 노드로 곧장 닿는 입장 구성(테넌트 문맥 유무만 바꿔 재사용). */
  private WorkflowRunWriter.Entry endEntry(Instant now) {
    LinkedHashMap<String, Node> nodes = new LinkedHashMap<>();
    nodes.put("end", node("end", "end", null, null, null));
    WorkflowModel model = new WorkflowModel(null, null, null, null, nodes, null, null);
    return new WorkflowRunWriter.Entry(
        RUN,
        ISSUE,
        model,
        List.of(),
        null,
        null,
        new Route(List.of(), "end", false),
        List.of(),
        List.of(),
        List.of(),
        List.of(),
        ACTOR,
        now);
  }

  @Test
  @DisplayName("테넌트 문맥이 없으면 assigneesChanged·nodeEntered 는 예외 없이 이벤트를 건너뛴다(WP-2427)")
  void withoutTenant_assigneesChangedAndNodeEntered_skipEvents() {
    TenantContext.clear();

    writer.assigneesChanged(ISSUE, List.of(1L), ACTOR);
    writer.nodeEntered(
        RUN, ISSUE, "t", "human_task", List.of(1L), ACTOR, Set.of(), true, true, null);

    verifyNoInteractions(publisher);
  }

  @Test
  @DisplayName("테넌트 문맥이 있으면 assigneesChanged·nodeEntered 는 이벤트를 각 1회 발행한다(WP-2427)")
  void withTenant_assigneesChangedAndNodeEntered_publish() {
    writer.assigneesChanged(ISSUE, List.of(1L), ACTOR);
    writer.nodeEntered(
        RUN, ISSUE, "t", "human_task", List.of(1L), ACTOR, Set.of(), true, true, null);

    verify(publisher).publishEvent(isA(WorkflowAssigneesChanged.class));
    verify(publisher).publishEvent(isA(WorkflowNodeEntered.class));
  }

  @Test
  @DisplayName("테넌트 문맥이 없어도 end 노드 입장은 DB 쓰기를 마치고 RunEnded 만 건너뛴다(WP-2427)")
  void withoutTenant_enterEnd_writesButNoEvent() {
    TenantContext.clear();
    Instant now = Instant.parse("2026-11-23T00:00:00Z");

    writer.enter(endEntry(now));

    verify(runRepository)
        .insertEvent(eq(RUN), eq(WorkflowRunWriter.RUN_COMPLETED), anyString(), any(), eq(now));
    verifyNoInteractions(publisher);
  }

  @Test
  @DisplayName("테넌트 문맥이 있으면 end 노드 입장은 RunEnded 를 1회 발행한다(WP-2427)")
  void withTenant_enterEnd_publishesRunEnded() {
    writer.enter(endEntry(Instant.parse("2026-11-23T00:00:00Z")));

    verify(publisher).publishEvent(isA(WorkflowRunEnded.class));
  }

  @Test
  @DisplayName("테넌트 문맥이 없어도 방문 한도 도달은 VISIT_LIMIT 기록만 하고 이벤트는 건너뛴다(WP-2427)")
  void withoutTenant_visitLimit_recordsButNoEvent() {
    TenantContext.clear();
    LinkedHashMap<String, Node> nodes = new LinkedHashMap<>();
    nodes.put("t", node("t", "human_task", "r", null, 1));
    nodes.put("end", node("end", "end", null, null, null));
    WorkflowModel model = new WorkflowModel(null, null, null, null, nodes, null, null);
    Instant now = Instant.parse("2026-11-23T00:00:00Z");

    writer.enter(
        new WorkflowRunWriter.Entry(
            RUN,
            ISSUE,
            model,
            List.of(),
            null,
            null,
            new Route(List.of(), "t", false),
            List.of(ACTOR),
            List.of(),
            List.of(),
            List.of(),
            ACTOR,
            now));

    verify(runRepository)
        .insertEvent(eq(RUN), eq(WorkflowRunWriter.VISIT_LIMIT), anyString(), eq(ACTOR), any());
    verifyNoInteractions(publisher);
  }

  @Test
  @DisplayName("WP-2711 리뷰 후속: 넘어온 경로의 결과 이름 — 정의 이름, 없으면 예약 결과 기본 이름, 그 밖은 null(영문 키를 드러내지 않는다)")
  void outcomeLabel_usesNameThenReservedNameElseNull() {
    // 정의에 이름이 있으면 그 이름
    assertThat(
            WorkflowRunWriter.outcomeLabel(
                new Outcome("submitted", "review", null, false, "리뷰 요청")))
        .isEqualTo("리뷰 요청");
    // 이름 없는 예약 결과는 한국어 기본 이름 — 「질문(answered) → 작업」처럼 키가 보이지 않게
    assertThat(WorkflowRunWriter.outcomeLabel(new Outcome("answered", "work", null, false, null)))
        .isEqualTo("답변");
    assertThat(WorkflowRunWriter.outcomeLabel(new Outcome("ask", "ask_node", null, false, " ")))
        .isEqualTo("질문");
    // 이름 없는 일반 결과는 null — note 가 괄호 없이 「앞 노드 → 지금 노드」가 된다
    assertThat(WorkflowRunWriter.outcomeLabel(new Outcome("go", "next", null, false, null)))
        .isNull();
  }
}
