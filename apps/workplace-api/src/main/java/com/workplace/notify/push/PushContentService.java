package com.workplace.notify.push;

import com.workplace.global.util.AppWebLinks;
import com.workplace.global.util.KoreanParticles;
import com.workplace.global.util.Texts;
import com.workplace.issue.outbound.AgentWorkNoticeEvent;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeUnresponsive;
import com.workplace.notify.dto.NotificationType;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 인박스 알림 → PushMessage 조립. 문구는 프론트 InboxPanel 의 ACTION_LABEL 과 같은 표현을 쓴다(인박스와 푸시 문구 일치). 대상 이슈/일정이
 * 커밋 직후 삭제됐으면 null — 푸시하지 않는다. pushExecutor 스레드(TenantContext 복원됨)에서 새 트랜잭션으로 조회해 RLS GUC 가 주입된다.
 */
@Service
@RequiredArgsConstructor
public class PushContentService {

  static final int INBOX_TTL = 259200;

  private final PushContentRepository repo;

  /** 인박스 이벤트 → PushMessage. 대상(이슈/일정)이 없거나 삭제됐으면 null. */
  @Transactional(readOnly = true)
  public PushMessage forInbox(InboxPushRequestedEvent e) {
    // 행위자 없음/탈퇴 등으로 이름 조회 실패 시 "시스템" — 프론트 InboxPanel 의 `n.actorName ?? '시스템'` 과 표기 통일.
    // 행위자 사용자가 없어도 연동이 낸 변경이면 그 라벨(「GitLab 연동」, WP-2367)을 쓴다.
    String actor =
        e.actorId() == null
            ? (e.actorLabel() != null ? e.actorLabel() : "시스템")
            : repo.findUserName(e.actorId()).orElse("시스템");
    // 카테고리는 이벤트가 정한 값(수신자 묶음별 — AI_QUESTION 의 멘션 수신자는 MENTION). 이슈/일정 분기는 카테고리가 아니라 유형으로
    // 가른다 — MENTION 카테고리의 이슈 챗 알림이 일정 분기로 빠져 푸시가 사라지지 않게(WP-452).
    PushCategory category = e.category();
    if (isWikiShare(e.type())) return forWikiShare(e, category, actor);
    if (e.type() == NotificationType.BOARD_POST_CREATED
        || e.type() == NotificationType.BOARD_POST_REMINDED) {
      return forBoardPost(e, category, actor);
    }
    // 글 초안 확인 부탁(WP-3169) — 이슈 분기(issueId 없으면 null)로 빠지지 않게 먼저 본다.
    if (e.type() == NotificationType.BOARD_POST_DRAFT_REVIEW) {
      return forBoardDraft(e, category, actor);
    }
    if (e.type().isApproval()) return forApproval(e, category);
    // 개인 비서 연결 회수(WP-1170) — 가리킬 이슈·일정이 없다. 다시 연결할 내 비서 설정으로 보낸다(프론트 notifTarget 과 같은 경로).
    if (e.type() == NotificationType.PERSONAL_ASSISTANT_REVOKED) {
      return new PushMessage(
          e.tenantId(),
          category,
          "개인 비서 연결 해제",
          e.actorId() == null ? "내 개인 비서의 AI 연결이 해제됐습니다 — 다시 연결해 주세요" : actor + label(e.type()),
          "/settings/assistant",
          "personal-assistant-revoked",
          "normal",
          INBOX_TTL);
    }
    // AI 사용 한도 대기(WP-2108) — 가리킬 이슈·일정이 없다. 본문은 서버가 만든 message(eventTitle 칸), scope(statusName 칸)로
    // 이동 주소를 고른다:
    // 개인 비서→내 비서 설정, 공통 비서→그 AI 상세(actor 가 AI 사용자, 없으면 AI 목록), AI 계정→AI 계정 화면.
    if (e.type() == NotificationType.AI_ASSISTANT_LIMIT_WAIT) {
      String scope = e.statusName() == null ? "" : e.statusName();
      String url =
          switch (scope) {
            case "WORKSPACE_ASSISTANT" ->
                e.actorId() == null ? "/settings/agents" : "/settings/agents/" + e.actorId();
            case "AGENT_ACCOUNT" -> "/settings/agents/accounts";
            default -> "/settings/assistant";
          };
      return new PushMessage(
          e.tenantId(),
          category,
          "AI 사용 한도",
          e.eventTitle() == null ? "AI 비서가 사용 한도에 걸렸습니다" : e.eventTitle(),
          url,
          "ai-limit-wait",
          "normal",
          INBOX_TTL);
    }
    // AI 실행 환경 디스크 압박(WP-2361) — 행위자 없는 관리자 알림. 본문은 서버가 만든 message(eventTitle 칸), AI 실행 환경 화면으로
    // 보낸다. tag 는 서버가 정한 묶음 키(statusName 칸 — 실행 위치·노드·종류)로 만든다: 한 보고의 여러 노드·종류 알림은 서로 덮지 않고,
    // 같은 노드의 되풀이 알림은 기기에서 앞 알림을 덮어 쌓이지 않는다(본문 해시면 사용률이 바뀔 때마다 쌓인다).
    if (e.type() == NotificationType.AGENT_NODE_DISK) {
      return new PushMessage(
          e.tenantId(),
          category,
          "AI 실행 환경 디스크",
          e.eventTitle() == null ? "AI 실행 환경 디스크가 부족합니다" : e.eventTitle(),
          "/settings/agents/locations",
          "agent-node-disk-" + e.statusName(),
          "normal",
          INBOX_TTL);
    }
    // 새 앱 연결(WP-1686) — 행위자 없는 계정 알림. 앱 이름은 eventTitle 칸에 실려 온다(없으면 「앱」).
    // 모르는 연결이면 바로 끊을 수 있게 설정 › API 토큰의 「연결된 앱」 절로 보낸다(WP-1687).
    // 이동 주소는 웹 CONNECTED_APPS_PATH(apps/workplace-web/src/lib/connectedApps.ts)와 같은 글자여야 한다.
    // tenantId 는 다른 푸시처럼 연결한 워크스페이스를 싣지만, 연결된 앱 목록은 사용자 단위라
    // 웹(openPushTarget)이 이 주소로는 워크스페이스를 바꾸지 않는다.
    // 앱 이름은 앱이 DCR 로 정한 값이라 길 수 있어 다른 푸시와 같은 상한(120)으로 자른다.
    if (e.type() == NotificationType.OAUTH_APP_CONNECTED) {
      String app = e.eventTitle() == null ? "앱" : Texts.truncateCodePoints(e.eventTitle(), 120);
      return new PushMessage(
          e.tenantId(),
          category,
          "새 앱 연결",
          app + " — 내가 연결하지 않았다면 설정 › API 토큰에서 끊어 주세요",
          "/settings/tokens#connected-apps",
          "oauth-app-connected",
          "normal",
          INBOX_TTL);
    }
    // 메일 발송 실패(WP-1786) — 행위자 없는 계정 알림. 메일 제목은 eventTitle 칸, 변형은 mailSendUnknown(true = 발송 중 멈춰
    // 결과를 모름)으로 온다. 누르면 그 임시보관을 쓰기 창으로 연다(새 창 쓰기 화면 /mail/compose?draftId=N). 같은 임시보관의 알림끼리만
    // 묶이게 태그에 id 를 붙인다 — 서로 다른 메일의 실패가 한 푸시로 덮이지 않게. 빈 제목은 NotificationService 가 이미 「(제목 없음)」으로
    // 채워 보낸다.
    if (e.type() == NotificationType.MAIL_SEND_FAILED) {
      String subject = Texts.truncateCodePoints(e.eventTitle(), 120);
      boolean unknown = e.mailSendUnknown();
      return new PushMessage(
          e.tenantId(),
          category,
          unknown ? "보냈는지 확인하지 못함" : "메일을 보내지 못함",
          unknown ? subject + " — 보낸편지함을 확인해 주세요" : subject,
          e.mailDraftId() == null ? "/mail" : "/mail/compose?draftId=" + e.mailDraftId(),
          e.mailDraftId() == null ? "mail-send-failed" : "mail-send-failed-" + e.mailDraftId(),
          "normal",
          INBOX_TTL);
    }
    // 회신 대기 지연(WP-2394) — 행위자·이슈 없는 계정 알림. 제안 제목은 eventTitle 칸으로 온다. 할 일 화면의 「담은 할 일」 탭으로 보낸다 —
    // 웹 MAIL_TODO_DELAYED_PATH(apps/workplace-web/src/components/home/notifTarget.ts)와 같은 글자여야 한다.
    // 제안마다 따로 쌓이지 않게 태그는 하나로 묶는다(여러 건이 한꺼번에 지연되면 기기에는 최신 하나만 남는다).
    if (e.type() == NotificationType.MAIL_TODO_DELAYED) {
      // 지연 문구는 제목이 있든 없든 같은 문장이라 한 곳에 둔다(문구를 바꿀 때 두 갈래가 어긋나지 않게).
      String delayed = "3영업일 동안 회신이 없습니다";
      return new PushMessage(
          e.tenantId(),
          category,
          "회신 대기 지연",
          e.eventTitle() == null
              ? delayed
              : Texts.truncateCodePoints(e.eventTitle(), 120) + " — " + delayed,
          "/mail?folder=todos&tab=accepted",
          "mail-todo-delayed",
          "normal",
          INBOX_TTL);
    }
    if (PushCategory.of(e.type()) != PushCategory.CALENDAR) {
      if (e.issueId() == null) return null;
      return repo.findIssue(e.issueId())
          .map(
              i ->
                  new PushMessage(
                      e.tenantId(),
                      category,
                      Texts.truncateCodePoints(
                          i.projectKey() + "-" + i.number() + " " + i.title(), 120),
                      // 타이머 알림(WP-1987)·반응 없음 멈춤(WP-2249)은 행위자가 없어 「시스템」 접두를 붙이지 않는다.
                      e.type().isActorlessWorkflow()
                          ? actorlessLabel(e)
                          : actor + afterActor(e, issueLabel(e)),
                      issueUrl(i.projectKey(), i.number(), e.type()),
                      "issue-" + e.issueId(),
                      "normal",
                      INBOX_TTL))
          .orElse(null);
    }
    if (e.eventId() == null) {
      // 취소 알림(WP-712) — 일정 행이 없어 알림에 담긴 제목으로 보낸다. 지운 일정으로 가는 링크 대신 캘린더를 연다.
      if (e.eventTitle() == null) return null;
      return new PushMessage(
          e.tenantId(),
          category,
          Texts.truncateCodePoints(e.eventTitle(), 120),
          actor + label(e.type()),
          "/calendar",
          "event-canceled-" + e.eventTitle().hashCode(),
          "normal",
          INBOX_TTL);
    }
    return repo.findEventTitle(e.eventId())
        .map(
            title -> {
              boolean reminder = e.type() == NotificationType.REMINDER;
              return new PushMessage(
                  e.tenantId(),
                  category,
                  reminder ? "일정 알림" : Texts.truncateCodePoints(title, 120),
                  reminder ? Texts.truncateCodePoints(title, 120) : actor + label(e.type()),
                  AppWebLinks.calendarEventPath(e.eventId()),
                  "event-" + e.eventId(),
                  "normal",
                  INBOX_TTL);
            })
        .orElse(null);
  }

