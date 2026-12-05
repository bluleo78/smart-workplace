package com.workplace.issue.outbound;

import com.workplace.global.ai.SharedAiMemoryReader;
import com.workplace.global.ai.SharedMemories;
import com.workplace.global.dto.UserSummary;
import com.workplace.global.outbound.AiAgentEventClient;
import com.workplace.global.outbound.AiAgentProperties;
import com.workplace.global.outbound.EventEnvelope;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.outbound.IssueDomainEvents.IssueAssignedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueCommentedEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueRecurringRunEvent;
import com.workplace.issue.outbound.IssueDomainEvents.IssueStatusChangedEvent;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeWakeEvent;
import com.workplace.issue.service.IssueRecurrenceRules;
import com.workplace.issue.service.IssueRecurrenceService;
import com.workplace.user.dto.UserKind;
import com.workplace.user.service.ServerAgentResolver;
import java.time.Instant;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * 도메인 이벤트 → ai-agent 발사. AFTER_COMMIT 에서만 동작 — 트랜잭션 롤백 시 발사하지 않는다. 모든 핸들러는 enabled / self-loop / 서버
 * 실행(INTERNAL) AGENT 담당자 필터를 거친 뒤 envelope 을 만들어 client 에 위임한다. 핸들러는 별도 스레드에서 실행되어 ai-agent 다운 시의
 * 재시도 백오프가 도메인 처리(호출 스레드)에 영향을 주지 않는다 — 대부분 @Async("aiAgentEventExecutor") 이고, onIssueRecurringRun
 * 만 동기 리스너가 같은 실행기에 직접 제출한다(실행기 거절을 잡아 그 회차를 바로 실패로 남기려는 것, WP-1812).
 *
 * <p>WP-253: IssueCreatedEvent 는 발사하지 않는다. 담당자를 지정한 생성은 IssueAssignedEvent(added=전원)도 함께 발행되므로 둘 다
 * 발사하면 AI 가 2회 실행된다 — 트리거는 "담당 지정" 하나로 통일. (ai-agent 는 롤링 배포 호환을 위해 issue.created 수신을 유지한다.)
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class IssueEventDispatcher {

  private final AiAgentEventClient client;
  private final AiAgentProperties props;
  private final ServerAgentResolver agentResolver;

  /** WP-386: 이슈 AI 담당자 이벤트에 싣는 공용 메모리 리더(조직 + 이 프로젝트). */
  private final SharedAiMemoryReader sharedReader;

  /**
   * WP-1812: 회차 발사를 직접 제출하는 이벤트 실행기 — 거절(RejectedExecutionException, TaskRejectedException 포함)을
   * 잡으려 @Async 를 쓰지 않는다.
   */
  @Qualifier("aiAgentEventExecutor")
  private final Executor eventExecutor;

  /** 거절된 회차를 실패로 남기는 서비스 — 순환 의존을 피하려 늦게 꺼낸다. */
  private final ObjectProvider<IssueRecurrenceService> recurrenceServiceProvider;

  /**
   * WP-1812 리뷰 후속: 거절된 회차의 실패 기록을 돌리는 전용 실행기. 회차 리스너는 AFTER_COMMIT(커밋 콜백) 안이라 여기서 REQUIRES_NEW 로 두
   * 번째 커넥션을 빌리면 발행 트랜잭션의 커넥션이 아직 반납되지 않은 채 풀을 더 쓴다(global/util/AfterCommit 이 금지한 꼴) — 거절은 풀이 붐빌 때
   * 나므로 커넥션 대기로 스케줄러 스레드가 묶일 수 있다. 그래서 기록은 이 실행기 스레드로 넘겨 커밋 콜백이 바로 끝나게 한다.
   */
  @Qualifier("recurrenceDispatchFailExecutor")
  private final Executor failExecutor;

  /** WP-1986: 워크플로우 노드 깨우기 발사 재료(이슈·담당·사용자 요약)를 읽기 트랜잭션으로 읽는다. */
  private final WorkflowWakeContextReader workflowWakeReader;

  @Async("aiAgentEventExecutor")
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onIssueAssigned(IssueAssignedEvent e) {
    // 깨우지 않는 담당 변경(반복 저장이 비서를 담당에 넣음 — WP-989) 은 회차 이벤트로만 일하므로 issue.assigned 를 보내지 않는다.
    if (!e.wakeAgent()) return;
    Long actingAgentId = actingAgentOrSkip(e.actor(), e.assignees());
    if (actingAgentId == null) return;
    Map<String, Object> p =
        baseFields(
            e.issueId(),
            e.projectKey(),
            e.issueKey(),
            e.title(),
            e.actor(),
            e.assignees(),
            e.occurredAt(),
            actingAgentId);
    p.put("added", e.added().stream().map(IssueEventDispatcher::summary).toList());
    p.put("removed", e.removed().stream().map(IssueEventDispatcher::summary).toList());
    dispatch("issue.assigned", p, e.issueKey());
  }

  /**
   * 워크플로우 노드 깨우기(WP-1986) — 노드 AI 중 서버가 실행할(내부) AI 하나({@link
   * WorkflowWakeContextReader#wokenInternalAgentId})를 실행 주체로 고정해 issue.assigned 를 보낸다. 외부 AI 는
   * ASSIGNED 알림(notify)으로 깨어나므로 여기서는 건너뛴다.
   *
   * <p>담당 지정 발사와 달리 행위자가 AI 여도 보낸다 — 워크플로우 넘김은 원래 AI → AI 이고, 되돌림·방문 한도와 연쇄 한도가 고리를 막는다. 실행 주체도 이슈
   * 담당 중 첫 내부 AI 가 아니라 그 노드의 AI 다. AI 연동이 꺼져 있으면 읽지도 않는다.
   *
   * <p>WP-1994: payload 에 {@code workflow = {runId, nodeKey}} 를 싣는다 — ai-agent 가 이 표지를 보고 이슈 일반 지시
   * 대신 그 노드의 지시(결과 고르기·질문)로 돌게 하는 신호다. 선택 칸이라 ai-agent 가 아직 모르는 옛 버전이어도 무시될 뿐이라 배포 순서와 무관하다. 일반 담당
   * 지정 발사에는 싣지 않는다.
   */
  @Async("aiAgentEventExecutor")
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onWorkflowNodeWake(WorkflowNodeWakeEvent e) {
    if (!props.enabled() || e.agentIds().isEmpty()) return;
    var ctx = workflowWakeReader.read(e).orElse(null);
    if (ctx == null) return;
    // 깨울 내부 AI 하나는 리더가 고른다(규칙: WorkflowWakeContextReader#wokenInternalAgentId). 없으면 보낼 곳이 없다.
    Long agentId = ctx.wokenAgentId();
    if (agentId == null) return;
    Map<String, Object> p =
        baseFields(
            e.issueId(),
            ctx.projectKey(),
            ctx.issueKey(),
            ctx.title(),
            ctx.actor(),
            ctx.assignees(),
            Instant.now(),
            agentId);
    // added = 깨운 내부 AI 하나 + 외부 AI(리더가 깨우지 않은 내부 AI 를 이미 뺐다) — 받은 AI 가 다른 내부 AI 도 깨운 줄 알지 않게.
    p.put("added", ctx.agents().stream().map(IssueEventDispatcher::summary).toList());
    p.put("removed", List.of());
    p.put("workflow", Map.of("runId", e.runId(), "nodeKey", e.nodeKey()));
    dispatch("issue.assigned", p, ctx.issueKey());
  }

  @Async("aiAgentEventExecutor")
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onIssueCommented(IssueCommentedEvent e) {
    // 설정으로만 댓글을 단 비멤버의 댓글은 AI 에게 지시로 보내지 않는다(WP-1495) — 프로젝트 밖 사람이 AI 에게 일을 시키지 못하게.
    if (!e.actorCanWriteContent()) return;
    // 워크플로우 이동의 의견 댓글(WP-1985)은 내부 AI 실행을 띄우지 않는다 — 깨우기는 노드 진입 이벤트(WP-1986)가 맡는다.
    if (!e.wakeAgent()) return;
    Long actingAgentId = actingAgentOrSkip(e.actor(), e.assignees());
    if (actingAgentId == null) return;
    Map<String, Object> p =
        baseFields(
            e.issueId(),
            e.projectKey(),
            e.issueKey(),
            e.title(),
            e.actor(),
            e.assignees(),
            e.occurredAt(),
            actingAgentId);
    p.put("commentId", e.commentId());
    p.put("commentBody", e.commentBody());
    dispatch("issue.commented", p, e.issueKey());
  }

  @Async("aiAgentEventExecutor")
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onIssueStatusChanged(IssueStatusChangedEvent e) {
    // 연동(actorLabel 있음)이 낸 변경은 ai-agent 실행을 시작하지 않는다 — 연동 반영이 AI 를 깨우는 연쇄를 막는다(WP-2367).
    if (e.actorLabel() != null) return;
    // 같은 범주 안 이동(진행 중 → 검토 중)은 발사하지 않는다(WP-807) — ai-agent 는 issue.status_changed 마다 실행을 새로 시작하므로,
    // 범주가 그대로인 이름 이동이 AI 실행을 일으키지 않게 한다. 알림(NotificationDispatcher)은 그대로 발행된다.
    if (java.util.Objects.equals(e.previousStatus(), e.newStatus())) return;
    Long actingAgentId = actingAgentOrSkip(e.actor(), e.assignees());
    if (actingAgentId == null) return;
    Map<String, Object> p =
        baseFields(
            e.issueId(),
            e.projectKey(),
            e.issueKey(),
            e.title(),
            e.actor(),
            e.assignees(),
            e.occurredAt(),
            actingAgentId);
    p.put("previousStatus", e.previousStatus());
    p.put("newStatus", e.newStatus());
    p.put("previousStatusName", e.previousStatusName());
    p.put("newStatusName", e.newStatusName());
    dispatch("issue.status_changed", p, e.issueKey());
  }

  /**
   * 반복 AI 작업 회차(WP-989) — 스케줄러가 고른 회차를 반복에 등록된 비서(actingAgentId)에게 보낸다. 도구는 등록한 사람(ownerUserId)
   * 권한으로 돈다. 담당자 중 첫 INTERNAL 에이전트를 고르는 일반 경로와 달리 실행 AI 는 반복 행이 이미 정했고(스케줄러가 담당 여부를 확인한 뒤 발행),
   * actor 는 반복을 등록한 사람이라 self-loop 판정도 필요 없다. 결과는 ai-agent 가 내부
   * 보고(/internal/issue-recurrence/{issueId}/runs)로 돌려준다.
   */
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onIssueRecurringRun(IssueRecurringRunEvent e) {
    if (!props.enabled()) return;
    // WP-1812: @Async 대신 실행기에 직접 제출한다 — @Async 는 큐가 가득 차 거절돼도 발행 스레드에 예외만 던지고 회차가 조용히 사라져 40분 뒤
    // 「결과를 받지 못했습니다」로만 드러났다. 직접 제출하면 거절을 잡아 그 회차를 바로 실패 사유와 함께 남길 수 있다(테넌트는 실행기 데코레이터가 전파한다).
    try {
      eventExecutor.execute(() -> dispatchRecurringRun(e));
    } catch (RejectedExecutionException rejected) {
      log.warn(
          "[outbound] 반복 회차 발사가 실행기에 거절됨 issueId={} runId={}", e.issueId(), e.runId(), rejected);
      failRejectedRun(e);
    }
  }

  /**
   * 거절된 회차의 실패 기록을 전용 실행기({@link #failExecutor})로 넘긴다 — 커밋 콜백 안에서 DB 를 쓰지 않으려는 것이다(WP-1812 리뷰 후속).
   * 그 실행기마저 거절하거나 기록이 실패하면 로그만 — 결과 대기 시간 초과(40분)가 그 회차를 정리한다.
   */
  private void failRejectedRun(IssueRecurringRunEvent e) {
    try {
      failExecutor.execute(() -> recordRejectedRun(e));
    } catch (RuntimeException rejected) {
      // 거절(RejectedExecutionException)뿐 아니라 종료 중 실행기의 다른 예외도 리스너 밖으로 내보내지 않는다.
      log.warn(
          "[outbound] 거절된 반복 회차의 실패 기록마저 실행기에 거절됨 — 결과 대기 시간 초과가 정리 issueId={} runId={}",
          e.issueId(),
          e.runId(),
          rejected);
    }
  }

  /** 실패 기록 실행기 스레드에서 거절된 회차를 실패로 남긴다(새 트랜잭션). 예외는 로그로 삼킨다 — 스레드 미처리 예외로 사라지지 않게. */
  private void recordRejectedRun(IssueRecurringRunEvent e) {
    try {
      recurrenceServiceProvider
          .getObject()
          .failDispatch(e.issueId(), e.runId(), IssueRecurrenceService.DISPATCH_REJECTED);
    } catch (RuntimeException ex) {
      log.warn("[outbound] 거절된 반복 회차를 실패로 남기지 못함 issueId={} runId={}", e.issueId(), e.runId(), ex);
    }
  }

  /**
   * 실행기 스레드에서 도는 회차 페이로드 구성과 발사. 실행기에 직접 넣은 본문이라 @Async 처럼 예외를 대신 로그로 남겨 주지 않는다 — 여기서 잡아 경고로 남기고
   * 삼킨다(스레드 미처리 예외로 사라지지 않게).
   */
  private void dispatchRecurringRun(IssueRecurringRunEvent e) {
    try {
      doDispatchRecurringRun(e);
    } catch (RuntimeException ex) {
      log.warn("[outbound] 반복 회차 발사 실패 issueId={} runId={}", e.issueId(), e.runId(), ex);
    }
  }

  private void doDispatchRecurringRun(IssueRecurringRunEvent e) {
    Map<String, Object> p =
        baseFields(
            e.issueId(),
            e.projectKey(),
            e.issueKey(),
            e.title(),
            e.actor(),
            e.assignees(),
            e.occurredAt(),
            e.actingAgentId());
    // 회차의 도구는 등록한 사람(소유자) 권한으로 돈다 — ai-agent 가 이 id 로 대행하고, 결과 글만 AI(actingAgentId) 이름으로 남긴다.
    p.put("ownerUserId", e.ownerUserId());
    // 대행 호출의 테넌트(X-On-Behalf-Of-Tenant) — 소유자가 여러 워크스페이스에 속해도 이 테넌트로만 읽게 한다. 이 핸들러 스레드는 발행
    // 스레드의 테넌트를 전파받는다(WP-417).
    p.put("tenantId", TenantContext.get());
    p.put("runId", e.runId());
    // 회차 시각은 KST 오프셋을 붙인 ISO 로 — AI 지시문이 그대로 한국 시각으로 읽는다.
    p.put("runAt", e.runAt().atZone(IssueRecurrenceRules.KST).toOffsetDateTime().toString());
    // 이어 처리(WP-1312)는 회차 번호가 없다 — 키를 빼야 ai-agent 스키마(round 는 optional, null 불가)를 통과한다.
    if (e.round() != null) p.put("round", e.round());
    Map<String, Object> recurrence = new HashMap<>();
    recurrence.put("rrule", e.rrule());
    recurrence.put("time", e.time());
    p.put("recurrence", recurrence);
    p.put("issueBody", e.issueBody());
    // WP-1312: 질문에 대한 답으로 보내는 이어 처리면 질문·답을 싣는다 — 정기 회차에는 키가 없다(구 ai-agent 는 모르는 키를 무시한다).
    // 답한 사람은 actor(소유자)다 — 소유자만 답할 수 있다.
    if (e.followUp() != null) {
      Map<String, Object> followUp = new HashMap<>();
      followUp.put("question", e.followUp().question());
      followUp.put("answer", e.followUp().answer());
      // WP-1313: 테스트 질문의 답이면 그 질문이 멈춘 쓰기 — ai-agent 가 이 쓰기만 실행을 허락한다(없으면 키를 뺀다).
      if (e.followUp().permittedActions() != null) {
        followUp.put(
            "permittedActions",
            e.followUp().permittedActions().stream()
                .map(
                    a -> {
                      Map<String, Object> m = new HashMap<>();
                      m.put("tool", a.tool());
                      if (a.args() != null) m.put("args", a.args());
                      return m;
                    })
                .toList());
      }
      p.put("followUp", followUp);
    }
    // WP-1375: 사람이 이슈 챗에 남긴 최근 글·담당 AI 의 마지막 글 — 없으면 키를 뺀다(구 ai-agent 는 모르는 키를 무시한다).
    if (e.recentChat() != null) p.put("recentChat", recentChat(e.recentChat()));
    // WP-2293: 「직접 실행」 「지금 실행」을 누른 사람이 맡긴 사람인지 — false 면 ai-agent 가 되돌릴 수 없는 쓰기를 멈춘다. 값이 없으면 키를 뺀다
    // (recentChat 과 같은 관례 — 정기 회차·옛 이벤트에는 실을 사실이 없다).
    if (e.runByOwner() != null) p.put("runByOwner", e.runByOwner());
    // WP-1313: 「지금 실행」(테스트 실행)과 그 질문의 이어 처리는 따로의 이벤트 종류로 보낸다 — ai-agent 가 되돌릴 수 없는 쓰기를 멈추는
    // 프로필로 돌린다. 페이로드 키(test)로 실으면 그 키를 모르는 구 ai-agent 가 정기 회차처럼 메일을 바로 보낼 수 있어, 모르는 종류로 거절하게
    // 한다(fail-closed — 거절된 테스트 실행은 결과 대기 시간 초과로 정리된다).
    dispatch(e.test() ? "issue.recurring_test_run" : "issue.recurring_run", p, e.issueKey());
  }

  /**
   * 회차 이벤트의 이슈 챗 맥락(WP-1375) → 페이로드 모양. 사람 글은 오래된 순 {authorName, body, createdAt, owner, isNew}, 담당
   * AI 의 마지막 글은 {body, createdAt}. 시각은 UTC ISO-8601(Z). 직전 결과가 없으면 lastResult 키를 뺀다 — ai-agent 의
   * optional 스키마는 null 을 받지 않는다.
   */
  private static Map<String, Object> recentChat(IssueRecurringRunEvent.RecentChat chat) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put(
        "humanMessages",
        chat.humanMessages().stream()
            .map(
                l -> {
                  Map<String, Object> line = new LinkedHashMap<>();
                  line.put("authorName", l.authorName());
                  line.put("body", l.body());
                  line.put("createdAt", l.createdAt().toString());
                  line.put("owner", l.owner());
                  line.put("isNew", l.isNew());
                  return line;
                })
            .toList());
    if (chat.lastResult() != null) {
      Map<String, Object> last = new LinkedHashMap<>();
      last.put("body", chat.lastResult().body());
      last.put("createdAt", chat.lastResult().createdAt().toString());
      m.put("lastResult", last);
    }
    return m;
  }

  /**
   * 공통 필터 + 대행 에이전트 선택 — null 이면 발사 skip. 비활성·AGENT 가 일으킨 변경(self-loop)은 조회 없이 거르고, 그 외엔 담당자 중 서버가
   * 실행할(INTERNAL) 첫 에이전트를 {@link ServerAgentResolver} 로 한 번 고른다. 사람만이거나 외부(EXTERNAL) 에이전트뿐이면 서버가 할
   * 일이 없으므로 null(WP-371).
   */
  private Long actingAgentOrSkip(UserSummary actor, List<UserSummary> assignees) {
    if (!props.enabled()) return null;
    if (actor != null && UserKind.isAgent(actor.kind())) return null; // self-loop 차단
    // WP-417: aiAgentEventExecutor 의 TenantContextTaskDecorator 가 발행 스레드의 테넌트를 전파한다 — GUC 없이 그 값을
    // 명시해 넘긴다.
    return agentResolver.pickActingAgent(assignees, TenantContext.get());
  }

  /** 공통 payload 필드 — 변경 가능한 HashMap 으로 추가 필드 합성 가능. */
  private Map<String, Object> baseFields(
      long issueId,
      String projectKey,
      String issueKey,
      String title,
      UserSummary actor,
      List<UserSummary> assignees,
      Instant occurredAt,
      Long actingAgentId) {
    Map<String, Object> p = new HashMap<>();
    p.put("projectKey", projectKey);
    p.put("issueKey", issueKey);
    p.put("issueId", issueId);
    p.put("issueTitle", title);
    p.put("actor", summary(actor));
    p.put("assignees", assignees.stream().map(IssueEventDispatcher::summary).toList());
    p.put("occurredAt", occurredAt.toString());
    // WP-371: 서버가 실행할 에이전트(첫 INTERNAL AGENT 담당자). ai-agent 는 이 id 로 실행 주체를 정한다.
    p.put("actingAgentId", actingAgentId);
    // WP-386: 조직 + 이 프로젝트 공용 메모리 — 대행 에이전트가 읽을 수 있는 TEAM·OPEN 프로젝트일 때만(PERSONAL 은 조직만).
    // 이 핸들러는 aiAgentEventExecutor(테넌트 전파) 스레드라 리더가 새 읽기 트랜잭션을 연다.
    SharedMemories shared =
        SharedMemories.orEmpty(sharedReader.readForProjectAgent(projectKey, actingAgentId));
    p.put("sharedMemories", shared.items());
    p.put("sharedMemoryMoreCount", shared.moreCount());
    return p;
  }

  /**
   * UserSummary → 직렬화용 Map. record 직렬화 차이를 회피하기 위해 명시. 이름은 지시문 표시용(WP-1312 — 이어 처리가 「이름(@아이디) 님이
   * 답했습니다」로 쓴다)이고, 이름을 모르는 구 ai-agent 는 모르는 키를 무시한다.
   */
  private static Map<String, Object> summary(UserSummary u) {
    if (u == null) return null;
    Map<String, Object> m = new HashMap<>();
    m.put("id", u.id());
    m.put("username", u.username());
    m.put("name", u.name());
    m.put("kind", u.kind());
    return m;
  }

  private void dispatch(String type, Map<String, Object> payload, String issueKey) {
    log.debug("[outbound] {} {} -> ai-agent", type, issueKey);
    client.publish(new EventEnvelope(type, payload));
  }
}
