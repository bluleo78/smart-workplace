package com.workplace.issue.outbound;

import java.util.List;
import java.util.Set;

/**
 * 워크플로우 실행 도메인 이벤트(WP-1985) — 실행 서비스가 쓰기 트랜잭션 안에서 발행하고, 구독자(알림·AI 깨우기·타이머)는 커밋 뒤에 처리한다.
 *
 * <p>왜 issue/outbound 인가: 알림 모듈은 이슈 모듈의 outbound 만 본다(원장 R2).
 */
public final class WorkflowRunEvents {

  private WorkflowRunEvents() {}

  /**
   * 실행이 머무는 노드(agent_task·human_task)에 들어갔다. 자동 노드(start·decision)와 end 에는 내지 않는다.
   *
   * @param assigneeIds 그 노드의 담당
   * @param actorId 진입을 일으킨 사람(시작·이동·조치의 요청자 — 자동 통과도 그 요청의 사람). AI 깨우기 이벤트의 행위자로 쓴다(WP-1986)
   * @param alreadyNotifiedIds 이번 시작·이동의 담당 변경으로 이미 ASSIGNED 알림을 받은 사람(새로 넣은 담당) — 깨우기 알림을 또 보내지 않게
   *     깨우기 이벤트로 넘긴다(WP-1986)
   * @param turnNotice 소비자가 담당 사람에게 「차례가 됐다」 알림(WP-2267)을 보내야 하는가 — 사람 노드(human_task)이고, 질문 글(의견)을
   *     올린 질문 이동으로 들어온 게 아닐 때만 참이다. 그 질문 이동은 질문 글의 AI_QUESTION 알림이 따로 알리므로 겹치지 않게 거짓으로 싣는다. 판정을
   *     발행처가 한 값으로 정해 소비자는 노드 종류·질문 여부를 다시 알 필요가 없다
   * @param actorMoved 행위자가 이 노드로 직접 옮겼는가(WP-2267 리뷰 후속) — 시작·이동·관리자 옮기기·다시 시도로 자동 노드를 지나지 않고 곧장
   *     들어왔으면 참. 참일 때만 차례 알림에서 행위자를 뺀다. 자동 노드(decision)를 지났거나 onError 로 보낸 노드는 행위자가 고른 노드가 아니라서,
   *     담당이 행위자와 같아도 차례를 알려야 한다
   * @param handoffNote 넘겨받는 외부 AI 의 작업 행 note 로 쓸 「앞 노드(결과) → 지금 노드」 문구(WP-2711) — 없으면 null
   */
  public record WorkflowNodeEntered(
      long tenantId,
      long runId,
      long issueId,
      String nodeKey,
      String nodeType,
      List<Long> assigneeIds,
      Long actorId,
      Set<Long> alreadyNotifiedIds,
      boolean turnNotice,
      boolean actorMoved,
      String handoffNote) {
    /** 목록을 불변으로(null 은 빈 집합). */
    public WorkflowNodeEntered {
      assigneeIds = List.copyOf(assigneeIds);
      alreadyNotifiedIds = alreadyNotifiedIds == null ? Set.of() : Set.copyOf(alreadyNotifiedIds);
    }
  }

  /**
   * 워크플로우가 노드의 AI 를 깨운다(WP-1986) — {@code WorkflowAgentWorkBridge} 가 agent_task 진입 때 쓰기 트랜잭션 안에서
   * 발행하고, 커밋 뒤 소비자가 깨운다: 내부 AI 는 그 AI 를 실행 주체로 고정한 ai-agent issue.assigned 발사, 그 밖(외부 AI)은 ASSIGNED
   * 알림.
   *
   * <p>왜 담당 지정 이벤트를 다시 쓰지 않나: 담당 지정 발사는 행위자가 AI 면 건너뛰고(self-loop 차단) 이슈 담당 중 첫 내부 AI 를 고른다 — AI 가
   * 다음 노드의 AI 에게 넘기는 워크플로우에서는 깨워야 할 AI 를 못 깨우거나 다른 AI 를 깨운다. 또 이동이 새로 넣은 AI 는 담당 변경 이벤트로 이미
   * ASSIGNED 알림을 받으므로 같은 알림이 두 번 갔다.
   *
   * @param agentIds 깨울 노드의 AI(내부·외부)
   * @param alreadyNotifiedIds 이번 시작·이동의 담당 변경으로 이미 ASSIGNED 알림을 받은 사람 — 알림 소비자가 뺀다
   * @param actorId 진입을 일으킨 사람(AI 일 수 있다)
   */
  public record WorkflowNodeWakeEvent(
      long tenantId,
      long issueId,
      long runId,
      String nodeKey,
      List<Long> agentIds,
      Set<Long> alreadyNotifiedIds,
      Long actorId) {
    /** 목록을 불변으로(null 은 빈 집합). */
    public WorkflowNodeWakeEvent {
      agentIds = List.copyOf(agentIds);
      alreadyNotifiedIds = alreadyNotifiedIds == null ? Set.of() : Set.copyOf(alreadyNotifiedIds);
    }
  }