  /**
   * 노트 공유 알림(WP-579) 푸시 — 제목은 노트 제목, 이동 경로는 알림 열기 경로({@link #wikiUrl}). 노트가 지워졌으면 null. 메시지 본문은 푸시에
   * 싣지 않는다(잠금 화면 노출 최소화).
   */
  private PushMessage forWikiShare(InboxPushRequestedEvent e, PushCategory category, String actor) {
    if (e.wikiPageId() == null) return null;
    return repo.findWikiPageTitle(e.wikiPageId())
        .map(
            title ->
                new PushMessage(
                    e.tenantId(),
                    category,
                    Texts.truncateCodePoints(title, 120),
                    e.type() == NotificationType.WIKI_SHARE_ACCESS_APPROVED
                        ? label(e.type())
                        : actor + label(e.type()),
                    wikiUrl(e.wikiPageId(), e.type()),
                    "wiki-" + e.wikiPageId(),
                    "normal",
                    INBOX_TTL))
        .orElse(null);
  }

  /**
   * 결재 알림 푸시(WP-3196) — 제목은 문서 제목, 본문은 종류별 고정 문구(웹 notifText 와 같은 문구). 문서가 지워졌으면 null. 차례 알림은 「내 결재
   * 대기」 목록 문맥(box=pending)으로 연다.
   */
  private PushMessage forApproval(InboxPushRequestedEvent e, PushCategory category) {
    if (e.approvalDocumentId() == null) return null;
    return repo.findApprovalTitle(e.approvalDocumentId())
        .map(
            title ->
                new PushMessage(
                    e.tenantId(),
                    category,
                    Texts.truncateCodePoints(title, 120),
                    approvalBody(e.type()),
                    "/approval/documents/"
                        + e.approvalDocumentId()
                        + "?box="
                        + approvalBox(e.type()),
                    "approval-" + e.approvalDocumentId(),
                    "normal",
                    INBOX_TTL))
        .orElse(null);
  }

