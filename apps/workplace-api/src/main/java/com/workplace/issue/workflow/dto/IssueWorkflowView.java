package com.workplace.issue.workflow.dto;

import com.workplace.global.dto.MentionResponse;
import com.workplace.global.dto.UserSummary;
import java.time.Instant;
import java.util.List;
import java.util.Map;

/**
 * 이슈의 워크플로우 실행 모습(WP-1985) — {@code GET /issues/{id}/workflow}·시작·이동의 응답이고, 이동의 멱등 재응답으로 그대로 저장된다.
 *
 * <p>실행이 없으면 runId·status·workflowId·versionNo·currentNode 가 null 이고 목록은 비어 있다. 끝난 실행은 outcomes 가 빈
 * 목록이다(설계 §11).
 *
 * @param runId 실행 id(dryRun·실행 없음이면 null)
 * @param status 실행 상태(RUNNING·WAITING·SUSPENDED·COMPLETED·CANCELED)
 * @param revision 이동 요청의 expectedRevision 으로 보낼 값
 * @param workflowId 정의 id
 * @param versionNo 실행이 고정한 게시 번호
 * @param currentNode 지금 노드
 * @param outcomes 지금 노드에서 고를 수 있는 결과
 * @param path 지나온 노드(들어간 순서, 지금 노드 제외)
 * @param remainingNodeKeys end 까지 남은 기본 경로(질문 경로 제외, 지금 노드 제외)
 * @param context 실행 context(노드 키 → 출력, 예약 키 {@code _qa})
 * @param endedAt 실행이 끝난 시각(진행 중·실행 없음이면 null) — 웹이 취소 시각을 이력에 쓴다
 * @param irreversibleGuardNodes 되돌릴 수 없는 노드(irreversible)를 이미 지난 실행에서, 그 앞(그 노드 포함)으로 옮기면 확인이 필요한
 *     노드 키 — 들어간 순서, 없으면 빈 목록(WP-2246). 웹이 관리자 옮기기 대상에 확인 표시를 붙이는 근거다
 */