  /**
   * 지금 노드의 담당을 관리자가 바꿔 새로 들어온 사람에게 알린다(WP-2242) — 담당 바꾸기는 이슈 담당을 건드리지 않아 일반 담당 지정 이벤트가 나가지 않으므로, 이슈
   * 담당·워처가 아닌 새 담당 사람이 알 길이 이 이벤트의 ASSIGNED 알림뿐이다. 쓰기 트랜잭션 안에서 발행하고 알림은 커밋 뒤에 만든다 (알림 실패가 담당 바꾸기를
   * 되돌리지 않게). AI 노드는 노드 진입 이벤트가 깨우므로 사람 노드에만 쓴다.
   *
   * @param recipientIds 새로 들어온 담당 사람
   * @param actorId 담당을 바꾼 사람(알림에서 뺀다)
   */
  public record WorkflowAssigneesChanged(
      long tenantId, long issueId, List<Long> recipientIds, Long actorId) {
    /** 목록을 불변으로. */
    public WorkflowAssigneesChanged {
      recipientIds = List.copyOf(recipientIds);
    }
  }

  /**
   * 실행이 끝났다.
   *
   * @param status 끝난 상태(COMPLETED·CANCELED)
   */
  public record WorkflowRunEnded(long tenantId, long runId, long issueId, String status) {}

  /**
   * 되돌림이 아닌 방문 수가 노드의 maxVisits 이상이 되는 진입 — 이동은 그대로 하고 사람에게 알린다(설계 §10).
   *
   * @param visits 되돌림을 뺀 방문 수(이번 진입 포함)
   * @param actorId 이동을 일으킨 사람(알림에서 뺀다). 시스템이 일으킨 진입(일정 트리거 시작, WP-2185)이면 null
   */
  public record WorkflowVisitLimitReached(
      long tenantId, long runId, long issueId, String nodeKey, int visits, Long actorId) {}

  /**
   * 기다림 타이머(WP-1987) — 한 방문이 오래 기다려 담당에게 다시 알린다. 알림 모듈이 동기로 받아 알림을 만든다(타이머의 방문별 세이브포인트 안에서 처리되어,
   * 알림이 실패하면 그 방문의 표시 이벤트도 함께 되돌아간다).
   *
   * @param assigneeIds 다시 알릴 담당 사용자 id
   */
  public record WorkflowTurnRemind(
      long tenantId, long runId, long issueId, String nodeKey, List<Long> assigneeIds) {
    /** 목록을 불변으로(null 은 빈 목록). */
    public WorkflowTurnRemind {
      assigneeIds = assigneeIds == null ? List.of() : List.copyOf(assigneeIds);
    }
  }

  /**
   * 기다림 타이머(WP-1987) — 그래도 머물러 프로젝트 관리자에게 알린다(받는 사람은 알림 모듈이 정한다). 처리 방식은 {@link WorkflowTurnRemind}
   * 와 같다.
   */
  public record WorkflowTurnEscalate(long tenantId, long runId, long issueId, String nodeKey) {}

  /**
   * 담당 AI 반응 없음 감시(WP-2249)가 실행을 멈췄다(SUSPENDED, 방문 FAILED) — 이슈 담당 사람과 프로젝트 관리자에게 「조치 필요」 알림을
   * 보낸다(받는 사람은 알림 모듈이 정한다). 처리 방식은 {@link WorkflowTurnRemind} 와 같다: 감시의 방문별 트랜잭션 안에서 동기로 알림 행을 만들고,
   * SSE·푸시는 그 커밋 뒤에 나간다. 알림이 실패하면 멈춤도 함께 되돌아가 다음 poll 에서 다시 판정한다.
   *
   * @param message 멈춘 까닭 문구(방문 error 와 같음)
   * @param cause 멈춘 까닭 규칙(WP-3035) — PICKUP·SILENCE·OFFLINE(판정 규칙 이름). 알림 모듈이 OFFLINE 일 때 「담당 AI
   *     오프라인」 문구를 고르게 알림 행에 싣는다. 모르면 null
   */
  public record WorkflowNodeUnresponsive(
      long tenantId, long runId, long issueId, String nodeKey, String message, String cause) {

    /**
     * 담당 AI 가 오프라인 기준 시간(2시간) 넘게 접속하지 않아 멈춘 까닭(WP-3035) — 감시 판정 규칙 이름({@code
     * UnresponsiveRules.OFFLINE})과 같은 값이다. 알림 모듈이 이 값일 때만 알림 행의 까닭 칸에 싣고 「담당 AI 오프라인」 문구를 쓴다.
     */
    public static final String CAUSE_OFFLINE = "OFFLINE";

    /**
     * 방문 담당이 0명이 되어 멈춘 까닭(WP-3243) — 판정 규칙 이름({@code UnresponsiveRules.UNASSIGNED})과 같은 값이다. 알림 모듈이
     * 이 값일 때 알림 행의 까닭 칸에 싣고 「담당 없음」 문구를 쓴다.
     */
    public static final String CAUSE_UNASSIGNED = "UNASSIGNED";
  }

  /**
   * 반응 없음으로 멈춘 실행이 담당 AI 의 보고·이동으로 자동 재개됐다(WP-2351) — 멈출 때 보낸 「조치 필요」(WORKFLOW_UNRESPONSIVE) 알림은 더
   * 이상 조치할 것이 없어, 알림 모듈이 그 알림을 읽음으로 정리한다. 재개 트랜잭션 안에서 발행한다 — 알림 모듈이 그 안에서 정리할 알림을 잡고 커밋 뒤 정리하며, 정리가
   * 실패해도 재개는 그대로 남는다(방식은 알림 모듈 {@code NotificationDispatcher#onWorkflowNodeResumed}). 사람이 멈춘 실행을
   * 조치(다시 시도·onError· 옮기기)해 다시 움직여도 멈춤 까닭과 상관없이 같은 이벤트를 낸다(WP-2405 — 취소는 {@link
   * WorkflowRunEnded}(CANCELED) 가 정리한다).
   */
  public record WorkflowNodeResumed(long tenantId, long runId, long issueId, String nodeKey) {}
}