  /** 결재 알림이 열 목록 문맥(box) — 웹 notifTarget 과 같은 표. */
  private static String approvalBox(NotificationType t) {
    return switch (t) {
      case APPROVAL_TURN -> "pending";
      case APPROVAL_REFERENCE -> "reference";
      case APPROVAL_APPROVED -> "my-approved";
      case APPROVAL_REJECTED -> "my-rejected";
      case APPROVAL_HELD, APPROVAL_APPROVER_UNAVAILABLE -> "my-in-progress";
      default -> throw new IllegalArgumentException(t + " 는 결재 알림이 아니다");
    };
  }

  /** 결재 알림 본문 문구. */
  private static String approvalBody(NotificationType t) {
    return switch (t) {
      case APPROVAL_TURN -> "결재 차례입니다";
      case APPROVAL_REFERENCE -> "참조로 지정됐습니다";
      case APPROVAL_APPROVED -> "결재가 완료됐습니다";
      case APPROVAL_REJECTED -> "반려됐습니다";
      case APPROVAL_HELD -> "보류됐습니다";
      case APPROVAL_APPROVER_UNAVAILABLE ->
          "결재자가 처리할 수 없습니다 — 관리자에게 알리거나, 아직 승인 전이면 회수 뒤 다시 기안해 주세요";
      default -> throw new IllegalArgumentException(t + " 는 결재 알림이 아니다");
    };
  }