public record IssueWorkflowView(
    Long runId,
    String status,
    int revision,
    Long workflowId,
    Integer versionNo,
    NodeView currentNode,
    List<OutcomeView> outcomes,
    List<NodeRunSummary> path,
    List<String> remainingNodeKeys,
    Map<String, Object> context,
    Instant endedAt,
    List<String> irreversibleGuardNodes) {

  /** 실행이 하나도 없는 이슈의 view. */
  public static IssueWorkflowView none() {
    return new IssueWorkflowView(
        null, null, 0, null, null, null, List.of(), List.of(), List.of(), Map.of(), null,
        List.of());
  }

  /**
   * 지금 노드.
   *
   * @param assignees 지금 node_run 의 담당
   * @param nodeRunStatus 지금 node_run 의 상태(ACTIVE·BLOCKED·COMPLETED·FAILED)
   * @param instructions 게시본의 지시(펼친 값)
   * @param suspendReason 지금 방문이 BLOCKED·FAILED 일 때 멈춘 까닭(아니면 null, WP-2246)
   * @param returnTo 질문 경로 노드(human_task + returnTo)면 돌아갈 노드 키, 아니면 null — 웹이 「챗에서 답하기」로 보일지
   *     가른다(WP-2093)
   * @param handoff 이 노드에 들어오게 한 마지막 일반 이동이 남긴 의견(없거나 댓글이 지워졌으면 null, WP-2266)
   * @param questionMentions 지금 노드의 대기 질문 속 멘션 — 질문 노드는 handoff 가 없어 질문 줄의 <@id&gt; 를 이름으로 풀 때
   *     쓴다(없으면 빈 목록)
   * @param limitWait 지금 방문이 담당 AI 계정 사용 한도를 기다리는 중이면 그 내용, 아니면 null(WP-2401)
   * @param reassignCandidates 「담당 바꾸기」 후보 — 진행 중 실행의 작업 노드이고 역할 또는 직접 지정이 있을 때 LIVE 담당 지정(서버
   *     reassign 검증과 같은 원천)의 구성원, 아니면 빈 목록(WP-2691·WP-2697). 게시 스냅샷이 아니라 게시 뒤 바뀐 담당 지정을 반영한다
   * @param reassignScope 「담당 바꾸기」 후보의 범위(WP-2698) — ROLE(역할 구성원)·DIRECT(직접 지정 구성원)·ANY(역할도 직접 지정도
   *     없어 활성 구성원 누구나; 후보 목록은 싣지 않고 웹이 프로젝트 구성원 목록에서 고른다). 바꿀 수 없으면(진행 중 아님·작업 노드 아님) null — 칸은 항상
   *     있다
   */
  public record NodeView(
      String key,
      String name,
      String type,
      String roleKey,
      List<UserSummary> assignees,
      Instant enteredAt,
      String nodeRunStatus,
      String instructions,
      String returnTo,
      SuspendReason suspendReason,
      HandoffView handoff,
      List<MentionResponse> questionMentions,
      LimitWait limitWait,
      List<UserSummary> reassignCandidates,
      ReassignScope reassignScope) {}

  /** 「담당 바꾸기」 후보의 범위(WP-2698) — 노드가 어떻게 담당을 정하느냐에 따른다. */
  public enum ReassignScope {
    /** 노드 역할(roleKey)의 구성원. */
    ROLE,
    /** 노드에 직접 지정(assign: direct)한 구성원. */
    DIRECT,
    /** 역할도 직접 지정도 없는 노드 — 활성 구성원 누구나. */
    ANY
  }

  /**
   * 담당 AI 계정 사용 한도 대기(WP-2401) — 지금 방문이 한도 때문에 멈추지 않고 기다리는 중임을 보인다.
   *
   * @param agentNames 한도에 걸린 담당 AI 이름
   * @param resetsAt 가장 이른 초기화 시각(모르면 null)
   */
  public record LimitWait(List<String> agentNames, Instant resetsAt) {}

  /**
   * 실행이 멈춘 까닭(WP-2246) — 조치 화면·도구가 「왜 멈췄는지」를 바로 보이게 한다.
   *
   * @param rule UNRESPONSIVE(반응 없음 감시)·BLOCKED(담당 AI 차단 보고)·FAILED(담당 AI 실패 보고)·VISIT_LIMIT(연쇄 한도)
   * @param message 방문의 error 글(없으면 null)
   * @param cause 반응 없음 멈춤의 세부 까닭(WP-3035) — 멈춤 이벤트 payload 의 rule(OFFLINE·SILENCE·PICKUP 등). 반응 없음이
   *     아니거나 기록이 없으면 null. rule 은 MCP·플러그인 계약이라 늘 UNRESPONSIVE 로 두고, 화면이 「담당 AI 오프라인」을 가르는 데만 cause
   *     를 쓴다.
   */
  public record SuspendReason(String rule, String message, String cause) {}

  /**
   * 넘겨받은 의견 — 지금 노드로 넘긴 이동의 의견 댓글. 질문(ask) 왕복 방문은 건너뛴 마지막 일반 이동 기준이다(WP-2266).
   *
   * @param fromNodeKey 넘긴 노드 키
   * @param fromNodeName 넘긴 노드 이름(모델에 없으면 null)
   * @param by 넘긴 사람(알 수 없으면 null)
   * @param at 넘긴 시각(그 방문이 끝난 시각)
   * @param commentId 의견 댓글 id
   * @param comment 의견 본문
   * @param mentions 의견 본문의 멘션 — 본문 토큰 <@id> 를 이름으로 보이게 한다(없으면 빈 목록)
   */
  public record HandoffView(
      String fromNodeKey,
      String fromNodeName,
      UserSummary by,
      Instant at,
      Long commentId,
      String comment,
      List<MentionResponse> mentions) {}

  /**
   * 고를 수 있는 결과 하나.
   *
   * @param name 결과의 표시 이름(name 없으면 key, ask 줄임은 질문·답변)
   * @param toNodeName 결과가 향하는 노드의 YAML 표시 이름(노드가 없거나 name 이 없으면 null — 화면은 toNode 키로 대신 보인다)
   * @param requiredOutputs 꼭 내놓아야 할 값(질문 결과는 빈 목록)
   * @param choiceOutputs 필수가 아닌 선택 출력과 그 선택 항목 — 낸다면 이 중 하나여야 한다(질문 결과는 빈 목록, WP-2181)
   * @param candidateAssignees 다음 담당 후보
   * @param assigneeRequired assigneeIds 가 필요한지 — decision 을 지나 목적을 미리 모르면 null
   */
  public record OutcomeView(
      String key,
      String name,
      String toNode,
      String toNodeName,
      List<RequiredOutput> requiredOutputs,
      List<ChoiceOutput> choiceOutputs,
      boolean requireComment,
      String assignTo,
      List<UserSummary> candidateAssignees,
      Boolean assigneeRequired) {}

  /**
   * 꼭 내놓아야 할 값의 키·표시 이름(name 없으면 key)·형식.
   *
   * @param options 선택 출력의 선택 항목(적힌 순서) — 선택이 아니면 null. AI 가 이 중 하나를 내야 이동이 받아들여진다(WP-2181)
   */
  public record RequiredOutput(String key, String name, String type, List<String> options) {}

  /**
   * 필수가 아닌 선택 출력의 키·표시 이름(name 없으면 key)·선택 항목(적힌 순서). 내지 않아도 되지만 내면 항목 밖 값은 거절되므로 AI·사람이 항목을 볼 수 있게
   * 싣는다(WP-2181). 필수 선택 출력은 {@link RequiredOutput} 에 있다.
   */
  public record ChoiceOutput(String key, String name, List<String> options) {}

  /**
   * 지나온 노드 하나.
   *
   * @param outcome 나간 결과(자동 노드는 null)
   * @param outcomeName 나간 결과의 표시 이름(자동 노드는 null)
   * @param actor 나가게 한 사람(자동 노드는 null)
   */
  public record NodeRunSummary(
      String key,
      String name,
      String outcome,
      String outcomeName,
      UserSummary actor,
      Instant enteredAt,
      Instant leftAt) {}
}
