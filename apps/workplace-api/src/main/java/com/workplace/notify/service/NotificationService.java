package com.workplace.notify.service;

import com.workplace.global.dto.UserSummary;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.global.security.PermissionChecker;
import com.workplace.global.service.UserMentionHydrator;
import com.workplace.global.share.BoardAccess;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.AfterCommit;
import com.workplace.issue.outbound.AgentWorkNoticeEvent;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeUnresponsive;
import com.workplace.notify.dto.NotificationCursor;
import com.workplace.notify.dto.NotificationResponse;
import com.workplace.notify.dto.NotificationSettingItem;
import com.workplace.notify.dto.NotificationType;
import com.workplace.notify.outbound.NotificationChangeNotifier;
import com.workplace.notify.outbound.UnresponsiveNoticesResolve;
import com.workplace.notify.push.InboxPushRequestedEvent;
import com.workplace.notify.push.PushCategory;
import com.workplace.notify.push.PushContentRepository;
import com.workplace.notify.repository.NotificationRepository;
import com.workplace.user.dto.UserKind;
import com.workplace.user.repository.UserRepository;
import com.workplace.watcher.repository.IssueWatcherRepository;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * 알림 생성·조회·읽음. 생성 시 수신자 후보에서 actor 본인 제외 + 중복 제거 후 persist 하고, 같은 수신자 집합에 SSE("notify.created")로
 * fan-out 한다. 모든 조회/변경은 recipientId 스코프(타 사용자 알림 접근 불가). insert 후 InboxPushRequestedEvent 발행 → 커밋 후
 * 푸시.
 *
 * <p>모든 생성 경로는 「수신자 확정 → 알림 설정 필터({@link #allowed}) → insert → SSE·푸시」 순서다(WP-913). 설정으로 걸러진 사람에게는
 * 인박스 행·SSE notify.created·웹 푸시 셋 다 없다 — 푸시는 insert 된 수신자에게만 나가므로 필터를 insert 앞 한 곳에 두면 세 채널이 함께
 * 따른다.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class NotificationService {

  private final NotificationRepository repo;
  private final SseRegistry registry;
  private final IssueWatcherRepository watcherRepo;
  private final ApplicationEventPublisher publisher;
  private final NotificationChangeNotifier changeNotifier;
  private final PermissionChecker permissionChecker;
  private final NotificationSettingService settings;
  private final UserMentionHydrator mentionHydrator;
  private final PushContentRepository issueInfo;
  // 깨우기 알림의 행위자가 외부 AI 인지 가린다(WP-1986 — 행위자 예외는 외부 AI 만).
  private final UserRepository userRepository;

  /**
   * 이슈 알림 한 건의 내용(수신자 빼고). statusName(이슈 상태 이름, WP-869)과 agentWorkState(AI 작업 상태, WP-913)는 둘 다
   * String 이라 위치 인자로 넘기면 자리가 뒤바뀌어도 컴파일된다 — 이름 있는 칸으로 묶어 생성·푸시 경로가 같은 값을 그대로 나르게 한다.
   */
  private record IssueNotice(
      NotificationType type,
      Long actorId,
      long issueId,
      Long commentId,
      String statusName,
      String agentWorkState,
      String actorLabel) {

    /** 상태 이름·AI 작업 상태·행위자 라벨 없는 알림. */
    static IssueNotice of(NotificationType type, Long actorId, long issueId, Long commentId) {
      return new IssueNotice(type, actorId, issueId, commentId, null, null, null);
    }

    IssueNotice withStatusName(String statusName) {
      return new IssueNotice(
          type, actorId, issueId, commentId, statusName, agentWorkState, actorLabel);
    }

    IssueNotice withAgentWorkState(String agentWorkState) {
      return new IssueNotice(
          type, actorId, issueId, commentId, statusName, agentWorkState, actorLabel);
    }

    /** 연동이 낸 변경의 행위자 라벨(WP-2367) — 행위자 사용자가 없을 때 목록·푸시가 이 라벨을 보인다. */
    IssueNotice withActorLabel(String actorLabel) {
      return new IssueNotice(
          type, actorId, issueId, commentId, statusName, agentWorkState, actorLabel);
    }
  }

  /** 수신자 확정(actor 제외·중복 제거) → batch insert → SSE fan-out. 빈 수신자면 no-op. */
  @Transactional
  public void createAndFanOut(
      NotificationType type, List<Long> recipientIds, Long actorId, long issueId, Long commentId) {
    create(IssueNotice.of(type, actorId, issueId, commentId), recipientIds);
  }

  /**
   * 워크플로우 노드 깨우기 알림(WP-1986) — 노드 AI 에게 ASSIGNED. 받는 사람은 이 한 곳에서 정한다: 노드 AI 중 이번 시작·이동의 담당 변경으로 이미
   * ASSIGNED 를 받은 사람(alreadyNotifiedIds)은 뺀다(같은 알림이 두 번 가지 않게). 단 행위자는 이미 받은 사람에 들어 있어도 후보로 남긴다 —
   * 일반 ASSIGNED 는 행위자를 거르므로 스스로 시작·자기 노드로 이동한 외부 AI 는 이 알림 말고는 깨어날 길이 없다. 그 뒤 행위자가 외부 AI 면 받는 사람으로
   * 남기고, 내부 AI·사람이면 일반 경로처럼 거른다 — 내부 AI 는 이 알림이 아니라 ai-agent 발사로 깨어나므로 자기 이동에 자기 ASSIGNED 가 남으면
   * 군더더기다. 행위자가 후보일 때만 실행 방식을 한 번 읽는다. 알림 표시의 actor 는 actorId 그대로고, 이슈 열람 권한·알림 설정 필터도 그대로 건다.
   */
  @Transactional
  public void createWorkflowWakeAndFanOut(
      long issueId, List<Long> agentIds, Set<Long> alreadyNotifiedIds, Long actorId) {
    List<Long> candidates =
        agentIds.stream()
            .filter(id -> id.equals(actorId) || !alreadyNotifiedIds.contains(id))
            .toList();
    boolean keepActor =
        actorId != null && candidates.contains(actorId) && userRepository.isExternalAgent(actorId);
    create(
        IssueNotice.of(NotificationType.ASSIGNED, actorId, issueId, null), candidates, keepActor);
  }

  /** 생성 + 종류 기본 분류로 푸시. 행위자는 받는 사람에서 거른다. */
  private void create(IssueNotice n, List<Long> recipientIds) {
    create(n, recipientIds, false);
  }

  /** keepActor=true 면 행위자도 받는 사람에 남긴다(깨우기 알림용) — 그 밖의 거르기·푸시는 같다. */
  private void create(IssueNotice n, List<Long> recipientIds, boolean keepActor) {
    create(n, recipientIds, keepActor, false);
  }

  /**
   * sseAfterCommit=true 면 SSE {@code notify.created} 를 지금 트랜잭션의 커밋 뒤로 미룬다 — 커밋 전 동기 경로(워크플로우 타이머)에서
   * 아직 보이지 않거나 롤백될 알림을 웹에 알리지 않으려고. 푸시는 받는 쪽(PushDispatcher)이 이미 AFTER_COMMIT 이다.
   */
  private void create(
      IssueNotice n, List<Long> recipientIds, boolean keepActor, boolean sseAfterCommit) {
    List<Long> recipients = insertAndFanOut(n, recipientIds, keepActor, sseAfterCommit);
    if (recipients.isEmpty()) return;
    publishPush(n, PushCategory.of(n.type()), recipients);
  }

  /**
   * 이슈 챗 AI 질문 알림(WP-452). 수신자 = 이슈의 사람 관계자(보고자 ∪ 담당자 ∪ 워처, HUMAN) ∪ 질문 글에서 멘션된 사람·AI(WP-720) — 작성자
   * 제외·중복 제거로 한 사람에 AI_QUESTION 1건만 만든다. 받을지는 멘션 여부와 무관하게 「답변 필요」 한 줄(ISSUE_AI_NEEDS_INPUT)이
   * 정한다(WP-913). 푸시는 멘션된 사람만 MENTION, 나머지는 ISSUE 분류로 나눠 보낸다 — 서비스워커가 「나를 부른 질문」을 멘션으로 표시·억제하게.
   *
   * <p>관계자 조회(RLS 대상)는 이 트랜잭션 안에서 실행 — createWithWatchersAndFanOut 과 같은 이유(@Async 워커 스레드에서 GUC 주입 후
   * 조회).
   *
   * @param mentionedIds 질문 글에서 멘션된 사용자 id(사람·AI)
   */
  @Transactional
  public void createAiQuestionAndFanOut(long issueId, List<Long> mentionedIds, Long actorId) {
    aiQuestion(issueId, mentionedIds, actorId, null);
  }

  /**
   * AI_QUESTION 생성 본체. agentWorkState 는 AI 작업 상태로 생긴 「답변 필요」(권한 필요·차단됨·글 없는 답변 필요, WP-913)의 원인
   * 상태이고, 이슈 챗 질문 글로 생긴 것이면 null 이다. 알림 행과 푸시에 함께 실어 인박스·푸시가 같은 상태별 문구를 쓰게 한다.
   */
  private void aiQuestion(
      long issueId, List<Long> mentionedIds, Long actorId, String agentWorkState) {
    IssueNotice n =
        IssueNotice.of(NotificationType.AI_QUESTION, actorId, issueId, null)
            .withAgentWorkState(agentWorkState);
    List<Long> ids = new ArrayList<>(repo.findHumanStakeholderIds(issueId));
    ids.addAll(mentionedIds);
    List<Long> recipients = insertAndFanOut(n, ids, false);
    if (recipients.isEmpty()) return;
    Set<Long> mentioned = new HashSet<>(mentionedIds);
    List<Long> toMention = recipients.stream().filter(mentioned::contains).toList();
    List<Long> toIssue = recipients.stream().filter(id -> !mentioned.contains(id)).toList();
    if (!toMention.isEmpty()) publishPush(n, PushCategory.MENTION, toMention);
    if (!toIssue.isEmpty()) publishPush(n, PushCategory.ISSUE, toIssue);
  }

  /**
   * AI 작업 상태 알림(WP-913) — AI 작업자가 보고한 상태가 그 값으로 바뀐 순간 issue 모듈이 낸 이벤트를 커밋 뒤 받아 만든다. 작업자가 AI 인지는 발행
   * 쪽(issue)이 이미 판정했다 — 사람이 자기 도구로 보고한 작업은 state 가 없다(글의 멘션만 온다).
   *
   * <ul>
   *   <li>REVIEW → AI_REVIEW_REQUESTED, FAILED·REJECTED → AI_WORK_FAILED: 받는 사람은 한 명 —
   *       delegateCandidates (그 AI 를 담당자로 지정한 사람, 보고자 순)에서 작업자 본인이 아니고 사람(HUMAN)이며 이슈를 볼 수 있는 첫 사람.
   *   <li>AUTH_REQUIRED·BLOCKED·INPUT_REQUIRED → 「답변 필요」 AI_QUESTION, 수신자는 이슈 챗 질문과 같은 규칙.
   *   <li>그 밖의 상태 → 알림 없음.
   * </ul>
   *
   * <p>알림 설정 필터는 대체 수신자를 고른 <b>뒤</b> 건다 — 할당자가 이 알림을 꺼 두었으면 아무도 받지 않는다. 개인 설정이 다른 사람(보고자)에게 가는 대체
   * 경로를 열면 「끈 알림이 남에게 넘어가는」 셈이 되기 때문이다.
   *
   * <p>보고 글의 멘션(WP-1009)도 같은 보고의 알림으로 함께 만든다 — <b>보고 하나 = 사람당 1건</b>. 답변 필요는 멘션된 사람까지 AI_QUESTION
   * 하나로 합치고(이슈 챗 질문과 같은 규칙), 검토 요청·실패는 그 알림의 대리인을 빼고 나머지 멘션된 사람에게 ISSUE_CHAT_MENTION 을 만든다. 상태 알림이
   * 없으면(state null) 멘션된 사람에게만 ISSUE_CHAT_MENTION. 대리인은 설정 필터 <b>전</b>에 뺀다 — 그 상태 알림을 꺼 둔 사람에게 같은
   * 보고가 멘션 알림으로 새어 들어가지 않게(코멘트 알림 createCommentedAndFanOut 과 같은 규칙).
   *
   * @param state 알릴 상태 변화(없으면 null — 멘션만)
   * @param delegateCandidates [AI 담당 행의 assigned_by, 보고자] 순서(null 제외)
   * @param mentionedIds 보고 글에서 멘션된 사용자 id — 사람·AI 모두 받는다(WP-720, 다른 AI 에게 넘긴 일을 그 AI 가 알림으로 받아
   *     깨어난다). 열람 권한은 생성 경로가 거른다
   */
  @Transactional
  public void createAgentWorkNoticeAndFanOut(
      long issueId,
      long workerId,
      String state,
      List<Long> delegateCandidates,
      List<Long> mentionedIds) {
    List<Long> mentioned = mentionHydrator.filterExistingUserIds(mentionedIds);
    Long delegate = null;
    if (state != null) {
      switch (state) {
        case AgentWorkNoticeEvent.REVIEW ->
            delegate =
                notifyDelegate(
                    NotificationType.AI_REVIEW_REQUESTED,
                    issueId,
                    workerId,
                    state,
                    delegateCandidates);
        case AgentWorkNoticeEvent.FAILED, AgentWorkNoticeEvent.REJECTED ->
            delegate =
                notifyDelegate(
                    NotificationType.AI_WORK_FAILED, issueId, workerId, state, delegateCandidates);
        case AgentWorkNoticeEvent.AUTH_REQUIRED,
            AgentWorkNoticeEvent.BLOCKED,
            AgentWorkNoticeEvent.INPUT_REQUIRED -> {
          // 멘션된 사람까지 「답변 필요」 하나로 — 남은 멘션 알림이 없다.
          aiQuestion(issueId, mentioned, workerId, state);
          return;
        }
        default -> {
          // CANCELED·COMPLETED 등 — 상태 알림 없음(완료는 이슈 상태 변경 알림이 맡는다).
        }
      }
    }
    Long notified = delegate;
    List<Long> rest = mentioned.stream().filter(id -> !id.equals(notified)).toList();
    if (!rest.isEmpty()) {
      create(IssueNotice.of(NotificationType.ISSUE_CHAT_MENTION, workerId, issueId, null), rest);
    }
  }

  /**
   * 워크플로우 담당 바꾸기 알림(WP-2242) — 지금 노드의 새 담당 사람에게 ASSIGNED 를 만든다. 담당 바꾸기는 이슈 담당을 건드리지 않아 일반 담당 지정
   * 이벤트(IssueAssignedEvent)가 나가지 않으므로, 이슈 담당·워처가 아닌 새 담당 사람이 알 길이 이 알림뿐이다. 행위자 제외·열람 권한·알림 설정
   * 필터·푸시는 다른 이슈 알림과 같은 경로({@link #create})를 탄다.
   *
   * <p>담당 바꾸기 커밋 뒤 {@code NotificationDispatcher} 가 부른다(도메인 이벤트 {@code WorkflowAssigneesChanged}).
   *
   * @param actorId 담당을 바꾼 사람(알림에서 뺀다)
   */
  @Transactional
  public void createWorkflowAssignedAndFanOut(long issueId, List<Long> recipientIds, Long actorId) {
    create(
        IssueNotice.of(NotificationType.ASSIGNED, actorId, issueId, null),
        recipientIds,
        false,
        true);
  }

  /**
   * 워크플로우 되돌림 한도 알림(WP-1985, 설계 §10) — 한 노드에 되돌림이 아닌 방문이 maxVisits 이상이 된 진입마다 그 이슈 프로젝트의 활성 사람
   * OWNER 에게 WORKFLOW_VISIT_LIMIT 를 만든다. 모델에 「확인자」 표시가 없어 프로젝트를 책임지는 사람에게 보낸다. 행위자 제외·이슈 열람 가능·알림
   * 설정(ISSUE_AI_FAILED 줄) 필터와 푸시(ISSUE 분류)는 다른 이슈 알림과 같은 경로({@link #create})를 탄다.
   *
   * <p>OWNER 조회(project_member·RLS)는 이 트랜잭션 안에서 한다 — 커밋 뒤 비동기 스레드에서 테넌트 GUC 가 주입된 뒤 조회해야 한다.
   *
   * @param actorId 그 노드로 이동시킨 사람(알림에서 뺀다). 시스템 진입(일정 트리거 시작, WP-2185)이면 null
   */
  @Transactional
  public void createWorkflowVisitLimitAndFanOut(long issueId, Long actorId) {
    create(
        IssueNotice.of(NotificationType.WORKFLOW_VISIT_LIMIT, actorId, issueId, null),
        repo.findActiveHumanOwnerIds(issueId));
  }

  /**
   * 워크플로우 차례 타이머 알림(WP-1987) — 노드가 한 방문에서 오래 기다리면 REMIND(담당자) 또는 ESCALATE(관리자)를 행위자 없이 보낸다. 열람
   * 권한·설정 필터·푸시는 기존 create 경로 그대로. 노드·실행 상태는 건드리지 않는다.
   *
   * <p>타이머(REMIND·ESCALATE)는 방문 트랜잭션 안에서 동기로 부르고(표시 이벤트와 알림을 함께 커밋·롤백), 노드 진입(WORKFLOW_TURN,
   * WP-2267)은 이동 커밋 뒤 비동기 리스너의 새 트랜잭션에서 {@link #createWorkflowTurnEnteredAndFanOut} 을 거쳐 부른다. 어느
   * 쪽이든 SSE 는 {@link AfterCommit} 으로 그 트랜잭션 커밋 뒤에 보낸다.
   *
   * @param type WORKFLOW_TURN · WORKFLOW_TURN_REMIND · WORKFLOW_TURN_ESCALATE 만 허용
   * @throws IllegalArgumentException 그 밖의 종류
   */
  @Transactional
  public void createWorkflowTurnAndFanOut(
      NotificationType type, long issueId, List<Long> recipientIds) {
    if (!type.isWorkflowTurn()) {
      throw new IllegalArgumentException("워크플로우 차례 알림 종류가 아닙니다: " + type);
    }
    create(IssueNotice.of(type, null, issueId, null), recipientIds, false, true);
  }

  /**
   * 담당 AI 반응 없음 멈춤 알림(WP-2249) — 받는 사람은 이슈 담당 중 사람 + 프로젝트 관리자(타이머 에스컬레이션과 같은 {@link
   * #workflowManagerIds}), 중복 제거. 행위자 없음·열람 권한·설정(ISSUE_AI_FAILED 줄)·푸시(ISSUE)는 기존 create 경로 그대로.
   *
   * <p>감시의 방문 트랜잭션 안에서 동기로 불리므로(멈춤과 알림을 함께 커밋·롤백) SSE 는 그 커밋 뒤에 보낸다 — 타이머 알림과 같다.
   *
   * <p>멈춘 까닭(WP-3035) — 까닭이 오프라인({@link WorkflowNodeUnresponsive#CAUSE_OFFLINE})이면 알림 행의
   * agent_work_state 칸(AI 작업 상태 알림의 「원인 상태」 칸, 알림 응답의 {@code agentWorkState})에 그 값을 실어 웹·푸시가 「담당 AI
   * 오프라인」 문구를 고르게 한다. 그 밖의 까닭(PICKUP·SILENCE)·까닭 모름은 칸을 비워 둔다 — 기존 알림과 같은 모양이라 기존 「반응 없음」 문구 그대로다.
   */
  @Transactional
  public void createWorkflowUnresponsiveAndFanOut(long issueId, String cause) {
    Set<Long> recipients = new LinkedHashSet<>(repo.findHumanAssigneeIds(issueId));
    recipients.addAll(repo.findActiveHumanOwnerIds(issueId));
    IssueNotice notice =
        IssueNotice.of(NotificationType.WORKFLOW_UNRESPONSIVE, null, issueId, null);
    // 까닭이 오프라인·담당 없음(WP-3243)이면 알림 행에 실어 웹·푸시가 해당 문구를 고르게 한다.
    if (WorkflowNodeUnresponsive.CAUSE_OFFLINE.equals(cause)
        || WorkflowNodeUnresponsive.CAUSE_UNASSIGNED.equals(cause)) {
      notice = notice.withAgentWorkState(cause);
    }
    create(notice, List.copyOf(recipients), false, true);
  }

  /**
   * 반응 없음 멈춤이 풀리는 재개 트랜잭션 안에서(WP-2351 리뷰 후속) 그 이슈의 안 읽은 WORKFLOW_UNRESPONSIVE 알림 id 를 잡는다 — 그 순간
   * 커밋돼 보이는 알림만이라, 재개와 겹쳐 돈 감시 회차가 재개 뒤에 커밋한 새 「조치 필요」는 들지 않는다. 트랜잭션은 부른 쪽(재개)에 합류한다.
   */
  public List<Long> unresolvedWorkflowUnresponsiveIds(long issueId) {
    return repo.findUnreadIdsByIssueAndType(issueId, NotificationType.WORKFLOW_UNRESPONSIVE.name());
  }

  /**
   * 재개 트랜잭션 안에서 정리할 반응 없음 알림을 잡아 {@link UnresponsiveNoticesResolve} 로 발행한다(WP-2351 리뷰 후속) — 커밋 뒤 알림
   * 모듈의 비동기 리스너가 그 알림만 읽음으로 바꾼다. 잡을 것이 없으면 발행하지 않는다.
   *
   * <p>재개 트랜잭션에 세이브포인트(NESTED)로 들어간다 — 조회가 DB 에서 실패하면(문장 시간 초과 등) PostgreSQL 은 트랜잭션 전체를 중단 상태로
   * 만드는데, 세이브포인트로 되돌려 재개는 그대로 커밋되게 한다(부른 쪽이 예외를 잡아 넘긴다).
   */
  @Transactional(propagation = Propagation.NESTED)
  public void requestWorkflowUnresponsiveResolve(long tenantId, long issueId) {
    List<Long> ids = unresolvedWorkflowUnresponsiveIds(issueId);
    if (ids.isEmpty()) return;
    publisher.publishEvent(new UnresponsiveNoticesResolve(tenantId, issueId, ids));
  }

  /**
   * 반응 없음 멈춤이 풀렸을 때(WP-2351) 주어진(재개 때 잡아 둔) WORKFLOW_UNRESPONSIVE 알림 중 아직 안 읽은 것을 읽음으로 정리한다 — 멈춤이
   * 이미 해소됐는데 「조치 필요」가 남아 있지 않게. 이슈를 다시 훑지 않는다 — 정리할 알림은 {@link #unresolvedWorkflowUnresponsiveIds}
   * 가 재개 트랜잭션 안에서 잡아 둔 것뿐이다 — 재개 뒤 다시 멈춰 간 새 알림은 건드리지 않는다. 받는 사람마다 한 번씩 resource.changed 를 보내 다른
   * 탭·기기 알림 창을 갱신한다.
   *
   * @param notificationIds 재개 때 잡아 둔 안 읽은 WORKFLOW_UNRESPONSIVE 알림 id
   * @return 읽음으로 바꾼 알림 수
   */
  @Transactional
  public int resolveWorkflowUnresponsive(List<Long> notificationIds) {
    var rows = repo.markReadByIds(notificationIds);
    // 받는 사람별로 id 를 묶는다(등장 순서 유지).
    Map<Long, List<Long>> byRecipient = new LinkedHashMap<>();
    for (var row : rows) {
      byRecipient.computeIfAbsent(row.value1(), k -> new ArrayList<>()).add(row.value2());
    }
    byRecipient.forEach(changeNotifier::read);
    return rows.size();
  }

  /**
   * 워크플로우 사람 노드 진입 알림(WP-2267) — 노드 담당 중 사람만 남기고 제외 대상(이미 ASSIGNED 를 받은 사람·행위자)을 뺀 뒤 WORKFLOW_TURN
   * 을 행위자 없이 보낸다. AI 는 사람 필터로 걸러지고(AI 는 깨우기 경로가 따로 있다), 받을 사람이 없으면 아무것도 하지 않는다.
   *
   * @param assigneeIds 그 노드의 담당(사람·AI 섞임)
   * @param excludeIds 알림에서 뺄 사람 — 이번 담당 변경으로 이미 ASSIGNED 를 받은 사람, 진입을 일으킨 행위자
   */
  @Transactional
  public void createWorkflowTurnEnteredAndFanOut(
      long issueId, List<Long> assigneeIds, Set<Long> excludeIds) {
    // 제외 대상을 먼저 빼 사람 조회(DB)를 아낀다 — 남은 후보가 없으면 바로 끝낸다.
    List<Long> candidates = assigneeIds.stream().filter(id -> !excludeIds.contains(id)).toList();
    if (candidates.isEmpty()) return;
    List<Long> recipients = repo.filterHumanIds(candidates);
    if (recipients.isEmpty()) return;
    createWorkflowTurnAndFanOut(NotificationType.WORKFLOW_TURN, issueId, recipients);
  }

  /**
   * 이슈 프로젝트의 관리자(활성 사람 OWNER) — 타이머 에스컬레이션 수신자. issue 패키지가 notify repository 를 직접 쓰지 않도록 서비스로 연다.
   * RLS 대상이라 테넌트가 주입된 트랜잭션 안에서 부른다.
   */
  @Transactional(readOnly = true)
  public List<Long> workflowManagerIds(long issueId) {
    return repo.findActiveHumanOwnerIds(issueId);
  }

  /**
   * 검토 요청·실패 — 대체 규칙으로 고른 한 사람에게만 만들고, 설정 필터는 그 뒤 건다. 대리인은 firstReachableDelegate 가 이미 사람·이슈 열람 가능을
   * 확인했고 작업자는 AI(이벤트 계약)라, 열람·종류를 다시 조회하지 않고 설정 판정부터 한다. 고른 대리인을 돌려준다(없으면 null) — 설정으로 받지 않았어도 같은
   * 보고의 멘션 알림에서 뺀다.
   */
  private Long notifyDelegate(
      NotificationType type, long issueId, long workerId, String state, List<Long> candidates) {
    Long delegate = firstReachableDelegate(issueId, workerId, candidates);
    if (delegate == null) return null;
    IssueNotice n = IssueNotice.of(type, workerId, issueId, null).withAgentWorkState(state);
    List<Long> recipients =
        deliver(n, List.of(delegate), Map.of(delegate, UserKind.HUMAN, workerId, UserKind.AGENT));
    if (!recipients.isEmpty()) publishPush(n, PushCategory.ISSUE, recipients);
    return delegate;
  }

  /**
   * 후보 순서대로 작업자 본인이 아니고 사람(HUMAN)이며 이슈를 볼 수 있는 첫 사람. 없으면 null. filterHumanIds 는 id 순으로 돌려주므로 순서는 후보
   * 목록을 따라가며 집합으로만 확인한다.
   */
  private Long firstReachableDelegate(long issueId, long workerId, List<Long> candidates) {
    List<Long> others =
        candidates.stream().filter(Objects::nonNull).filter(id -> id != workerId).toList();
    if (others.isEmpty()) return null;
    Set<Long> humans = new HashSet<>(repo.filterHumanIds(others));
    Set<Long> readable =
        new HashSet<>(
            repo.filterCanReadIssue(issueId, others.stream().filter(humans::contains).toList()));
    return others.stream().filter(readable::contains).findFirst().orElse(null);
  }

  /**
   * 수신자 확정(null·actor 제외, 중복 제거, 이슈의 프로젝트를 볼 수 없는 사람 제외) → 알림 설정 필터 → batch insert → SSE fan-out.
   * 실제 insert 한 수신자를 돌려준다(빈 목록이면 아무것도 안 함).
   *
   * <p>조회 권한 필터(WP-501)는 여기 한 곳에서 건다 — 보고자·워처·멘션 등 어느 경로로 들어온 수신자든, 프로젝트에서 빠졌거나 처음부터 볼 수 없는 사람에게 알림
   * 행과 웹 푸시(이슈 제목 포함)를 만들지 않는다. 알림 설정 필터(WP-913)도 그 뒤에 건다. keepActor=true 면 행위자도 받는 사람에 남긴다(깨우기
   * 알림용).
   */
  private List<Long> insertAndFanOut(IssueNotice n, List<Long> recipientIds, boolean keepActor) {
    return insertAndFanOut(n, recipientIds, keepActor, false);
  }

  /** sseAfterCommit 은 {@link #deliver(IssueNotice, List, Map, boolean)} 로 그대로 넘긴다. */
  private List<Long> insertAndFanOut(
      IssueNotice n, List<Long> recipientIds, boolean keepActor, boolean sseAfterCommit) {
    List<Long> candidates =
        recipientIds.stream()
            .filter(Objects::nonNull)
            .distinct()
            .filter(id -> keepActor || !id.equals(n.actorId()))
            .toList();
    if (candidates.isEmpty()) return candidates;
    Set<Long> readable = new HashSet<>(repo.filterCanReadIssue(n.issueId(), candidates));
    // 후보 순서를 유지한다(푸시 묶음·테스트가 수신자 순서에 기대지 않지만 결정적으로 두려고).
    return deliver(
        n, candidates.stream().filter(readable::contains).toList(), Map.of(), sseAfterCommit);
  }

  /**
   * 수신자가 확정된(actor 제외·열람 가능) 뒤의 생성 — 알림 설정 필터 → batch insert → SSE fan-out. knownKinds 는 호출자가 이미 아는
   * 사용자 종류(설정 판정이 다시 조회하지 않게).
   */
  private List<Long> deliver(
      IssueNotice n, List<Long> readableRecipients, Map<Long, String> knownKinds) {
    return deliver(n, readableRecipients, knownKinds, false);
  }

  /**
   * sseAfterCommit=true 면 SSE 전송만 커밋 뒤로 미룬다. 페이로드(이슈 키 조회 — DB)는 커밋 전에 만든다 — {@link AfterCommit} 콜백
   * 안에서는 DB 를 쓰지 않아야 한다.
   */
  private List<Long> deliver(
      IssueNotice n,
      List<Long> readableRecipients,
      Map<Long, String> knownKinds,
      boolean sseAfterCommit) {
    List<Long> recipients = allowed(readableRecipients, n.type(), n.actorId(), knownKinds);
    if (recipients.isEmpty()) return recipients;
    repo.insertBatch(
        recipients,
        n.type(),
        n.actorId(),
        n.issueId(),
        n.commentId(),
        n.statusName(),
        n.agentWorkState(),
        n.actorLabel());
    // 페이로드는 경량(클라가 수신 즉시 쿼리 invalidate). 상세는 REST 재조회. 이슈 키는 외부 AI 가 맡은 프로젝트의 알림에만 깨어나도록 거르는
    // 데 쓴다(WP-720).
    Map<String, Object> payload = issuePayload(n);
    if (sseAfterCommit) {
      // 커밋 뒤 콜백의 예외는 TransactionTemplate 밖으로 번져 이미 커밋된 일을 「실패」로 보이게 한다 — SSE 실패는 여기서 로그만 남긴다
      // (알림 행은 이미 커밋됐고 웹은 다음 조회에서 받는다).
      AfterCommit.run(
          () -> {
            try {
              registry.fanOut(recipients, "notify.created", payload);
            } catch (RuntimeException e) {
              log.warn("[notify] 커밋 뒤 알림 SSE 전송 실패 type={} issueId={}", n.type(), n.issueId(), e);
            }
          });
    } else {
      registry.fanOut(recipients, "notify.created", payload);
    }
    return recipients;
  }

  /** 이슈 알림 SSE 페이로드 — 종류·이슈 id 에 이슈 키(이슈가 사라졌으면 키 없이). 프로젝트는 키의 앞부분이다. */
  private Map<String, Object> issuePayload(IssueNotice n) {
    Map<String, Object> payload = new HashMap<>();
    payload.put("type", n.type().name());
    payload.put("issueId", n.issueId());
    issueInfo
        .findIssue(n.issueId())
        .ifPresent(i -> payload.put("issueKey", i.projectKey() + "-" + i.number()));
    return payload;
  }

  /**
   * 그 알림을 받겠다고 설정한 수신자만(순서 유지). 알림 종류 → 설정 줄, 행위자 kind → 칸은 NotificationSettingService 가 정하고, AGENT
   * 수신자는 설정과 무관하게 남는다. 모든 생성 경로가 이 한 메서드로 걸러 경로마다 규칙이 갈라지지 않게 한다.
   */
  private List<Long> allowed(
      List<Long> recipients, NotificationType type, Long actorId, Map<Long, String> knownKinds) {
    if (recipients.isEmpty()) return recipients;
    return settings.filterRecipients(
        recipients, NotificationSettingItem.of(type), actorId, knownKinds);
  }

  /** 단건 경로(캘린더·노트·리마인더)용 — 그 한 사람이 이 알림을 받겠다고 설정했는지. */
  private boolean allowedOne(long recipientId, NotificationType type, Long actorId) {
    return !allowed(List.of(recipientId), type, actorId, Map.of()).isEmpty();
  }

  /** 이슈 알림 푸시. 테넌트가 없으면(비정상 경로) 푸시만 건너뛴다 — 푸시 때문에 인박스 insert 가 롤백되면 안 되므로 require() 금지. */
  private void publishPush(IssueNotice n, PushCategory category, List<Long> recipients) {
    Long tenantId = TenantContext.get();
    if (tenantId == null) return;
    publisher.publishEvent(
        new InboxPushRequestedEvent(
            tenantId,
            n.type(),
            category,
            recipients,
            n.actorId(),
            n.issueId(),
            null,
            null,
            null,
            n.statusName(),
            n.agentWorkState(),
            null,
            false,
            n.actorLabel()));
  }

  /** 이슈 밖 알림(일정·노트·리마인더·계정) 푸시 — eventTitle 없이 보내는 대부분의 경로용으로, 아래 7인자에 null 을 넘긴다. */
  private void publishPush(
      NotificationType type,
      PushCategory category,
      List<Long> recipients,
      Long actorId,
      Long eventId,
      Long wikiPageId) {
    publishPush(type, category, recipients, actorId, eventId, wikiPageId, null);
  }

  /**
   * 이슈 밖 알림 푸시 — eventId·wikiPageId 중 해당하는 것만 싣고, 푸시 문구에 쓸 eventTitle 이 있으면 함께 싣는다(새 앱 연결은 앱 이름,
   * WP-1686). 테넌트 없으면 건너뛴다(위와 같은 이유).
   */
  private void publishPush(
      NotificationType type,
      PushCategory category,
      List<Long> recipients,
      Long actorId,
      Long eventId,
      Long wikiPageId,
      String eventTitle) {
    Long tenantId = TenantContext.get();
    if (tenantId == null) return;
    publisher.publishEvent(
        new InboxPushRequestedEvent(
            tenantId, type, category, recipients, actorId, null, eventId, wikiPageId, eventTitle));
  }

  /**
   * 워처 조회 + 알림 생성 + fan-out 을 단일 트랜잭션 안에서 수행한다.
   *
   * <p>NotificationDispatcher 의 @Async AFTER_COMMIT 핸들러가 이 메서드를 호출하면, 이 메서드가 시작하는 트랜잭션 doBegin 시점에
   * TenantContext 가 워커 스레드에 복원(TaskDecorator 에 의해)되어 TenantAwareTransactionManager 가
   * GUC(app.tenant_id) 를 올바르게 주입한다. 결과적으로 RLS 보호 테이블(issue_watcher)의 조회가 올바른 테넌트 스코프에서 실행된다.
   *
   * <p>assignees 는 이벤트 페이로드(같은 트랜잭션에서 확정된 값), 워처는 이 트랜잭션 내 조회.
   */
  @Transactional
  public void createWithWatchersAndFanOut(
      NotificationType type,
      long issueId,
      List<UserSummary> assignees,
      Long actorId,
      Long commentId) {
    createWithWatchersAndFanOut(type, issueId, assignees, actorId, commentId, null);
  }

  /**
   * {@link #createWithWatchersAndFanOut(NotificationType, long, List, Long, Long)} + 상태 이름(WP-869).
   * 상태 변경 알림은 새 상태 이름을 알림 행·푸시에 실어 「상태를 '검토 중'으로 변경했습니다」로 보이게 한다(조사는 받침에 맞춘다).
   */
  @Transactional
  public void createWithWatchersAndFanOut(
      NotificationType type,
      long issueId,
      List<UserSummary> assignees,
      Long actorId,
      Long commentId,
      String statusName) {
    createWithWatchersAndFanOut(type, issueId, assignees, actorId, commentId, statusName, null);
  }

  /**
   * 위 + 연동 행위자 라벨(WP-2367). 연동(GitLab 등)이 낸 상태 변경은 행위자 사용자가 없어, 알림 행에 라벨을 남겨 목록·푸시가 「시스템」 대신
   * 「GitLab 연동」을 보이게 한다. 라벨이 null 이면 위 오버로드와 같다.
   */
  @Transactional
  public void createWithWatchersAndFanOut(
      NotificationType type,
      long issueId,
      List<UserSummary> assignees,
      Long actorId,
      Long commentId,
      String statusName,
      String actorLabel) {
    create(
        IssueNotice.of(type, actorId, issueId, commentId)
            .withStatusName(statusName)
            .withActorLabel(actorLabel),
        assigneesAndWatchers(issueId, assignees));
  }

  /**
   * 코멘트 알림(WP-650) — 본문에서 멘션된 사람·AI 에게 ISSUE_COMMENT_MENTION(푸시 MENTION), 나머지 담당자 ∪ 워처에게 COMMENTED.
   * 멘션된 사람은 COMMENTED 에서 빼 한 사람에 1건만 만든다. 볼 수 없는 사람·작성자 제외·알림 설정 필터는 insertAndFanOut 이 그대로 건다. 워처
   * 구독은 하지 않는다(이슈 챗 멘션과 같음).
   *
   * @param mentionedIds 코멘트 본문의 멘션 토큰 id(존재 미검증 — 여기서 있는 사용자만 남긴다. 사람·AI 모두 받는다, WP-720)
   */
  @Transactional
  public void createCommentedAndFanOut(
      long issueId,
      List<UserSummary> assignees,
      List<Long> mentionedIds,
      Long actorId,
      Long commentId) {
    List<Long> mentionCandidates = mentionHydrator.filterExistingUserIds(mentionedIds);
    IssueNotice mention =
        IssueNotice.of(NotificationType.ISSUE_COMMENT_MENTION, actorId, issueId, commentId);
    List<Long> mentioned = insertAndFanOut(mention, mentionCandidates, false);
    if (!mentioned.isEmpty()) publishPush(mention, PushCategory.MENTION, mentioned);
    List<Long> others = new ArrayList<>(assigneesAndWatchers(issueId, assignees));
    // 실제로 멘션 알림을 받은 사람이 아니라 설정 필터 전 멘션 후보를 뺀다 — 「나를 멘션」을 끈 담당자에게 같은 코멘트가 COMMENTED 로 새어 들어가지
    // 않게(그 코멘트는 그 사람에게 멘션 알림이고, 끈 이상 아무 알림도 오지 않아야 한다). 작성자·볼 수 없는 사람은 어차피 COMMENTED 에서도 빠진다.
    others.removeAll(mentionCandidates);
    create(IssueNotice.of(NotificationType.COMMENTED, actorId, issueId, commentId), others);
  }

  /** 담당자(이벤트 페이로드) ∪ 워처. 트랜잭션 내에서 조회 — TenantAwareTransactionManager 가 GUC 를 주입한 후이므로 RLS 정책 통과. */
  private List<Long> assigneesAndWatchers(long issueId, List<UserSummary> assignees) {
    List<Long> ids = new ArrayList<>();
    if (assignees != null) assignees.forEach(u -> ids.add(u.id()));
    ids.addAll(watcherRepo.findUserIdsByIssue(issueId));
    return ids;
  }

  /**
   * 캘린더 참석자 알림 — 초대(CALENDAR_INVITED) 또는 RSVP 변경(CALENDAR_RSVP_CHANGED). actor==recipient 이면 자기 자신
   * 알림 스킵. insert 후 동일 수신자에게 SSE fan-out. RSVP 변경은 안 읽은 같은 응답자 알림이 있으면 합친다(WP-2372).
   */
  @Transactional
  public void createEventNotificationAndFanOut(
      long recipientId, NotificationType type, long actorId, long eventId) {
    // 본인 행위 → 자기 자신에게 알림 없음
    if (actorId == recipientId) return;
    if (!allowedOne(recipientId, type, actorId)) return;
    // RSVP 응답 알림은 안 읽은 같은 응답자·같은 일정 알림이 있으면 새로 만들지 않고 그 알림을 맨 위로 올린다(WP-2372) — 응답을 여러 번 바꿔도
    // 목록은 한 줄. 합쳐도 푸시는 보낸다: 여기 오는 합침은 늘 실제 응답 변경(거절→수락 등)이라 주최자가 모바일에서도 바뀐 응답을 알아야 한다(WP-2372 리뷰
    // 후속).
    boolean merged = false;
    if (type == NotificationType.CALENDAR_RSVP_CHANGED) {
      // 같은 (수신자·응답자·일정) 의 거의 동시 변경이 서로의 갱신 0건을 보고 둘 다 insert 하지 않게 이 키로 줄 세운다 — 트랜잭션이 끝나면 풀린다.
      repo.lockEventNotificationKey(recipientId, type, actorId, eventId);
      merged = repo.refreshUnreadEventNotification(recipientId, type, actorId, eventId) > 0;
    }
    if (!merged) repo.insertEventNotification(recipientId, type, actorId, eventId);
    registry.fanOut(
        List.of(recipientId), "notify.created", Map.of("type", type.name(), "eventId", eventId));
    publishPush(type, PushCategory.of(type), List.of(recipientId), actorId, eventId, null);
  }

  /**
   * 노트 공유 알림(WP-579) — WIKI_SHARED(새로 지정된 사람)·WIKI_SHARE_ACCESS_REQUESTED(공유한
   * 사람)·WIKI_SHARE_ACCESS_APPROVED (요청자) 한 건. actor==recipient 면 자기 자신 알림은 만들지 않는다. insert 후 SSE
   * fan-out 과 푸시 이벤트를 낸다.
   *
   * @param message 공유한 사람이 덧붙인 메시지(WIKI_SHARED 만, 없으면 null)
   */
  @Transactional
  public void createWikiShareNotificationAndFanOut(
      long recipientId, NotificationType type, long actorId, long pageId, String message) {
    if (actorId == recipientId) return;
    if (!allowedOne(recipientId, type, actorId)) return;
    repo.insertWikiShareNotification(recipientId, type, actorId, pageId, message);
    registry.fanOut(
        List.of(recipientId), "notify.created", Map.of("type", type.name(), "wikiPageId", pageId));
    publishPush(type, PushCategory.of(type), List.of(recipientId), actorId, null, pageId);
  }

  /** 받는 사람이 모두 사람일 때 {@link #allowed} 에 줄 종류 표 — 받는 사람의 종류를 다시 조회하지 않게 한다. */
  private static Map<Long, String> humanKinds(List<Long> userIds) {
    return userIds.stream()
        .collect(Collectors.toMap(id -> id, id -> UserKind.HUMAN, (first, second) -> first));
  }

  /**
   * 게시판 글 알림(새 글 WP-3158·필독 다시 알림 WP-3167) — 받는 사람(게시판이 정한 사람들)에 알림 설정 필터를 걸고 한 문장으로 모두 넣은 뒤
   * SSE·푸시.
   *
   * @param type BOARD_POST_CREATED 또는 BOARD_POST_REMINDED — 설정 줄이 종류마다 다르다
   * @param recipientIds 받지 않을 사람(보낸 사람·AI 등)을 이미 뺀 목록
   */
  @Transactional
  public void createBoardPostAndFanOut(
      NotificationType type, List<Long> recipientIds, long actorId, long boardId, long postId) {
    // 받는 사람은 이미 사람만이라 종류 조회는 보낸 사람 한 명분이면 된다.
    List<Long> recipients = allowed(recipientIds, type, actorId, humanKinds(recipientIds));
    if (recipients.isEmpty()) return;
    repo.insertBoardPostNotifications(recipients, type, actorId, postId);
    registry.fanOut(
        recipients,
        "notify.created",
        Map.of("type", type.name(), "boardId", boardId, "boardPostId", postId));
    Long tenantId = TenantContext.get();
    if (tenantId == null) return;
    publisher.publishEvent(
        InboxPushRequestedEvent.boardPost(tenantId, type, recipients, actorId, postId));
  }

  /** 글 초안 확인 부탁(WP-3169) — 확인할 사람 한 명에게 알림 설정을 거쳐 넣고 SSE·푸시. 나에게 온 부탁이라 게시판 새 글 알림 끄기는 보지 않는다. */
  @Transactional
  public void createBoardDraftAndFanOut(long reviewerId, long actorId, long boardId, long draftId) {
    NotificationType type = NotificationType.BOARD_POST_DRAFT_REVIEW;
    // 확인할 사람은 게시판이 사람만 지정한다(AI 수신자는 설정과 무관하게 남는 규칙을 타지 않게 종류를 알려 준다).
    if (allowed(List.of(reviewerId), type, actorId, Map.of(reviewerId, UserKind.HUMAN)).isEmpty()) {
      return;
    }
    repo.insertBoardDraftNotification(reviewerId, actorId, draftId);
    registry.fanOut(
        List.of(reviewerId),
        "notify.created",
        Map.of("type", type.name(), "boardId", boardId, "boardPostDraftId", draftId));
    Long tenantId = TenantContext.get();
    if (tenantId == null) return;
    publisher.publishEvent(
        InboxPushRequestedEvent.boardDraft(tenantId, reviewerId, actorId, draftId));
  }

  /**
   * 결재 알림(WP-3196) — 받는 사람(결재가 정해 이미 행위자를 뺀 사람들)에 알림 설정 필터를 걸고 한 문장으로 모두 넣은 뒤 SSE·푸시.
   *
   * @param type APPROVAL_* 여섯 종류 중 하나 — 설정 줄이 종류마다 다르다
   * @param actorId 행위자, 결재자 처리 불가 알림은 null(「사람이」 칸으로 판정)
   */
  @Transactional
  public void createApprovalAndFanOut(
      NotificationType type, List<Long> recipientIds, Long actorId, long documentId) {
    // 받는 사람은 결재선·기안자라 사람이다 — 종류 조회는 행위자 한 명분이면 된다.
    List<Long> recipients = allowed(recipientIds, type, actorId, humanKinds(recipientIds));
    if (recipients.isEmpty()) return;
    repo.insertApprovalNotifications(recipients, type, actorId, documentId);
    registry.fanOut(
        recipients,
        "notify.created",
        Map.of("type", type.name(), "approvalDocumentId", documentId));
    Long tenantId = TenantContext.get();
    if (tenantId == null) return;
    publisher.publishEvent(
        InboxPushRequestedEvent.approval(tenantId, type, recipients, actorId, documentId));
  }

  /**
   * 개인 비서 연결 회수 알림(WP-1170) — 주인이 아닌 사람이 주인의 개인 비서 AI 연결을 회수했을 때 주인에게. 내 비서가 멈춘 것을 알리는 계정 알림이라 알림
   * 설정과 무관하게 늘 보낸다(설정 줄이 없다). 주인이 직접 회수하면(actor==recipient) 만들지 않는다. insert 후 SSE fan-out·푸시.
   */
  @Transactional
  public void createPersonalAssistantRevokedAndFanOut(long ownerId, long actorId) {
    if (actorId == ownerId) return;
    NotificationType type = NotificationType.PERSONAL_ASSISTANT_REVOKED;
    repo.insertAccountNotice(ownerId, type, actorId, null);
    registry.fanOut(List.of(ownerId), "notify.created", Map.of("type", type.name()));
    publishPush(type, PushCategory.of(type), List.of(ownerId), actorId, null, null);
  }

  /**
   * 개인 비서 Gen:iA 로그인 만료 7일 전 알림(WP-2175) — 만료 시각 7일 전 자격증명 주인에게 1회. 같은 만료(자격증명+만료 시각)에는 발송 이력 테이블이
   * 막아 다시 보내지 않으므로(스케줄러가 이력 확인 후 이 메서드를 부른다), 이 메서드 자체는 매번 1건을 만든다. 내 비서 로그인을 알리는 계정 알림이라 알림 설정과
   * 무관하게 늘 보낸다(설정 줄이 없다). 행위자는 없고 message 에 만료일({@code yyyy-MM-dd})이 들어간 완성 문장을 싣는다. insert 후 SSE
   * fan-out·푸시.
   *
   * @param ownerId 알림을 받는 자격증명 주인
   * @param expiresOn 로그인 만료일(yyyy-MM-dd) — 문구의 날짜 자리
   */
  @Transactional
  public void createPersonalAssistantLoginExpiringAndFanOut(long ownerId, String expiresOn) {
    // 만료일이 null 이면 사용자 문구에 "null" 이 박힌다 — 호출부(스케줄러)가 날짜를 빠뜨렸을 때 여기서 먼저 막는다.
    Objects.requireNonNull(expiresOn, "expiresOn(로그인 만료일 yyyy-MM-dd) 필수");
    NotificationType type = NotificationType.PERSONAL_ASSISTANT_LOGIN_EXPIRING;
    repo.insertAccountNotice(
        ownerId, type, null, "개인 비서 Gen:iA 로그인이 " + expiresOn + " 만료됩니다 — 지금 다시 로그인하면 끊기지 않습니다");
    registry.fanOut(List.of(ownerId), "notify.created", Map.of("type", type.name()));
    publishPush(type, PushCategory.of(type), List.of(ownerId), null, null, null);
  }

  /**
   * 개인 비서 Gen:iA 로그인 만료 알림(WP-2175) — 만료 시점에 자격증명 주인에게 1회. 같은 만료(자격증명+만료 시각)에는 발송 이력 테이블이 막아 다시 보내지
   * 않으므로(스케줄러가 이력 확인 후 이 메서드를 부른다), 이 메서드 자체는 매번 1건을 만든다. 내 비서 로그인을 알리는 계정 알림이라 알림 설정과 무관하게 늘
   * 보낸다(설정 줄이 없다). 만료일은 문구에 없다(별도 인자 없음). insert 후 SSE fan-out·푸시.
   */
  @Transactional
  public void createPersonalAssistantLoginExpiredAndFanOut(long ownerId) {
    NotificationType type = NotificationType.PERSONAL_ASSISTANT_LOGIN_EXPIRED;
    repo.insertAccountNotice(
        ownerId, type, null, "개인 비서 Gen:iA 로그인이 만료됐습니다 — 다시 로그인해야 비서를 쓸 수 있습니다");
    registry.fanOut(List.of(ownerId), "notify.created", Map.of("type", type.name()));
    publishPush(type, PushCategory.of(type), List.of(ownerId), null, null, null);
  }

  /**
   * AI 사용 한도 대기 알림(WP-2108) — AI 가 사용 한도에 걸려 쉬기 시작했을 때 수신자마다 1건. 범위(scope)에 따른 설정 줄(WP-2236, 내 AI
   * 비서 / AI 계정·공통 비서)과 AI 앱 스위치로 수신자를 먼저 거른다(AI 수신자는 늘 받음). 모두 걸러지면 insert·SSE·푸시 모두 하지 않는다. scope
   * 는 status_name 칸에, 서버가 만든 본문은 message 에 싣는다. insert 후 SSE fan-out·푸시(본문·scope 를 이벤트의
   * eventTitle·statusName 칸으로 넘긴다).
   */
  @Transactional
  public void createAiLimitWaitAndFanOut(
      List<Long> allRecipientIds, Long actorId, String scope, String message) {
    if (allRecipientIds == null || allRecipientIds.isEmpty()) return;
    // 범위별 설정 줄·앱 스위치로 거른다 — 비면 아무것도 넣지 않는다.
    List<Long> recipientIds =
        settings.filterRecipients(
            allRecipientIds, NotificationSettingItem.forLimitScope(scope), actorId);
    if (recipientIds.isEmpty()) return;
    NotificationType type = NotificationType.AI_ASSISTANT_LIMIT_WAIT;
    for (long recipientId : recipientIds) {
      repo.insertAiLimitWaitNotice(recipientId, actorId, scope, message);
    }
    registry.fanOut(recipientIds, "notify.created", Map.of("type", type.name()));
    Long tenantId = TenantContext.get();
    // 테넌트 없으면 푸시를 건너뛴다(다른 이슈 밖 알림 푸시와 같은 이유 — 어느 워크스페이스로 보낼지 모른다).
    if (tenantId == null) return;
    publisher.publishEvent(
        new InboxPushRequestedEvent(
            tenantId,
            type,
            PushCategory.of(type),
            recipientIds,
            actorId,
            null,
            null,
            null,
            message,
            scope));
  }

  /**
   * AI 실행 환경 노드 디스크 압박 알림(WP-2361) — 관리자 수신자마다 1건. 관리자 전용 설정 줄(AGENT_NODE_DISK)과 AI 앱 스위치로 먼저 거르고,
   * 모두 걸러지면 insert·SSE·푸시 모두 하지 않는다. 행위자 없는 시스템 알림이라 message(서버가 만든 본문)만 싣는다. insert 후 SSE
   * fan-out·푸시(본문을 이벤트의 eventTitle 칸, 기기 알림 묶음 키 pushKey 를 statusName 칸으로 넘긴다 — AI 사용 한도 알림이 scope
   * 를 그 칸에 싣는 것과 같은 방식).
   */
  @Transactional
  public void createAgentNodeDiskAndFanOut(
      List<Long> allRecipientIds, String message, String pushKey) {
    if (allRecipientIds == null || allRecipientIds.isEmpty()) return;
    List<Long> recipientIds =
        settings.filterRecipients(allRecipientIds, NotificationSettingItem.AGENT_NODE_DISK, null);
    if (recipientIds.isEmpty()) return;
    NotificationType type = NotificationType.AGENT_NODE_DISK;
    for (long recipientId : recipientIds) {
      repo.insertAccountNotice(recipientId, type, null, message);
    }
    registry.fanOut(recipientIds, "notify.created", Map.of("type", type.name()));
    Long tenantId = TenantContext.get();
    // 테넌트 없으면 푸시를 건너뛴다(어느 워크스페이스로 보낼지 모른다).
    if (tenantId == null) return;
    publisher.publishEvent(
        new InboxPushRequestedEvent(
            tenantId,
            type,
            PushCategory.of(type),
            recipientIds,
            null,
            null,
            null,
            null,
            message,
            pushKey));
  }

  /**
   * 새 앱 연결 알림(WP-1686) — OAuth 로 앱이 새로 연결됐을 때 연결한 본인에게. 내가 하지 않은 연결을 알아채게 하는 계정 알림이라 알림 설정과 무관하게 늘
   * 보낸다(설정 줄이 없다). 행위자는 없고 앱 이름은 message 에 싣는다. 푸시 문구에 앱 이름이 필요해 이벤트의 eventTitle 칸으로 넘긴다. insert 후
   * SSE fan-out·푸시.
   */
  @Transactional
  public void createOAuthAppConnectedAndFanOut(long userId, String clientName) {
    NotificationType type = NotificationType.OAUTH_APP_CONNECTED;
    repo.insertAccountNotice(userId, type, null, clientName);
    registry.fanOut(List.of(userId), "notify.created", Map.of("type", type.name()));
    publishPush(type, PushCategory.of(type), List.of(userId), null, null, null, clientName);
  }

  /**
   * 메일 발송 실패 알림(WP-1786) — 보낼 대기열의 메일이 나가지 못했거나(unknown=false, 「메일을 보내지 못함」) 발송 중 멈춰 결과를 모를
   * 때(unknown=true, 「보냈는지 확인하지 못함 — 보낸편지함을 확인해 주세요」) 보낸 본인에게. 내 메일이 안 나간 것을 알리는 계정 알림이라 알림 설정과 무관하게
   * 늘 보낸다(설정 줄이 없다). 행위자는 없고 message=메일 제목(비었으면 「(제목 없음)」), mail_draft_id=그 임시보관 — 웹이 눌러 그 임시보관을 쓰기
   * 창으로 연다. insert 후 SSE fan-out·푸시(제목·변형·임시보관 id 를 이벤트에 싣는다).
   *
   * <p>이 메서드는 동기 리스너가 대기열의 상태 전환 트랜잭션 안에서 부른다(다른 알림처럼 AFTER_COMMIT 비동기가 아니다). 그래서 SSE {@code
   * notify.created} 는 {@link AfterCommit} 으로 커밋 뒤에 보낸다(코드 리뷰) — 커밋 전에 보내면 웹이 아직 보이지 않는 알림을 다시 읽어
   * 놓치거나, 롤백된 알림을 알린다. 푸시 이벤트는 받는 쪽(PushDispatcher)이 이미 AFTER_COMMIT 이다.
   */
  @Transactional
  public void createMailSendFailedAndFanOut(
      long userId, long draftId, String subject, boolean unknown) {
    NotificationType type = NotificationType.MAIL_SEND_FAILED;
    String title = subject == null || subject.isBlank() ? "(제목 없음)" : subject;
    repo.insertMailSendFailed(userId, draftId, title, unknown);
    // 커밋 뒤에만 알린다 — 다른 알림이 AFTER_COMMIT 핸들러에서 insert 뒤 보내는 것과 같은 순서(커밋된 알림만 알린다).
    AfterCommit.run(
        () -> registry.fanOut(List.of(userId), "notify.created", Map.of("type", type.name())));
    Long tenantId = TenantContext.get();
    // 테넌트 없으면 푸시를 건너뛴다(다른 이슈 밖 알림 푸시와 같은 이유 — 어느 워크스페이스로 보낼지 모른다).
    if (tenantId == null) return;
    publisher.publishEvent(
        new InboxPushRequestedEvent(
            tenantId,
            type,
            PushCategory.of(type),
            List.of(userId),
            null,
            null,
            null,
            null,
            title,
            null,
            null,
            draftId,
            unknown));
  }

  /**
   * 회신 대기 지연 알림(WP-2394) — 이슈로 담은 회신 대기 할 일이 3영업일 동안 답을 받지 못했을 때 그 주인에게. 내가 담은 일의 놓침을 한 번 알리는 계정
   * 알림이라 알림 설정과 무관하게 늘 보낸다(설정 줄이 없다). 행위자·이슈 id 는 없고 message=제안 제목(비었으면 「(제목 없음)」) — 웹은 이 유형을 할 일
   * 화면 「담은 할 일」 탭으로 연다. insert 후 SSE fan-out·푸시(제목을 eventTitle 칸에 싣는다).
   *
   * <p>{@link #createMailSendFailedAndFanOut} 처럼 동기 리스너가 메일 감시의 지연 표시 트랜잭션 안에서 부른다 — 그래서 SSE 는
   * {@link AfterCommit} 으로 커밋 뒤에 보낸다. 푸시 이벤트는 받는 쪽(PushDispatcher)이 이미 AFTER_COMMIT 이다.
   */
  @Transactional
  public void createMailTodoDelayedAndFanOut(long userId, String title) {
    NotificationType type = NotificationType.MAIL_TODO_DELAYED;
    String message = title == null || title.isBlank() ? "(제목 없음)" : title;
    repo.insertAccountNotice(userId, type, null, message);
    AfterCommit.run(
        () -> registry.fanOut(List.of(userId), "notify.created", Map.of("type", type.name())));
    // 테넌트 없으면 푸시를 건너뛴다(어느 워크스페이스로 보낼지 모른다 — 다른 이슈 밖 알림과 같은 이유).
    publishPush(type, PushCategory.of(type), List.of(userId), null, null, null, message);
  }

  /**
   * 일정 변경·취소 알림(WP-712) — 주최자가 시간·장소를 바꿨거나 일정을 지웠을 때 참석자에게. 알림 행에 그때의 제목·시작 시각을 남긴다(취소는 가리킬 일정이 없어
   * eventId=null). 행위자 본인은 받지 않는다. insert 후 SSE fan-out·푸시.
   */
  @Transactional
  public void createEventNoticesAndFanOut(
      List<Long> recipientIds,
      NotificationType type,
      long actorId,
      Long eventId,
      String eventTitle,
      OffsetDateTime eventStartsAt) {
    List<Long> recipients =
        allowed(
            recipientIds.stream().filter(id -> id != actorId).distinct().toList(),
            type,
            actorId,
            Map.of());
    if (recipients.isEmpty()) return;
    for (long recipientId : recipients) {
      repo.insertEventNotice(recipientId, type, actorId, eventId, eventTitle, eventStartsAt);
    }
    // eventId 가 null 일 수 있어 Map.of 대신 type 만 싣는다 — 클라는 수신 즉시 목록을 다시 읽는다.
    registry.fanOut(recipients, "notify.created", Map.of("type", type.name()));
    Long tenantId = TenantContext.get();
    if (tenantId == null) return;
    publisher.publishEvent(
        new InboxPushRequestedEvent(
            tenantId,
            type,
            PushCategory.of(type),
            recipients,
            actorId,
            null,
            eventId,
            null,
            eventId == null ? eventTitle : null));
  }

  /**
   * 캘린더 리마인더 알림 — 수신자=일정 소유자 1인, actor 없음. insert 후 동일 수신자에게 SSE fan-out. (이슈 경로와 분리 — issue_id 없는
   * 알림을 안전히 생성하고 Map.of NPE 회피)
   */
  @Transactional
  public void createReminderAndFanOut(long recipientId, long eventId) {
    // 행위자 없음 → 「사람이」 칸으로 판정.
    if (!allowedOne(recipientId, NotificationType.REMINDER, null)) return;
    repo.insertReminder(recipientId, eventId);
    registry.fanOut(
        List.of(recipientId), "notify.created", Map.of("type", "REMINDER", "eventId", eventId));
    publishPush(
        NotificationType.REMINDER,
        PushCategory.CALENDAR,
        List.of(recipientId),
        null,
        eventId,
        null);
  }

  @Transactional(readOnly = true)
  public List<NotificationResponse> listRecent(long recipientId, int limit, long offset) {
    return listRecent(recipientId, limit, offset, null);
  }

  /**
   * 목록의 keyset 쪽(WP-2373) — cursor(마지막 행의 created_at·id)가 있으면 그보다 뒤인 행만 주고 offset 은 무시한다. null 이면
   * offset.
   */
  @Transactional(readOnly = true)
  public List<NotificationResponse> listRecent(
      long recipientId, int limit, long offset, NotificationCursor cursor) {
    // 지금 볼 수 없는 프로젝트의 이슈 알림은 빼고 준다(WP-491) — 프로젝트에서 빠진 뒤에도 예전 알림이 바뀐 제목을 보여 주던 문제.
    return repo.listRecent(
        recipientId, isAdmin(recipientId), isBoardManager(recipientId), limit, offset, cursor);
  }

  /**
   * 보관함(WP-1690) — 목록과 같은 보이기 조건(ADMIN 갈래 포함)으로 보관한 알림을 최근 보관순으로 준다. keyset 쪽(WP-2373): cursor(마지막
   * 행의 archived_at·id)가 있으면 그보다 뒤인 행만 주고 offset 은 무시한다.
   */
  @Transactional(readOnly = true)
  public List<NotificationResponse> listArchived(
      long recipientId, int limit, long offset, NotificationCursor cursor) {
    return repo.listArchived(
        recipientId, isAdmin(recipientId), isBoardManager(recipientId), limit, offset, cursor);
  }

  @Transactional(readOnly = true)
  public long countUnread(long recipientId) {
    return repo.countUnread(recipientId, isAdmin(recipientId), isBoardManager(recipientId));
  }

  /** ADMIN 은 비개인 프로젝트를 모두 볼 수 있다(ProjectAccessGuard 와 같은 우회 규칙). */
  private boolean isAdmin(long userId) {
    return permissionChecker.userHasRole(userId, "ADMIN");
  }

  /** 게시판 관리 권한 — 게시판 알림의 읽기 판정(WP-3158)에 넘긴다. 행마다가 아니라 조회 한 번에 한 번 구한다. */
  private boolean isBoardManager(long userId) {
    return permissionChecker.hasPermission(userId, BoardAccess.MANAGE_PERMISSION);
  }

  /** 단건 읽음. 실제로 바뀐 경우(>0)에만 다른 탭·기기에 resource.changed 를 발행한다. */
  @Transactional
  public int markRead(long recipientId, long id) {
    int n = repo.markRead(recipientId, id);
    if (n > 0) changeNotifier.read(recipientId, List.of(id));
    return n;
  }

  /** 한 이슈의 내 알림을 모두 읽음으로 — AI 가 그 이슈를 처리한 뒤 한 번에 읽음 처리한다(WP-720). 바뀐 것이 있을 때만 다른 탭·기기에 알린다. */
  @Transactional
  public int markReadByIssue(long recipientId, long issueId) {
    List<Long> ids = repo.markReadByIssue(recipientId, issueId);
    if (!ids.isEmpty()) changeNotifier.read(recipientId, ids);
    return ids.size();
  }

  /** 전체 읽음. 읽을 것이 있었을 때(>0)만 발행하며, 대상 id 는 알 수 없어 빈 목록으로 보낸다. */
  @Transactional
  public int markAllRead(long recipientId) {
    int n = repo.markAllRead(recipientId);
    if (n > 0) changeNotifier.read(recipientId, List.of());
    return n;
  }

  /**
   * 읽은 알림 모두 보관(WP-1689) — 보관한 id 를 돌려준다. 보관한 것이 있을 때만 읽음과 같은 resource.changed 를 본인에게 보내 다른 탭·기기의
   * 알림 창이 바로 줄게 한다.
   */
  @Transactional
  public List<Long> archiveRead(long recipientId) {
    List<Long> ids =
        repo.archiveRead(recipientId, isAdmin(recipientId), isBoardManager(recipientId));
    if (!ids.isEmpty()) changeNotifier.archiveChanged(recipientId, ids);
    return ids;
  }

  /** 보관 되돌리기(WP-1689) — 본인 것이면서 보관된 것만 되돌리고 그 id 를 돌려준다. 되돌린 것이 있을 때만 본인에게 알린다. */
  @Transactional
  public List<Long> unarchive(long recipientId, List<Long> ids) {
    List<Long> restored = repo.unarchive(recipientId, ids.stream().distinct().toList());
    if (!restored.isEmpty()) changeNotifier.archiveChanged(recipientId, restored);
    return restored;
  }
}