  /** 게시판 새 글(WP-3158)·필독 다시 알림(WP-3167) 푸시 — 제목은 「누가 어느 게시판에」, 본문은 글 제목. 글이 지워졌으면 null. */
  private PushMessage forBoardPost(InboxPushRequestedEvent e, PushCategory category, String actor) {
    if (e.boardPostId() == null) return null;
    return repo.findBoardPost(e.boardPostId())
        .map(
            post ->
                new PushMessage(
                    e.tenantId(),
                    category,
                    Texts.truncateCodePoints(
                        actor
                            + "님이 「"
                            + post.boardName()
                            + (e.type() == NotificationType.BOARD_POST_REMINDED
                                ? "」의 필독 글 확인을 요청했습니다"
                                : "」에 글을 올렸습니다"),
                        120),
                    Texts.truncateCodePoints(post.title(), 120),
                    AppWebLinks.boardPostPath(e.boardPostId()),
                    "board-post-" + e.boardPostId(),
                    "normal",
                    INBOX_TTL))
        .orElse(null);
  }

  /** 글 초안 확인 부탁(WP-3169) 푸시 — 누르면 글쓰기 화면. 그사이 게시·버려졌으면 null. */
  private PushMessage forBoardDraft(
      InboxPushRequestedEvent e, PushCategory category, String actor) {
    if (e.boardPostDraftId() == null) return null;
    return repo.findBoardDraft(e.boardPostDraftId())
        .map(
            draft ->
                new PushMessage(
                    e.tenantId(),
                    category,
                    Texts.truncateCodePoints(
                        actor + "님이 「" + draft.boardName() + "」 글 초안 확인을 부탁했습니다", 120),
                    Texts.truncateCodePoints(draft.title(), 120),
                    AppWebLinks.boardDraftPath(e.boardPostDraftId()),
                    "board-draft-" + e.boardPostDraftId(),
                    "normal",
                    INBOX_TTL))
        .orElse(null);
  }

