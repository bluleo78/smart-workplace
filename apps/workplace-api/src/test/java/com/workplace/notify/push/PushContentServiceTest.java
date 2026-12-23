package com.workplace.notify.push;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.notify.dto.NotificationSettingItem;
import com.workplace.notify.dto.NotificationType;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/** 인박스 알림 → 푸시 문구/url/tag 조립. 표시 문구는 프론트 InboxPanel ACTION_LABEL 과 같은 표현을 쓴다. */
@Transactional
class PushContentServiceTest extends IntegrationTestBase {

  @Autowired DSLContext dsl;
  @Autowired PushContentService content;

  long actor;
  String key;
  long issueId;

  private void seedIssue() {
    actor = TestFixtures.createHuman(dsl);
    // 푸시 문구가 행위자 이름을 쓰므로 검증용 이름을 지정한다.
    dsl.update(USER).set(USER.NAME, "박민수").where(USER.ID.eq(actor)).execute();
    key = uniqueProjectKey("P");
    long projectId =
        dsl.insertInto(PROJECT)
            .set(PROJECT.KEY, key)
            .set(PROJECT.NAME, "N")
            .set(PROJECT.OWNER_ID, actor)
            .returning(PROJECT.ID)
            .fetchOne()
            .getId();
    long typeId =
        dsl.insertInto(ISSUE_TYPE_DEF)
            .set(ISSUE_TYPE_DEF.PROJECT_ID, projectId)
            .set(ISSUE_TYPE_DEF.NAME, "TASK")
            .set(ISSUE_TYPE_DEF.COLOR_TOKEN, "BLUE")
            .set(ISSUE_TYPE_DEF.ICON, "Circle")
            .returning(ISSUE_TYPE_DEF.ID)
            .fetchOne()
            .getId();
    issueId =
        dsl.insertInto(ISSUE)
            .set(ISSUE.PROJECT_ID, projectId)
            .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(projectId, "TODO"))
            .set(ISSUE.NUMBER, 7)
            .set(ISSUE.TITLE, "로그인 버그")
            .set(ISSUE.REPORTER_ID, actor)
            .set(ISSUE.TYPE_ID, typeId)
            .returning(ISSUE.ID)
            .fetchOne()
            .getId();
  }

  @Test
  void forInbox_assigned_buildsIssueMessage() {
    seedIssue();
    PushMessage m =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L, NotificationType.ASSIGNED, List.of(99L), actor, issueId, null));

    assertThat(m.category()).isEqualTo(PushCategory.ISSUE);
    assertThat(m.title()).isEqualTo(key + "-7 로그인 버그");
    assertThat(m.body()).isEqualTo("박민수님이 회원님을 배정했습니다");
    assertThat(m.url()).isEqualTo("/projects/" + key + "/issues/7");
    assertThat(m.tag()).isEqualTo("issue-" + issueId);
    assertThat(m.urgency()).isEqualTo("normal");
    assertThat(m.ttlSeconds()).isEqualTo(259200);
    assertThat(m.tenantId()).isEqualTo(1L);
  }

  /**
   * WP-869: 새 상태 이름이 실린 상태 변경 푸시는 인박스와 같은 「상태를 '<이름>'으로/로 변경했습니다」 문구를 쓴다 — 조사는
   * 인박스(directionParticle)처럼 받침에 맞춘다.
   */
  @Test
  void 푸시는_상태이름을_넣은_문구를_쓴다() {
    seedIssue();
    dsl.update(USER).set(USER.NAME, "김리드").where(USER.ID.eq(actor)).execute();
    PushMessage m =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L,
                NotificationType.STATUS_CHANGED,
                PushCategory.ISSUE,
                List.of(99L),
                actor,
                issueId,
                null,
                null,
                null,
                "검토 중"));

    assertThat(m.body()).isEqualTo("김리드님이 상태를 '검토 중'으로 변경했습니다");
  }

  /** 상태 이름이 없는(이름을 남기기 전) 상태 변경 푸시는 기존 문구 그대로. */
  @Test
  void 이름없는_예전알림은_기존문구() {
    seedIssue();
    PushMessage m =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L, NotificationType.STATUS_CHANGED, List.of(99L), actor, issueId, null));

    assertThat(m.body()).isEqualTo("박민수님이 상태를 변경했습니다");
  }

  @Test
  void forInbox_actorMissing_usesSystemLabel() {
    // 행위자가 없는 경우(actorId == null) — 프론트 InboxPanel 의 `n.actorName ?? '시스템'` 과 표기를 통일한다.
    seedIssue();
    PushMessage m =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L, NotificationType.STATUS_CHANGED, List.of(99L), null, issueId, null));
    assertThat(m.body()).isEqualTo("시스템님이 상태를 변경했습니다");
  }

  /** WP-2367: 행위자 사용자가 없고 연동 라벨이 있으면 「시스템」 대신 라벨로 같은 형식의 문구를 만든다. */
  @Test
  void forInbox_actorLabel_replacesSystemLabel() {
    seedIssue();
    PushMessage m =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L,
                NotificationType.STATUS_CHANGED,
                PushCategory.ISSUE,
                List.of(99L),
                null,
                issueId,
                null,
                null,
                null,
                "진행 중",
                null,
                null,
                false,
                "GitLab 연동"));
    assertThat(m.body()).isEqualTo("GitLab 연동이 상태를 '진행 중'으로 변경했습니다");
  }

  /**
   * 새 앱 연결(WP-1686) — 가리킬 이슈·일정이 없는 계정 알림. 앱 이름(eventTitle 칸)을 본문 앞에 두고 연결을 끊을 수 있는 설정 › API 토큰의
   * 「연결된 앱」 절을 연다(WP-1687). 「나를 향한」 알림이라 MENTION 으로 묶인다.
   */
  @Test
  void forInbox_oauthAppConnected_buildsTokenSettingsMessage() {
    PushMessage m = content.forInbox(appConnected("Claude"));

    assertThat(m.title()).isEqualTo("새 앱 연결");
    assertThat(m.body()).isEqualTo("Claude — 내가 연결하지 않았다면 설정 › API 토큰에서 끊어 주세요");
    assertThat(m.url()).isEqualTo("/settings/tokens#connected-apps");
    assertThat(m.tag()).isEqualTo("oauth-app-connected");
    assertThat(m.category()).isEqualTo(PushCategory.MENTION);
    assertThat(m.urgency()).isEqualTo("normal");
    assertThat(m.ttlSeconds()).isEqualTo(259200);
    assertThat(PushCategory.of(NotificationType.OAUTH_APP_CONNECTED))
        .isEqualTo(PushCategory.MENTION);
  }

  /**
   * 새 앱 연결(WP-1686) — 앱 이름은 DCR 로 앱이 정한 값이라 길 수 있다. 다른 푸시의 제목 칸처럼 120 코드포인트로 자르고 말줄임표를 붙여 본문에
   * 싣는다(보충 평면 글자를 반쪽으로 자르지 않게 코드포인트 단위).
   */
  @Test
  void forInbox_oauthAppConnected_truncatesLongAppName() {
    String longName = "😀" + "A".repeat(130);
    PushMessage m = content.forInbox(appConnected(longName));

    String expectedApp = "😀" + "A".repeat(119);
    assertThat(expectedApp.codePointCount(0, expectedApp.length())).isEqualTo(120);
    assertThat(m.body()).isEqualTo(expectedApp + "… — 내가 연결하지 않았다면 설정 › API 토큰에서 끊어 주세요");
    assertThat(m.tag()).isEqualTo("oauth-app-connected");
  }

  /**
   * 새 앱 연결(WP-1686) 이벤트 — 새로 만든 사람 한 명에게, 행위자·이슈·일정·노트 없이 앱 이름만 eventTitle 칸에
   * 싣는다(NotificationService 가 내는 모양 그대로, MENTION 분류).
   */
  private InboxPushRequestedEvent appConnected(String name) {
    long u = TestFixtures.createHuman(dsl);
    return new InboxPushRequestedEvent(
        1L,
        NotificationType.OAUTH_APP_CONNECTED,
        PushCategory.MENTION,
        List.of(u),
        null,
        null,
        null,
        null,
        name);
  }

  /** AI 사용 한도 대기(WP-2108) — scope 별로 누르면 가는 설정 화면이 다르고 본문은 서버가 만든 message 다. */
  @Test
  void forInbox_aiLimitWait_urlByScope() {
    PushMessage personal = content.forInbox(limitWait("PERSONAL_ASSISTANT", null, "내 비서 대기"));
    PushMessage workspace = content.forInbox(limitWait("WORKSPACE_ASSISTANT", 42L, "공통 비서 대기"));
    PushMessage account = content.forInbox(limitWait("AGENT_ACCOUNT", null, "계정 대기"));
    PushMessage workspaceNoActor = content.forInbox(limitWait("WORKSPACE_ASSISTANT", null, "x"));

    assertThat(personal.url()).isEqualTo("/settings/assistant");
    assertThat(workspace.url()).isEqualTo("/settings/agents/42");
    assertThat(account.url()).isEqualTo("/settings/agents/accounts");
    assertThat(workspaceNoActor.url()).isEqualTo("/settings/agents");
    assertThat(personal.title()).isEqualTo("AI 사용 한도");
    assertThat(personal.body()).isEqualTo("내 비서 대기");
    assertThat(account.body()).isEqualTo("계정 대기");
    assertThat(personal.tag()).isEqualTo("ai-limit-wait");
    assertThat(personal.urgency()).isEqualTo("normal");
    assertThat(personal.ttlSeconds()).isEqualTo(259200);
    assertThat(personal.category()).isEqualTo(PushCategory.MENTION);
  }

  /** AI 실행 환경 디스크 압박(WP-2361) — 제목·url 고정, 본문은 서버가 만든 message(eventTitle 칸). */
  @Test
  void forInbox_agentNodeDisk() {
    PushMessage m =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L,
                NotificationType.AGENT_NODE_DISK,
                PushCategory.MENTION,
                List.of(1L),
                null,
                null,
                null,
                null,
                "노드 n1 디스크 91%",
                null));
    assertThat(m.title()).isEqualTo("AI 실행 환경 디스크");
    assertThat(m.body()).isEqualTo("노드 n1 디스크 91%");
    assertThat(m.url()).isEqualTo("/settings/agents/locations");
    assertThat(m.category()).isEqualTo(PushCategory.MENTION);
  }

  /**
   * tag 는 묶음 키(위치·노드·종류)로 만든다(WP-2361) — 다른 노드·종류는 서로 덮지 않고, 같은 노드의 되풀이 알림은 사용률 본문이 달라도 같은 tag 라
   * 기기에서 앞 알림을 덮는다.
   */
  @Test
  void forInbox_agentNodeDisk_tagByLocationNodeKind() {
    PushMessage n1 = content.forInbox(nodeDiskEvent("노드 n1 디스크 91%", "1-n1-over"));
    PushMessage n1Again = content.forInbox(nodeDiskEvent("노드 n1 디스크 93%", "1-n1-over"));
    PushMessage n1Pressure =
        content.forInbox(nodeDiskEvent("노드 n1 디스크 부족으로 Pod 가 쫓겨났습니다", "1-n1-pressure"));
    PushMessage n2 = content.forInbox(nodeDiskEvent("노드 n2 디스크 91%", "1-n2-over"));
    assertThat(n1.tag()).isEqualTo("agent-node-disk-1-n1-over");
    assertThat(n1Again.tag()).isEqualTo(n1.tag());
    assertThat(n1Pressure.tag()).isNotEqualTo(n1.tag());
    assertThat(n2.tag()).isNotEqualTo(n1.tag());
  }

  private static InboxPushRequestedEvent nodeDiskEvent(String message, String pushKey) {
    return new InboxPushRequestedEvent(
        1L,
        NotificationType.AGENT_NODE_DISK,
        PushCategory.MENTION,
        List.of(1L),
        null,
        null,
        null,
        null,
        message,
        pushKey);
  }

  /** message 가 없으면 기본 문구. */
  @Test
  void forInbox_aiLimitWait_defaultBody() {
    assertThat(content.forInbox(limitWait("PERSONAL_ASSISTANT", null, null)).body())
        .isEqualTo("AI 비서가 사용 한도에 걸렸습니다");
  }

  /** 개인 비서 연결 회수 — 행위자가 없으면 합니다체 기본 문구. */
  @Test
  void forInbox_personalAssistantRevoked_noActor_defaultBody() {
    PushMessage m =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L,
                NotificationType.PERSONAL_ASSISTANT_REVOKED,
                PushCategory.MENTION,
                List.of(1L),
                null,
                null,
                null,
                null,
                null,
                null));
    assertThat(m.body()).isEqualTo("내 개인 비서의 AI 연결이 해제됐습니다 — 다시 연결해 주세요");
  }

  /** 회신 대기 지연 — 제안 제목이 없을 때와 있을 때 모두 합니다체. */
  @Test
  void forInbox_mailTodoDelayed_body() {
    assertThat(content.forInbox(mailTodoDelayed(null)).body()).isEqualTo("3영업일 동안 회신이 없습니다");
    assertThat(content.forInbox(mailTodoDelayed("견적 회신")).body())
        .isEqualTo("견적 회신 — 3영업일 동안 회신이 없습니다");
  }

  private InboxPushRequestedEvent mailTodoDelayed(String title) {
    return new InboxPushRequestedEvent(
        1L,
        NotificationType.MAIL_TODO_DELAYED,
        PushCategory.MENTION,
        List.of(1L),
        null,
        null,
        null,
        null,
        title,
        null);
  }

  /** NotificationService 가 내는 모양 그대로 — eventTitle=message, statusName=scope. */
  private InboxPushRequestedEvent limitWait(String scope, Long actorId, String message) {
    return new InboxPushRequestedEvent(
        1L,
        NotificationType.AI_ASSISTANT_LIMIT_WAIT,
        PushCategory.MENTION,
        List.of(1L),
        actorId,
        null,
        null,
        null,
        message,
        scope);
  }

  @Test
  void forInbox_deletedIssue_returnsNull() {
    PushMessage m =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L, NotificationType.COMMENTED, List.of(1L), null, -1L, null));
    assertThat(m).isNull();
  }

  @Test
  void forInbox_missingEvent_returnsNull() {
    assertThat(
            content.forInbox(
                new InboxPushRequestedEvent(
                    1L, NotificationType.REMINDER, List.of(1L), null, null, -1L)))
        .isNull();
  }

  /** 일정 취소(WP-712) — 일정 행이 없어도 알림에 담긴 제목으로 푸시하고, 지운 일정 대신 캘린더를 연다. */
  @Test
  void forInbox_calendarCanceled_usesSnapshotTitle() {
    PushMessage m =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L,
                NotificationType.CALENDAR_EVENT_CANCELED,
                PushCategory.CALENDAR,
                List.of(99L),
                null,
                null,
                null,
                null,
                "분기 리뷰"));

    assertThat(m).isNotNull();
    assertThat(m.category()).isEqualTo(PushCategory.CALENDAR);
    assertThat(m.title()).isEqualTo("분기 리뷰");
    assertThat(m.body()).isEqualTo("시스템님이 일정을 취소했습니다");
    assertThat(m.url()).isEqualTo("/calendar");
  }

  /** 이슈 챗 AI 질문(WP-452) — MENTION 카테고리여도 이슈 문구로 조립되고, 이동 경로는 챗 드로워(?chat=1). */
  @Test
  void forInbox_aiQuestion_mentionCategory_buildsIssueChatMessage() {
    seedIssue();
    PushMessage m =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L,
                NotificationType.AI_QUESTION,
                PushCategory.MENTION,
                List.of(99L),
                actor,
                issueId,
                null));

    assertThat(m).isNotNull();
    assertThat(m.category()).isEqualTo(PushCategory.MENTION);
    assertThat(m.title()).isEqualTo(key + "-7 로그인 버그");
    assertThat(m.body()).isEqualTo("박민수님이 이슈 챗에서 질문했습니다");
    assertThat(m.url()).isEqualTo("/projects/" + key + "/issues/7?chat=1");
  }

  /** 이슈 챗 멘션(WP-452) — 기본 카테고리 MENTION, 챗 드로워 경로. */
  @Test
  void forInbox_issueChatMention_buildsMentionMessage() {
    seedIssue();
    PushMessage m =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L, NotificationType.ISSUE_CHAT_MENTION, List.of(99L), actor, issueId, null));

    assertThat(m.category()).isEqualTo(PushCategory.MENTION);
    assertThat(m.body()).isEqualTo("박민수님이 이슈 챗에서 회원님을 멘션했습니다");
    assertThat(m.url()).isEqualTo("/projects/" + key + "/issues/7?chat=1");
  }

  /** AI 작업 상태 알림(WP-913) 이벤트 — 원인 상태를 11번째 성분에 실은 이슈 알림. */
  private InboxPushRequestedEvent agentWorkEvent(NotificationType type, String state) {
    return new InboxPushRequestedEvent(
        1L, type, PushCategory.ISSUE, List.of(99L), actor, issueId, null, null, null, null, state);
  }

  /**
   * 담당 AI 반응 없음 멈춤 푸시(WP-3035) — 알림 칸 agentWorkState 에 까닭 OFFLINE 이 실리면 「오프라인」 문구, 그 밖(까닭 없음·다른 값)은
   * 기존 「반응 없음」 문구. 행위자 없는 독립 문구라 이름 접두가 붙지 않는다.
   */
  @Test
  void forInbox_workflowUnresponsive_offlineCauseUsesOfflinePhrase() {
    seedIssue();
    PushMessage offline =
        content.forInbox(agentWorkEvent(NotificationType.WORKFLOW_UNRESPONSIVE, "OFFLINE"));
    PushMessage silence =
        content.forInbox(agentWorkEvent(NotificationType.WORKFLOW_UNRESPONSIVE, null));
    PushMessage other =
        content.forInbox(agentWorkEvent(NotificationType.WORKFLOW_UNRESPONSIVE, "PICKUP"));

    assertThat(offline.body()).isEqualTo("조치 필요 — 담당 AI 오프라인");
    assertThat(silence.body()).isEqualTo("조치 필요 — 담당 AI 반응 없음");
    assertThat(other.body()).isEqualTo("조치 필요 — 담당 AI 반응 없음");
    assertThat(offline.category()).isEqualTo(PushCategory.ISSUE);
  }

  /** 담당 없음 멈춤 푸시(WP-3243) — agentWorkState UNASSIGNED 면 「담당 없음」 문구. */
  @Test
  void forInbox_workflowUnresponsive_unassignedCauseUsesUnassignedPhrase() {
    seedIssue();
    PushMessage m =
        content.forInbox(agentWorkEvent(NotificationType.WORKFLOW_UNRESPONSIVE, "UNASSIGNED"));

    assertThat(m.body()).isEqualTo("조치 필요 — 담당 없음");
  }

  /** 검토 요청(WP-913) — ISSUE 분류, 이슈 상세로(챗 드로워 없이). */
  @Test
  void forInbox_aiReviewRequested_buildsIssueMessage() {
    seedIssue();
    PushMessage m =
        content.forInbox(agentWorkEvent(NotificationType.AI_REVIEW_REQUESTED, "REVIEW"));

    assertThat(m.category()).isEqualTo(PushCategory.ISSUE);
    assertThat(m.title()).isEqualTo(key + "-7 로그인 버그");
    assertThat(m.body()).isEqualTo("박민수님이 검토를 요청했습니다");
    assertThat(m.url()).isEqualTo("/projects/" + key + "/issues/7");
  }

  /** 실패·거절(WP-913) — 원인 상태별 문구, 이슈 상세로. */
  @Test
  void forInbox_aiWorkFailed_textByState() {
    seedIssue();
    PushMessage failed =
        content.forInbox(agentWorkEvent(NotificationType.AI_WORK_FAILED, "FAILED"));
    PushMessage rejected =
        content.forInbox(agentWorkEvent(NotificationType.AI_WORK_FAILED, "REJECTED"));

    assertThat(failed.category()).isEqualTo(PushCategory.ISSUE);
    assertThat(failed.body()).isEqualTo("박민수님이 작업에 실패했습니다");
    assertThat(failed.url()).isEqualTo("/projects/" + key + "/issues/7");
    assertThat(rejected.body()).isEqualTo("박민수님이 작업을 거절했습니다");
    // 종류에 맞지 않는 상태는 종류 문구 그대로(다른 종류의 상태 문구를 빌려 쓰지 않는다).
    assertThat(content.forInbox(agentWorkEvent(NotificationType.AI_WORK_FAILED, "BLOCKED")).body())
        .isEqualTo("박민수님이 작업에 실패했습니다");
  }

  /** 워크플로우 되돌림 한도(WP-1985) — 분류는 AI 작업 실패와 같은 ISSUE, 행위자 이름 뒤 전용 문구, 이슈 상세로. */
  @Test
  void forInbox_workflowVisitLimit_sameCategoryAsAiWorkFailed() {
    seedIssue();
    PushMessage m =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L, NotificationType.WORKFLOW_VISIT_LIMIT, List.of(99L), actor, issueId, null));

    assertThat(PushCategory.of(NotificationType.WORKFLOW_VISIT_LIMIT))
        .isEqualTo(PushCategory.of(NotificationType.AI_WORK_FAILED));
    assertThat(m.category()).isEqualTo(PushCategory.ISSUE);
    assertThat(m.body()).isEqualTo("박민수님이 넘긴 워크플로우 단계가 되돌림 한도에 이르렀습니다");
    assertThat(m.url()).isEqualTo("/projects/" + key + "/issues/7");
  }

  /** 워크플로우 차례 타이머(WP-1987) — 행위자 없는 독립 문구(이름·「시스템」 접두 없음), 분류 ISSUE, 이슈 상세로. */
  @Test
  void forInbox_workflowTurn_standalonePhrase() {
    seedIssue();
    PushMessage remind =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L, NotificationType.WORKFLOW_TURN_REMIND, List.of(99L), null, issueId, null));
    PushMessage escalate =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L, NotificationType.WORKFLOW_TURN_ESCALATE, List.of(99L), null, issueId, null));

    // 진입 알림(WP-2267) — REMIND 와 같은 갈래(행위자 없는 독립 문구, 분류 ISSUE).
    PushMessage entered =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L, NotificationType.WORKFLOW_TURN, List.of(99L), null, issueId, null));
    assertThat(entered.category()).isEqualTo(PushCategory.ISSUE);
    assertThat(entered.body()).isEqualTo("워크플로우 차례가 됐습니다");

    assertThat(remind.category()).isEqualTo(PushCategory.ISSUE);
    assertThat(remind.body()).isEqualTo("워크플로우 차례가 오래 기다리고 있습니다");
    assertThat(escalate.body()).isEqualTo("워크플로우 단계가 오래 멈춰 있습니다 — 관리자 확인이 필요합니다");
    assertThat(remind.url()).isEqualTo("/projects/" + key + "/issues/7");
  }

  /** 담당 AI 반응 없음 멈춤(WP-2249) — 행위자 없는 독립 문구 「조치 필요 — 담당 AI 반응 없음」, 분류 ISSUE, 이슈 상세로. */
  @Test
  void forInbox_workflowUnresponsive_standalonePhrase() {
    seedIssue();
    PushMessage m =
        content.forInbox(
            new InboxPushRequestedEvent(
                1L, NotificationType.WORKFLOW_UNRESPONSIVE, List.of(99L), null, issueId, null));

    assertThat(m.category()).isEqualTo(PushCategory.ISSUE);
    assertThat(m.body()).isEqualTo("조치 필요 — 담당 AI 반응 없음");
    assertThat(m.url()).isEqualTo("/projects/" + key + "/issues/7");
    assertThat(NotificationSettingItem.of(NotificationType.WORKFLOW_UNRESPONSIVE))
        .isEqualTo(NotificationSettingItem.ISSUE_AI_FAILED);
  }

  /** 상태 경로 「답변 필요」(WP-913) — 인박스와 같은 상태별 문구. 상태 없는 AI_QUESTION(챗 질문)은 기존 문구(위 테스트). */
  @Test
  void forInbox_aiQuestion_textByAgentWorkState() {
    seedIssue();
    assertThat(
            content.forInbox(agentWorkEvent(NotificationType.AI_QUESTION, "INPUT_REQUIRED")).body())
        .isEqualTo("박민수님이 답변을 기다리고 있습니다");
    assertThat(
            content.forInbox(agentWorkEvent(NotificationType.AI_QUESTION, "AUTH_REQUIRED")).body())
        .isEqualTo("박민수님이 권한이 필요하다고 알렸습니다");
    assertThat(content.forInbox(agentWorkEvent(NotificationType.AI_QUESTION, "BLOCKED")).body())
        .isEqualTo("박민수님이 작업이 차단됐다고 알렸습니다");
  }

  /**
   * 계정 알림(이슈·일정 없음)은 푸시로 나가지 않는다(WP-2175) — 인박스·SSE fan-out 만 쓴다. forInbox 의 「이슈 id 없으면 null」 분기를
   * 고정해, 나중에 publishPush 를 부르는 쪽에서 오해로 푸시를 기대하지 않게 한다.
   */
  @Test
  void forInbox_계정알림은_이슈와_일정이_없어_푸시로_나가지_않는다() {
    assertThat(
            content.forInbox(
                new InboxPushRequestedEvent(
                    1L,
                    NotificationType.PERSONAL_ASSISTANT_LOGIN_EXPIRING,
                    List.of(1L),
                    null,
                    null,
                    null)))
        .isNull();
    assertThat(
            content.forInbox(
                new InboxPushRequestedEvent(
                    1L,
                    NotificationType.PERSONAL_ASSISTANT_LOGIN_EXPIRED,
                    List.of(1L),
                    null,
                    null,
                    null)))
        .isNull();
  }
}