  /**
   * 노트 공유 알림 이동 경로 — 웹 `/wiki/open/{pageId}` 가 멤버면 노트로, 공유 대상이면 공유 화면으로 보낸다. 접근 요청은 공유 창을 연 채로
   * (`?share=1`, 프론트 notifTarget 과 같은 규칙).
   */
  static String wikiUrl(long pageId, NotificationType type) {
    String base = "/wiki/open/" + pageId;
    return type == NotificationType.WIKI_SHARE_ACCESS_REQUESTED ? base + "?share=1" : base;
  }

  /** 노트 공유에서 생긴 알림인지(WP-579). */
  private static boolean isWikiShare(NotificationType t) {
    return t == NotificationType.WIKI_SHARED
        || t == NotificationType.WIKI_SHARE_ACCESS_REQUESTED
        || t == NotificationType.WIKI_SHARE_ACCESS_APPROVED;
  }

  /**
   * 이슈 알림 이동 경로. 이슈 챗 알림(AI_QUESTION·ISSUE_CHAT_MENTION)은 이슈 챗 드로워를 연 채로 연다(`?chat=1` — 웹
   * useIssueChatDrawerParam 과 같은 딥링크, 프론트 notifTarget 과 같은 규칙).
   */
  static String issueUrl(String projectKey, int number, NotificationType type) {
    String base = AppWebLinks.issuePath(projectKey, number);
    return isIssueChat(type) ? base + "?chat=1" : base;
  }

  /** 이슈 챗에서 생긴 알림인지(WP-452). */
  private static boolean isIssueChat(NotificationType t) {
    return t == NotificationType.AI_QUESTION || t == NotificationType.ISSUE_CHAT_MENTION;
  }

  /**
   * 이슈 알림 행위 문구. 상태 변경에 새 상태 이름이 있으면(WP-869) 「님이 상태를 '검토 중'으로 변경했습니다」 — 인박스와 같은 문구로, 조사도 인박스처럼 받침에
   * 맞춘다({@link KoreanParticles#direction} — 한글로 끝나지 않는 이름만 「(으)로」). AI 작업 상태로 생긴 알림(WP-913)은 원인 상태별
   * 문구 — 웹 notifText 의 notificationAction 과 같은 문구라 인박스와 푸시가 같은 말을 한다. 그 외(이름·상태가 없는 예전 알림, 이슈 챗
   * 질문으로 생긴 AI_QUESTION 등)는 {@link #label} 그대로.
   */
  private static String afterActor(InboxPushRequestedEvent e, String text) {
    // 행위자가 사람이 아니라 연동 라벨(「GitLab 연동」, WP-2367)이면 「님」을 뺀다 — 「GitLab 연동이 상태를 …」. 웹 notificationAction
    // 과 같은 규칙.
    boolean labelActor = e.actorId() == null && e.actorLabel() != null;
    return labelActor && text.startsWith("님") ? text.substring(1) : text;
  }

  /**
   * 행위자 없는 워크플로우 알림 문구 — 종류 문구 그대로이되, 담당 AI 반응 없음 멈춤(WP-2249)에 까닭 OFFLINE 이 실려 있으면(WP-3035, 알림 행의
   * agentWorkState) 「오프라인」 문구로 바꾼다. 웹 notifText 의 같은 분기와 같은 문구다.
   */
  private static String actorlessLabel(InboxPushRequestedEvent e) {
    if (e.type() == NotificationType.WORKFLOW_UNRESPONSIVE
        && WorkflowNodeUnresponsive.CAUSE_OFFLINE.equals(e.agentWorkState())) {
      return "조치 필요 — 담당 AI 오프라인";
    }
    if (e.type() == NotificationType.WORKFLOW_UNRESPONSIVE
        && WorkflowNodeUnresponsive.CAUSE_UNASSIGNED.equals(e.agentWorkState())) {
      return "조치 필요 — 담당 없음"; // WP-3243: 방문 담당이 0명이라 멈춘 경우
    }
    return label(e.type());
  }

  private static String issueLabel(InboxPushRequestedEvent e) {
    if (e.type() == NotificationType.STATUS_CHANGED && e.statusName() != null)
      return "님이 상태를 '"
          + e.statusName()
          + "'"
          + KoreanParticles.direction(e.statusName())
          + " 변경했습니다";
    // Set.of().contains(null) 은 NPE 라 상태 없음을 먼저 거른다.
    if (e.agentWorkState() != null
        && STATE_LABEL_ALLOWED.getOrDefault(e.type(), Set.of()).contains(e.agentWorkState()))
      return AGENT_WORK_STATE_LABEL.get(e.agentWorkState());
    return label(e.type());
  }

  /**
   * 종류별로 상태 문구를 쓰는 상태(WP-913) — 표에 없는 종류·상태 조합(검토 요청 전부, 실패의 FAILED·모르는 상태 등)은 종류 문구 그대로다. 엇갈린
   * 조합(실패 알림에 BLOCKED 가 실린 경우 등)이 다른 종류의 문구를 빌려 쓰지 않게 막는다.
   */
  private static final Map<NotificationType, Set<String>> STATE_LABEL_ALLOWED =
      Map.of(
          NotificationType.AI_WORK_FAILED,
          Set.of(AgentWorkNoticeEvent.REJECTED),
          NotificationType.AI_QUESTION,
          Set.of(
              AgentWorkNoticeEvent.INPUT_REQUIRED,
              AgentWorkNoticeEvent.AUTH_REQUIRED,
              AgentWorkNoticeEvent.BLOCKED));

  /**
   * AI 작업 상태 → 문구(WP-913). 종류 기본 문구({@link #label})와 다른 상태만 둔다 — 검토 대기(REVIEW)·실패(FAILED)·모르는 상태는
   * 종류 문구로 떨어진다. 웹 notifText 의 AGENT_WORK_STATE_LABEL 과 같은 표다.
   */
  private static final Map<String, String> AGENT_WORK_STATE_LABEL =
      Map.of(
          AgentWorkNoticeEvent.REJECTED, "님이 작업을 거절했습니다",
          AgentWorkNoticeEvent.INPUT_REQUIRED, "님이 답변을 기다리고 있습니다",
          AgentWorkNoticeEvent.AUTH_REQUIRED, "님이 권한이 필요하다고 알렸습니다",
          AgentWorkNoticeEvent.BLOCKED, "님이 작업이 차단됐다고 알렸습니다");

  /** 행위 문구(행위자 이름 뒤에 붙음). */
  private static String label(NotificationType t) {
    return switch (t) {
      case ASSIGNED -> "님이 회원님을 배정했습니다";
      case REPORTER_ASSIGNED -> "님이 회원님을 보고자로 지정했습니다";
      case COMMENTED -> "님이 코멘트를 남겼습니다";
      case STATUS_CHANGED -> "님이 상태를 변경했습니다";
      case PRIORITY_CHANGED -> "님이 우선순위를 변경했습니다";
      case CALENDAR_INVITED -> "님이 일정에 초대했습니다";
      case CALENDAR_RSVP_CHANGED -> "님이 참석 응답을 변경했습니다";
      case REMINDER -> "일정 알림";
      case AI_QUESTION -> "님이 이슈 챗에서 질문했습니다";
      case ISSUE_CHAT_MENTION -> "님이 이슈 챗에서 회원님을 멘션했습니다";
      case ISSUE_COMMENT_MENTION -> "님이 코멘트에서 회원님을 멘션했습니다";
      case WIKI_SHARED -> "님이 노트를 공유했습니다";
      case WIKI_SHARE_ACCESS_REQUESTED -> "님이 접근을 요청했습니다";
      case WIKI_SHARE_ACCESS_APPROVED -> "접근이 승인됐습니다";
      // 게시판 새 글(WP-3158)은 forBoardPost 가 게시판 이름을 넣은 전용 문구를 쓴다 — switch 를 빠짐없이 두려고 채운다.
      case BOARD_POST_CREATED -> "님이 게시판에 글을 올렸습니다";
      // 필독 다시 알림(WP-3167)도 forBoardPost 의 전용 문구를 쓴다.
      case BOARD_POST_REMINDED -> "님이 필독 글 확인을 요청했습니다";
      // 초안 확인 부탁(WP-3169)은 forBoardDraft 의 전용 문구를 쓴다.
      case BOARD_POST_DRAFT_REVIEW -> "님이 게시판 글 초안 확인을 부탁했습니다";
      // 결재 알림(WP-3196)은 forApproval 이 이름 접두 없는 전용 문구를 쓴다 — switch 를 빠짐없이 두려고 채운다.
      case APPROVAL_TURN,
          APPROVAL_REFERENCE,
          APPROVAL_APPROVED,
          APPROVAL_REJECTED,
          APPROVAL_HELD,
          APPROVAL_APPROVER_UNAVAILABLE ->
          approvalBody(t);
      case CALENDAR_EVENT_UPDATED -> "님이 일정을 변경했습니다";
      case CALENDAR_EVENT_CANCELED -> "님이 일정을 취소했습니다";
      // AI 작업 상태 알림(WP-913) — 실패의 기본 문구는 FAILED, 거절(REJECTED)은 issueLabel 이 따로 고른다.
      case AI_REVIEW_REQUESTED -> "님이 검토를 요청했습니다";
      case AI_WORK_FAILED -> "님이 작업에 실패했습니다";
      case PERSONAL_ASSISTANT_REVOKED -> "님이 내 개인 비서의 AI 연결을 해제했습니다 — 다시 연결해 주세요";
      // 새 앱 연결(WP-1686)은 forInbox 가 전용 문구를 쓰고 이 문구는 쓰지 않는다 — switch 를 빠짐없이 두려고 채운다.
      case OAUTH_APP_CONNECTED -> "새 앱이 연결됐습니다";
      // 메일 발송 실패(WP-1786)도 forInbox 가 전용 문구를 쓴다 — switch 를 빠짐없이 두려고 채운다.
      case MAIL_SEND_FAILED -> "메일을 보내지 못했습니다";
      // 회신 대기 지연(WP-2394)도 forInbox 가 전용 문구를 쓴다 — switch 를 빠짐없이 두려고 채운다.
      case MAIL_TODO_DELAYED -> "회신 대기 지연";
      // AI 사용 한도 대기(WP-2108)도 forInbox 가 전용 문구를 쓴다 — switch 를 빠짐없이 두려고 채운다.
      case AI_ASSISTANT_LIMIT_WAIT -> "AI가 사용 한도에 걸렸습니다";
      // AI 실행 환경 디스크 압박(WP-2361)도 forInbox 가 전용 문구를 쓴다 — switch 를 빠짐없이 두려고 채운다.
      case AGENT_NODE_DISK -> "AI 실행 환경 디스크가 부족합니다";
      // 개인 비서 Gen:iA 로그인 만료 7일 전·만료(WP-2175) — forInbox 에 전용 분기가 없어(이슈·일정 없음) 푸시로는 나가지 않고
      // 인박스·SSE fan-out 만 쓴다 — switch 를 빠짐없이 두려고 채운다.
      case PERSONAL_ASSISTANT_LOGIN_EXPIRING -> "곧 개인 비서 Gen:iA 로그인이 만료됩니다";
      case PERSONAL_ASSISTANT_LOGIN_EXPIRED -> "이제 개인 비서를 쓰려면 다시 로그인해 주세요";
      // 워크플로우 되돌림 한도(WP-1985) — 행위자는 그 노드로 다시 넘긴 사람. 노드 종류(AI·사람 작업·decision)를 알림에 싣지 않아 모든 노드에 맞는
      // 한 문구. 웹 notifText 의 ACTION_LABEL 과 같은 문구.
      case WORKFLOW_VISIT_LIMIT -> "님이 넘긴 워크플로우 단계가 되돌림 한도에 이르렀습니다";
      // 워크플로우 차례 진입(WP-2267) — 행위자 없는 알림이라 이름 접두 없이 독립 문구. 웹 notifText 의 ACTION_LABEL 과 같은 문구.
      case WORKFLOW_TURN -> "워크플로우 차례가 됐습니다";
      // 워크플로우 차례 타이머(WP-1987) — 같은 행위자 없는 문구 갈래. forInbox 가 actor 를 붙이지 않는다.
      case WORKFLOW_TURN_REMIND -> "워크플로우 차례가 오래 기다리고 있습니다";
      case WORKFLOW_TURN_ESCALATE -> "워크플로우 단계가 오래 멈춰 있습니다 — 관리자 확인이 필요합니다";
      // 담당 AI 반응 없음 멈춤(WP-2249) — 행위자 없는 독립 문구. 웹 notifText 의 ACTION_LABEL 과 같은 문구.
      case WORKFLOW_UNRESPONSIVE -> "조치 필요 — 담당 AI 반응 없음";
    };
  }
}
