package com.workplace.notify.repository;

import static com.workplace.jooq.Tables.APPROVAL_DOCUMENT;
import static com.workplace.jooq.Tables.APPROVAL_LINE_STEP;
import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_POST;
import static com.workplace.jooq.Tables.BOARD_POST_DRAFT;
import static com.workplace.jooq.Tables.CALENDAR_EVENT;
import static com.workplace.jooq.Tables.EVENT_ATTENDEE;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_WATCHER;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_PAGE;

import com.workplace.global.dto.UserSummary;
import com.workplace.global.org.Departments;
import com.workplace.global.share.BoardAccess;
import com.workplace.global.share.ProjectMembership;
import com.workplace.global.share.WikiShareTargets;
import com.workplace.global.share.WikiSpaceMembership;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.tenant.WorkspaceActive;
import com.workplace.global.util.SingleLineTitles;
import com.workplace.notify.dto.NotificationCursor;
import com.workplace.notify.dto.NotificationResponse;
import com.workplace.notify.dto.NotificationType;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.OrderField;
import org.jooq.Query;
import org.jooq.Record1;
import org.jooq.Record2;
import org.jooq.Select;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;

/**
 * notification jOOQ 리포지토리. 모든 조회/변경은 recipientId 스코프로 격리한다.
 *
 * <p>예외: {@link #findUnreadIdsByIssueAndType}·{@link #markReadByIds} 는 시스템 수준·이슈 단위 조회·변경이다 — 재개 때
 * 그 이슈의 모든 받은 사람 알림을 정리한다.
 */
@Repository
@RequiredArgsConstructor
public class NotificationRepository {

  private final DSLContext dsl;

  /**
   * 이슈의 사람(HUMAN) 관계자 id — 보고자 ∪ 담당자 ∪ 워처 중 kind=HUMAN 만(WP-452 AI 질문 알림 수신 후보). AGENT 는 알림을 읽을 사람이
   * 아니라 뺀다. issue·issue_assignee·issue_watcher 는 RLS 대상이라 테넌트 GUC 가 주입된 트랜잭션 안에서 호출해야 한다.
   */
  public List<Long> findHumanStakeholderIds(long issueId) {
    var stakeholders =
        dsl.select(ISSUE.REPORTER_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(issueId))
            .union(
                dsl.select(ISSUE_ASSIGNEE.USER_ID)
                    .from(ISSUE_ASSIGNEE)
                    .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issueId)))
            .union(
                dsl.select(ISSUE_WATCHER.USER_ID)
                    .from(ISSUE_WATCHER)
                    .where(ISSUE_WATCHER.ISSUE_ID.eq(issueId)));
    return dsl.select(USER.ID)
        .from(USER)
        .where(USER.ID.in(stakeholders).and(USER.KIND.eq("HUMAN")))
        .orderBy(USER.ID)
        .fetch(USER.ID);
  }

  /**
   * 이슈 담당 중 활성 사람(HUMAN) id(오름차순) — 워크플로우 담당 AI 반응 없음 멈춤 알림(WP-2249)의 받는 사람 후보. issue_assignee 는
   * RLS 대상이라 테넌트 GUC 가 주입된 트랜잭션 안에서 호출해야 한다.
   */
  public List<Long> findHumanAssigneeIds(long issueId) {
    // create() 는 열람 권한만 거르고 비활성(탈퇴·삭제) 사용자는 거르지 않으므로 findActiveHumanOwnerIds 처럼 워크스페이스 활성 사람만 남긴다.
    return dsl.select(USER.ID)
        .from(ISSUE_ASSIGNEE)
        .join(USER)
        .on(USER.ID.eq(ISSUE_ASSIGNEE.USER_ID))
        .leftJoin(MEMBERSHIP)
        .on(WorkspaceActive.join(ISSUE_ASSIGNEE.USER_ID, ISSUE_ASSIGNEE.TENANT_ID))
        .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issueId))
        .and(USER.KIND.eq("HUMAN"))
        .and(WorkspaceActive.condition())
        .orderBy(USER.ID)
        .fetch(USER.ID);
  }

  /**
   * 주어진 id 중 존재하는 HUMAN 사용자만(입력 순서 무관, 중복 없이 id 오름차순). 멘션 토큰처럼 검증 전 id 를 거를 때 쓴다(WP-650). 종류 조회는
   * {@link #findKinds} 한 곳에서 한다 — 없는 사용자는 결과에서 빠진다(알림 설정 판정은 없는 사용자를 사람으로 보지만, 여기서는 「존재하는 사람」만).
   */
  public List<Long> filterHumanIds(Collection<Long> userIds) {
    if (userIds == null || userIds.isEmpty()) return List.of();
    return findKinds(userIds).entrySet().stream()
        .filter(e -> "HUMAN".equals(e.getValue()))
        .map(Map.Entry::getKey)
        .sorted()
        .toList();
  }

  /** 사용자 id → kind(HUMAN·AGENT). 없는 사용자는 결과에 없다. 알림 수신자·행위자 종류 판정이 모두 이것을 쓴다(WP-913). */
  public Map<Long, String> findKinds(Collection<Long> userIds) {
    Map<Long, String> out = new HashMap<>();
    if (userIds.isEmpty()) return out;
    dsl.select(USER.ID, USER.KIND)
        .from(USER)
        .where(USER.ID.in(userIds))
        .forEach(r -> out.put(r.get(USER.ID), r.get(USER.KIND)));
    return out;
  }

  /** 수신자별 1행씩 batch insert. created_at 은 DB default, read_at 은 null(안읽음). */
  public void insertBatch(
      List<Long> recipientIds, NotificationType type, Long actorId, long issueId, Long commentId) {
    insertBatch(recipientIds, type, actorId, issueId, commentId, null, null, null);
  }

  /**
   * 위 + 상태 이름(WP-869)·AI 작업 상태(WP-913). STATUS_CHANGED 알림은 그때의 새 상태 이름을 남겨, 나중에 상태 이름이 바뀌거나 지워져도 알림
   * 문구가 「그때 바꾼 상태」를 가리키게 한다. AI 작업 상태로 생긴 알림은 원인 상태(REVIEW·FAILED·AUTH_REQUIRED 등)를 남겨, 인박스·푸시가 상태별
   * 문구를 고르게 한다. 상태 이름(statusName)과는 다른 칸이다 — 섞이면 웹이 「상태를 'REVIEW'(으)로 변경」처럼 보인다.
   */
  public void insertBatch(
      List<Long> recipientIds,
      NotificationType type,
      Long actorId,
      long issueId,
      Long commentId,
      String statusName,
      String agentWorkState,
      String actorLabel) {
    List<Query> rows =
        recipientIds.stream()
            .map(
                rid ->
                    (Query)
                        dsl.insertInto(NOTIFICATION)
                            .set(NOTIFICATION.RECIPIENT_ID, rid)
                            .set(NOTIFICATION.ACTOR_ID, actorId)
                            .set(NOTIFICATION.TYPE, type.name())
                            .set(NOTIFICATION.ISSUE_ID, issueId)
                            .set(NOTIFICATION.COMMENT_ID, commentId)
                            .set(NOTIFICATION.STATUS_NAME, statusName)
                            .set(NOTIFICATION.AGENT_WORK_STATE, agentWorkState)
                            // WP-2367: 연동이 낸 변경의 행위자 라벨(행위자 사용자가 없을 때 목록이 이름 대신 보인다)
                            .set(NOTIFICATION.ACTOR_LABEL, actorLabel))
            .toList();
    dsl.batch(rows).execute();
  }

  /**
   * 이벤트 기반 알림 1건 insert — actor 있음, issue_id null, event_id 사용. 초대(CALENDAR_INVITED)/RSVP 변경
   * (CALENDAR_RSVP_CHANGED) 등 캘린더 참석자 알림에 사용.
   */
  public void insertEventNotification(
      long recipientId, NotificationType type, Long actorId, long eventId) {
    dsl.insertInto(NOTIFICATION)
        .set(NOTIFICATION.RECIPIENT_ID, recipientId)
        .set(NOTIFICATION.ACTOR_ID, actorId)
        .set(NOTIFICATION.TYPE, type.name())
        .set(NOTIFICATION.EVENT_ID, eventId)
        .execute();
  }

  /**
   * 일정 알림 한 키(수신자·종류·응답자·일정)의 합침·insert 를 한 줄로 세우는 트랜잭션 advisory 락(WP-2372 리뷰 후속). 부분 유니크 인덱스는 롤링
   * 배포 중 구 파드의 insert 를 깨므로 쓰지 않고, 갱신 전에 이 락을 잡아 거의 동시에 온 두 변경이 서로 갱신 0건을 보고 둘 다 insert 하는 것을 막는다.
   * 락은 트랜잭션 종료 때 풀린다 — 호출자(@Transactional)가 갱신·insert 와 같은 트랜잭션에서 불러야 한다.
   */
  public void lockEventNotificationKey(
      long recipientId, NotificationType type, long actorId, long eventId) {
    dsl.execute(
        "SELECT pg_advisory_xact_lock(hashtext('notify-event'), hashtext(?))",
        TenantContext.require()
            + ":"
            + recipientId
            + ":"
            + type.name()
            + ":"
            + actorId
            + ":"
            + eventId);
  }

  /**
   * 같은 일정·같은 응답자의 아직 안 읽은(보관도 안 한) 알림이 있으면 created_at 만 now() 로 올리고 갱신 행 수를 돌려준다(WP-2372). 한 사람이
   * 응답을 여러 번 바꿔도 주최자의 알림 목록에는 한 줄만 남기고 맨 위로 올리려는 것 — 새 행을 만들지 않는다. 0 이면 합칠 대상이 없다(새로 insert).
   */
  public int refreshUnreadEventNotification(
      long recipientId, NotificationType type, long actorId, long eventId) {
    return dsl.update(NOTIFICATION)
        // DB 시계로 올린다 — insert 의 기본값 now() 와 같은 시계라 합친 행과 새 행의 정렬이 어긋나지 않는다.
        .set(NOTIFICATION.CREATED_AT, DSL.currentOffsetDateTime())
        .where(NOTIFICATION.RECIPIENT_ID.eq(recipientId))
        .and(NOTIFICATION.TYPE.eq(type.name()))
        .and(NOTIFICATION.ACTOR_ID.eq(actorId))
        .and(NOTIFICATION.EVENT_ID.eq(eventId))
        .and(NOTIFICATION.READ_AT.isNull())
        .and(NOTIFICATION.ARCHIVED_AT.isNull())
        .execute();
  }

  /** 게시판 글 알림(새 글 WP-3158·필독 다시 알림 WP-3167) — 받는 사람 수와 상관없이 여러 행 INSERT 한 문장. */
  public void insertBoardPostNotifications(
      List<Long> recipientIds, NotificationType type, long actorId, long postId) {
    var insert =
        dsl.insertInto(
            NOTIFICATION,
            NOTIFICATION.RECIPIENT_ID,
            NOTIFICATION.ACTOR_ID,
            NOTIFICATION.TYPE,
            NOTIFICATION.BOARD_POST_ID);
    for (Long recipientId : recipientIds) {
      insert = insert.values(recipientId, actorId, type.name(), postId);
    }
    insert.execute();
  }

  /** 글 초안 확인 부탁 알림 1건(WP-3169). 초안이 게시·버려지면 FK CASCADE 로 행도 함께 사라진다. */
  public void insertBoardDraftNotification(long reviewerId, long actorId, long draftId) {
    dsl.insertInto(NOTIFICATION)
        .set(NOTIFICATION.RECIPIENT_ID, reviewerId)
        .set(NOTIFICATION.ACTOR_ID, actorId)
        .set(NOTIFICATION.TYPE, NotificationType.BOARD_POST_DRAFT_REVIEW.name())
        .set(NOTIFICATION.BOARD_POST_DRAFT_ID, draftId)
        .execute();
  }

  /** 결재 알림(WP-3196) — 받는 사람 수와 상관없이 여러 행 INSERT 한 문장. actorId 는 처리 불가 알림이면 null. */
  public void insertApprovalNotifications(
      List<Long> recipientIds, NotificationType type, Long actorId, long documentId) {
    var insert =
        dsl.insertInto(
            NOTIFICATION,
            NOTIFICATION.RECIPIENT_ID,
            NOTIFICATION.ACTOR_ID,
            NOTIFICATION.TYPE,
            NOTIFICATION.APPROVAL_DOCUMENT_ID);
    for (Long recipientId : recipientIds) {
      insert = insert.values(recipientId, actorId, type.name(), documentId);
    }
    insert.execute();
  }

  /**
   * 노트 공유 알림 1건 insert(WP-579) — actor 있음, wiki_page_id 사용, message 는 WIKI_SHARED 의 보낸 사람 메시지(없으면
   * null). 노트가 지워지면 FK CASCADE 로 행도 함께 사라진다.
   */
  public void insertWikiShareNotification(
      long recipientId, NotificationType type, long actorId, long pageId, String message) {
    dsl.insertInto(NOTIFICATION)
        .set(NOTIFICATION.RECIPIENT_ID, recipientId)
        .set(NOTIFICATION.ACTOR_ID, actorId)
        .set(NOTIFICATION.TYPE, type.name())
        .set(NOTIFICATION.WIKI_PAGE_ID, pageId)
        .set(NOTIFICATION.MESSAGE, message)
        .execute();
  }

  /**
   * 메일 발송 실패 알림 1건 insert(WP-1786) — 행위자 없는 계정 알림. message=메일 제목, mail_draft_id=그 임시보관. 발송 중 멈춰 결과를
   * 모르는 변형(「보냈는지 확인하지 못함」)은 전용 칸 mail_send_unknown=true 로 가른다.
   */
  public void insertMailSendFailed(
      long recipientId, long draftId, String subject, boolean unknown) {
    dsl.insertInto(NOTIFICATION)
        .set(NOTIFICATION.RECIPIENT_ID, recipientId)
        .set(NOTIFICATION.TYPE, NotificationType.MAIL_SEND_FAILED.name())
        .set(NOTIFICATION.MESSAGE, subject)
        .set(NOTIFICATION.MAIL_DRAFT_ID, draftId)
        .set(NOTIFICATION.MAIL_SEND_UNKNOWN, unknown)
        .execute();
  }

  /**
   * 계정 알림 1건 insert — 가리킬 이슈·일정·노트가 없다. 개인 비서 연결 회수(WP-1170)는 행위자가 회수한 사람이고 message 가 없다. 새 앱
   * 연결(WP-1686)은 행위자가 없고 message 에 앱 이름을 싣는다.
   */
  public void insertAccountNotice(
      long recipientId, NotificationType type, Long actorId, String message) {
    dsl.insertInto(NOTIFICATION)
        .set(NOTIFICATION.RECIPIENT_ID, recipientId)
        .set(NOTIFICATION.ACTOR_ID, actorId)
        .set(NOTIFICATION.TYPE, type.name())
        .set(NOTIFICATION.MESSAGE, message)
        .execute();
  }

  /**
   * AI 사용 한도 대기 알림 1건 insert(WP-2108) — 가리킬 이슈·일정이 없다. scope 를 status_name 칸에, 서버가 만든 본문을 message 에
   * 싣는다(웹이 scope 로 이동 대상을 고른다). 행위자는 한도에 걸린 AI(AI 계정 경로는 null).
   */
  public void insertAiLimitWaitNotice(
      long recipientId, Long actorId, String scope, String message) {
    dsl.insertInto(NOTIFICATION)
        .set(NOTIFICATION.RECIPIENT_ID, recipientId)
        .set(NOTIFICATION.ACTOR_ID, actorId)
        .set(NOTIFICATION.TYPE, NotificationType.AI_ASSISTANT_LIMIT_WAIT.name())
        .set(NOTIFICATION.STATUS_NAME, scope)
        .set(NOTIFICATION.MESSAGE, message)
        .execute();
  }

  /**
   * 일정 변경·취소 알림 1건 insert(WP-712) — 그때의 일정 제목·시작 시각을 함께 남긴다. 취소면 eventId 가 null(가리킬 일정이 없다)이고
   * 목록·푸시는 남긴 제목·시각을 보인다.
   */
  public void insertEventNotice(
      long recipientId,
      NotificationType type,
      long actorId,
      Long eventId,
      String eventTitle,
      OffsetDateTime eventStartsAt) {
    dsl.insertInto(NOTIFICATION)
        .set(NOTIFICATION.RECIPIENT_ID, recipientId)
        .set(NOTIFICATION.ACTOR_ID, actorId)
        .set(NOTIFICATION.TYPE, type.name())
        .set(NOTIFICATION.EVENT_ID, eventId)
        .set(NOTIFICATION.EVENT_TITLE, eventTitle)
        .set(NOTIFICATION.EVENT_STARTS_AT, eventStartsAt)
        .execute();
  }

  /** REMINDER 알림 1건 insert — actor/issue 없음(event_id 만), type=REMINDER, 안읽음. */
  public void insertReminder(long recipientId, long eventId) {
    dsl.insertInto(NOTIFICATION)
        .set(NOTIFICATION.RECIPIENT_ID, recipientId)
        .set(NOTIFICATION.TYPE, NotificationType.REMINDER.name())
        .set(NOTIFICATION.EVENT_ID, eventId)
        .execute();
  }

  /**
   * 최신순 알림 — issue·project(LEFT, 이슈 알림용), calendar_event(LEFT, REMINDER 용), wiki_page(LEFT, 노트 공유
   * 알림의 제목), user(actor, LEFT) 조인으로 표시 필드 합성. 이슈/리마인더가 섞여 있으므로 issue 는 INNER 가 아닌 LEFT JOIN. 이슈가
   * 소프트삭제되면(#618) notification 행은 CASCADE 없이 남지만 issue_id 가 가리키는 이슈는 죽은 링크이므로 목록에서 제외한다 (issue_id 가
   * null 인 리마인더/캘린더 알림은 LEFT JOIN 매치가 없어 이 조건에 영향받지 않는다). 무한스크롤 다음 쪽(#610)은 두 가지로 받는다 — offset 은 정렬
   * 기준(created_at desc, id desc)이 고정이라 앞 쪽이 그대로일 때만 경계가 맞고, 앞 쪽의 행이 빠지면(보관 등) 뒤 행이 당겨져 경계 행을 건너뛴다.
   * 그래서 커서(WP-2373, 마지막 행의 created_at·id)가 있으면 그것을 쓰고 offset 은 무시한다.
   */
  public List<NotificationResponse> listRecent(long recipientId, int limit, long offset) {
    return listRecent(recipientId, false, limit, offset);
  }

  /**
   * 받는 사람이 지금 볼 수 있는 이슈의 알림만(WP-491) — 프로젝트에서 빠진 사람에게 예전 알림이 이슈의 현재 제목을 계속 보여 주지 않게 한다.
   * recipientIsAdmin 은 ADMIN 의 비개인 프로젝트 우회(ProjectAccessGuard 와 같은 규칙)를 위해 호출측이 넘긴다.
   */
  public List<NotificationResponse> listRecent(
      long recipientId, boolean recipientIsAdmin, int limit, long offset) {
    return listRecent(recipientId, recipientIsAdmin, false, limit, offset, null);
  }

  /**
   * 목록의 keyset 쪽(WP-2373) — cursor 가 있으면 (created_at, id) 가 커서보다 뒤인 행만 받고 offset 은 무시한다. cursor 가
   * null 이면 offset 방식 그대로. recipientIsBoardManager 는 게시판 알림의 읽기 판정용({@code board:manage}, WP-3158).
   */
  public List<NotificationResponse> listRecent(
      long recipientId,
      boolean recipientIsAdmin,
      boolean recipientIsBoardManager,
      int limit,
      long offset,
      NotificationCursor cursor) {
    // 보관한 알림은 목록에서 뺀다(WP-1689) — 보관함은 따로 본다.
    return listVisible(
        recipientId,
        recipientIsAdmin,
        recipientIsBoardManager,
        NOTIFICATION.ARCHIVED_AT.isNull(),
        limit,
        offset,
        NOTIFICATION.CREATED_AT,
        cursor,
        NOTIFICATION.CREATED_AT.desc(),
        NOTIFICATION.ID.desc());
  }

  /**
   * 보관함(WP-1690) — 보관한 본인 알림을 최근 보관순(archived_at desc, id desc)으로. select·조인·보이기 조건은 목록과 같다(지운 이슈
   * 제외, 지금 볼 수 있는 프로젝트·일정·노트·게시판만) — 보관함에서 목록과 다른 알림이 보이면 안 된다.
   */
  public List<NotificationResponse> listArchived(
      long recipientId, boolean recipientIsAdmin, int limit, long offset) {
    return listArchived(recipientId, recipientIsAdmin, false, limit, offset, null);
  }

  /** 보관함의 keyset 쪽(WP-2373) — cursor 가 있으면 (archived_at, id) 가 커서보다 뒤인 행만 받고 offset 은 무시한다. */
  public List<NotificationResponse> listArchived(
      long recipientId,
      boolean recipientIsAdmin,
      boolean recipientIsBoardManager,
      int limit,
      long offset,
      NotificationCursor cursor) {
    return listVisible(
        recipientId,
        recipientIsAdmin,
        recipientIsBoardManager,
        NOTIFICATION.ARCHIVED_AT.isNotNull(),
        limit,
        offset,
        NOTIFICATION.ARCHIVED_AT,
        cursor,
        NOTIFICATION.ARCHIVED_AT.desc(),
        NOTIFICATION.ID.desc());
  }

  /**
   * 목록·보관함 공용 조회 — 보관 여부 조건·정렬·커서의 정렬 시각 칼럼만 호출측이 정하고, 나머지(조인·보이기 조건·매핑)는 한 곳에 둔다. cursor 가 있으면
   * (sortField, id) &lt; (cursor.at, cursor.id) 인 행만 받고 offset 은 0 으로 둔다(정렬이 둘 다 내림차순이라 row 비교가 곧
   * 「뒤」다).
   */
  private List<NotificationResponse> listVisible(
      long recipientId,
      boolean recipientIsAdmin,
      boolean recipientIsBoardManager,
      Condition archivedCondition,
      int limit,
      long offset,
      Field<OffsetDateTime> cursorSortField,
      NotificationCursor cursor,
      OrderField<?>... order) {
    // 차례 알림에서 받는 사람이 지금 그 문서의 차례 단계 사용자이면 그 단계 종류(APPROVAL·AGREEMENT), 아니면 null(WP-3196).
    // 다른 결재 알림은 지금 차례 단계가 있어도 null 이다.
    Field<String> turnKind =
        DSL.field(
                DSL.select(APPROVAL_LINE_STEP.KIND)
                    .from(APPROVAL_LINE_STEP)
                    .where(NOTIFICATION.TYPE.eq(NotificationType.APPROVAL_TURN.name()))
                    .and(APPROVAL_LINE_STEP.DOCUMENT_ID.eq(NOTIFICATION.APPROVAL_DOCUMENT_ID))
                    .and(APPROVAL_LINE_STEP.STATE.eq("CURRENT"))
                    .and(APPROVAL_LINE_STEP.USER_ID.eq(recipientId))
                    // 한 사람이 같은 문서의 차례 단계를 둘 가져도 스칼라 서브쿼리가 오류 나지 않게 한 건만
                    .limit(1))
            .as("approval_turn_kind");
    // 처리 불가 알림에서 그 문서가 지금도 처리할 수 없는 사람의 차례에 멈춰 있는가(WP-3196) — 끝났거나 차례가 넘어갔거나 결재자가 복귀했으면 거짓.
    // 알림 재발송용 표시(unavailable_notified_seq)는 점검 때만 바뀌어 늦으므로, 문서 상세와 같이 차례인 사람의 활성 여부로 본다.
    Field<Boolean> approverUnavailable =
        DSL.field(
                NOTIFICATION
                    .TYPE
                    .eq(NotificationType.APPROVAL_APPROVER_UNAVAILABLE.name())
                    .and(APPROVAL_DOCUMENT.STATUS.eq("IN_PROGRESS"))
                    .and(
                        DSL.exists(
                            DSL.selectOne()
                                .from(APPROVAL_LINE_STEP)
                                .where(APPROVAL_LINE_STEP.DOCUMENT_ID.eq(APPROVAL_DOCUMENT.ID))
                                .and(APPROVAL_LINE_STEP.SEQ.eq(APPROVAL_DOCUMENT.CURRENT_SEQ))
                                .andNot(
                                    Departments.activeHumanMember(
                                        APPROVAL_LINE_STEP.USER_ID, NOTIFICATION.TENANT_ID)))))
            .as("approver_unavailable");
    // 커서 조건 — 시각은 timestamptz 와 비교하므로 UTC OffsetDateTime 으로 바꿔 넘긴다
    Condition afterCursor =
        cursor == null
            ? DSL.trueCondition()
            : DSL.row(cursorSortField, NOTIFICATION.ID)
                .lt(DSL.row(OffsetDateTime.ofInstant(cursor.at(), ZoneOffset.UTC), cursor.id()));
    return dsl.select(
            NOTIFICATION.ID,
            NOTIFICATION.TYPE,
            NOTIFICATION.ACTOR_ID,
            USER.NAME,
            NOTIFICATION.ACTOR_LABEL,
            USER.KIND,
            NOTIFICATION.ISSUE_ID,
            PROJECT.KEY,
            ISSUE.NUMBER,
            ISSUE.TITLE,
            NOTIFICATION.COMMENT_ID,
            NOTIFICATION.EVENT_ID,
            EVENT_TITLE,
            EVENT_STARTS_AT,
            NOTIFICATION.WIKI_PAGE_ID,
            WIKI_PAGE.TITLE,
            NOTIFICATION.MESSAGE,
            NOTIFICATION.STATUS_NAME,
            NOTIFICATION.AGENT_WORK_STATE,
            NOTIFICATION.MAIL_DRAFT_ID,
            NOTIFICATION.MAIL_SEND_UNKNOWN,
            NOTIFICATION.READ_AT,
            NOTIFICATION.CREATED_AT,
            NOTIFICATION.ARCHIVED_AT,
            NOTIFICATION.BOARD_POST_ID,
            BOARD_TITLE,
            BOARD_ID,
            BOARD.NAME,
            NOTIFICATION.BOARD_POST_DRAFT_ID,
            NOTIFICATION.APPROVAL_DOCUMENT_ID,
            APPROVAL_DOCUMENT.TITLE,
            APPROVAL_DOCUMENT.DOC_NUMBER,
            turnKind,
            approverUnavailable)
        .from(NOTIFICATION)
        .leftJoin(ISSUE)
        .on(ISSUE.ID.eq(NOTIFICATION.ISSUE_ID))
        .leftJoin(PROJECT)
        .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
        .leftJoin(CALENDAR_EVENT)
        .on(CALENDAR_EVENT.ID.eq(NOTIFICATION.EVENT_ID))
        .leftJoin(WIKI_PAGE)
        .on(WIKI_PAGE.ID.eq(NOTIFICATION.WIKI_PAGE_ID))
        .leftJoin(BOARD_POST)
        .on(BOARD_POST.ID.eq(NOTIFICATION.BOARD_POST_ID))
        .leftJoin(BOARD_POST_DRAFT)
        .on(BOARD_POST_DRAFT.ID.eq(NOTIFICATION.BOARD_POST_DRAFT_ID))
        .leftJoin(BOARD)
        .on(BOARD.ID.eq(DSL.coalesce(BOARD_POST.BOARD_ID, BOARD_POST_DRAFT.BOARD_ID)))
        .leftJoin(APPROVAL_DOCUMENT)
        .on(APPROVAL_DOCUMENT.ID.eq(NOTIFICATION.APPROVAL_DOCUMENT_ID))
        .leftJoin(USER)
        .on(USER.ID.eq(NOTIFICATION.ACTOR_ID))
        .where(
            NOTIFICATION
                .RECIPIENT_ID
                .eq(recipientId)
                .and(archivedCondition)
                .and(afterCursor)
                .and(ISSUE.DELETED_AT.isNull())
                .and(readableByRecipient(recipientId, recipientIsAdmin, recipientIsBoardManager)))
        .orderBy(order)
        .limit(limit)
        .offset(cursor == null ? offset : 0)
        .fetch(
            r -> {
              OffsetDateTime created = r.get(NOTIFICATION.CREATED_AT);
              OffsetDateTime archived = r.get(NOTIFICATION.ARCHIVED_AT);
              OffsetDateTime eventStart = r.get(EVENT_STARTS_AT);
              return new NotificationResponse(
                  r.get(NOTIFICATION.ID),
                  r.get(NOTIFICATION.TYPE),
                  r.get(NOTIFICATION.ACTOR_ID),
                  // 행위자 사용자가 없고 연동 라벨이 있으면 라벨(WP-2367), 아니면 기존 이름(없으면 null 그대로)
                  r.get(NOTIFICATION.ACTOR_ID) == null && r.get(NOTIFICATION.ACTOR_LABEL) != null
                      ? r.get(NOTIFICATION.ACTOR_LABEL)
                      : r.get(USER.NAME),
                  // 연동 라벨 알림은 이력·홈 활동처럼 SYSTEM 종류로 낸다(웹이 사람 이름 템플릿 대신 행위자 없는 문구를 쓴다)
                  r.get(NOTIFICATION.ACTOR_ID) == null && r.get(NOTIFICATION.ACTOR_LABEL) != null
                      ? UserSummary.SYSTEM_KIND
                      : r.get(USER.KIND),
                  r.get(NOTIFICATION.ISSUE_ID),
                  r.get(PROJECT.KEY),
                  r.get(ISSUE.NUMBER),
                  r.get(ISSUE.TITLE),
                  r.get(NOTIFICATION.COMMENT_ID),
                  r.get(NOTIFICATION.EVENT_ID),
                  r.get(EVENT_TITLE),
                  eventStart == null ? null : eventStart.toInstant(),
                  r.get(NOTIFICATION.WIKI_PAGE_ID),
                  // 제목을 비워 둔 노트는 「제목 없음」 — 빈 이름이 「노트 「」을 공유했습니다」로 보였다(WP-1069). 노트 알림이 아니면 null
                  r.get(NOTIFICATION.WIKI_PAGE_ID) == null
                      ? null
                      : SingleLineTitles.orUntitled(r.get(WIKI_PAGE.TITLE)),
                  r.get(NOTIFICATION.MESSAGE),
                  r.get(NOTIFICATION.STATUS_NAME),
                  r.get(NOTIFICATION.AGENT_WORK_STATE),
                  r.get(NOTIFICATION.MAIL_DRAFT_ID),
                  Boolean.TRUE.equals(r.get(NOTIFICATION.MAIL_SEND_UNKNOWN)),
                  r.get(NOTIFICATION.READ_AT) != null,
                  created == null ? null : created.toInstant(),
                  archived == null ? null : archived.toInstant(),
                  r.get(NOTIFICATION.BOARD_POST_ID),
                  r.get(BOARD_TITLE),
                  r.get(BOARD_ID),
                  r.get(BOARD.NAME),
                  r.get(NOTIFICATION.BOARD_POST_DRAFT_ID),
                  r.get(NOTIFICATION.APPROVAL_DOCUMENT_ID),
                  r.get(APPROVAL_DOCUMENT.TITLE),
                  r.get(APPROVAL_DOCUMENT.DOC_NUMBER),
                  r.get(turnKind),
                  Boolean.TRUE.equals(r.get(approverUnavailable)));
            });
  }

  /**
   * 알림에 보일 일정 제목·시작 시각 — 알림에 남긴 값(변경·취소 알림, WP-712)이 있으면 그것, 없으면(초대·응답·리마인더) 지금 일정 행의 값. 취소 알림은 일정
   * 행이 없어 남긴 값만 있다.
   */
  private static final org.jooq.Field<String> EVENT_TITLE =
      DSL.coalesce(NOTIFICATION.EVENT_TITLE, CALENDAR_EVENT.TITLE).as("event_title_shown");

  private static final org.jooq.Field<OffsetDateTime> EVENT_STARTS_AT =
      DSL.coalesce(NOTIFICATION.EVENT_STARTS_AT, CALENDAR_EVENT.STARTS_AT)
          .as("event_starts_at_shown");

  /** 게시판 알림의 제목·게시판 — 글 알림이면 글, 초안 확인 부탁(WP-3169)이면 초안의 값. 한 알림은 둘 중 하나만 가리킨다. */
  private static final Field<String> BOARD_TITLE =
      DSL.coalesce(BOARD_POST.TITLE, BOARD_POST_DRAFT.TITLE).as("board_title_shown");

  private static final Field<Long> BOARD_ID =
      DSL.coalesce(BOARD_POST.BOARD_ID, BOARD_POST_DRAFT.BOARD_ID).as("board_id_shown");

  /** 안읽음 수. listRecent() 와 동일하게 소프트삭제된 이슈를 참조하는 알림은 제외한다(#618, 뱃지-목록 카운트 불일치 방지). */
  public long countUnread(long recipientId) {
    return countUnread(recipientId, false);
  }

  /** 안읽음 수 — 목록과 같은 조건(볼 수 없는 프로젝트의 이슈 알림 제외, WP-491)이라 뱃지와 목록이 어긋나지 않는다. */
  public long countUnread(long recipientId, boolean recipientIsAdmin) {
    return countUnread(recipientId, recipientIsAdmin, false);
  }

  /** 위 + 게시판 관리 권한(WP-3158). */
  public long countUnread(
      long recipientId, boolean recipientIsAdmin, boolean recipientIsBoardManager) {
    return dsl.fetchCount(
        dsl.selectOne()
            .from(NOTIFICATION)
            .leftJoin(ISSUE)
            .on(ISSUE.ID.eq(NOTIFICATION.ISSUE_ID))
            .leftJoin(PROJECT)
            .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
            .where(
                NOTIFICATION
                    .RECIPIENT_ID
                    .eq(recipientId)
                    .and(NOTIFICATION.READ_AT.isNull())
                    // 목록과 같이 보관한 알림은 세지 않는다(WP-1689) — ADMIN 여부와 무관하게 두 갈래 모두.
                    .and(NOTIFICATION.ARCHIVED_AT.isNull())
                    .and(ISSUE.DELETED_AT.isNull())
                    .and(
                        readableByRecipient(
                            recipientId, recipientIsAdmin, recipientIsBoardManager))));
  }

  /**
   * 이슈 알림이면 받는 사람이 그 프로젝트를 지금 볼 수 있어야 한다(WP-491) — ProjectAccessGuard.isReadable 과 같은 규칙: OPEN 은
   * 전원, TEAM 은 멤버 또는 ADMIN, PERSONAL 은 멤버(소유자)만. 쿼리는 ISSUE·PROJECT 를 LEFT JOIN 해야 한다.
   *
   * <p>일정 알림(초대·리마인더 등)이면 받는 사람이 그 일정을 지금 볼 수 있어야 한다(WP-517) — 주최자이거나 참석자. 참석자에서 빠진 사람에게 예전 초대 알림이
   * 일정의 현재 제목·시각을 계속 보여 주지 않게 한다(캘린더 조회의 accessibleBy 와 같은 규칙).
   */
  private Condition readableByRecipient(
      long recipientId, boolean recipientIsAdmin, boolean recipientIsBoardManager) {
    Condition issueReadable =
        NOTIFICATION
            .ISSUE_ID
            .isNull()
            .or(
                projectReadableBy(
                    // 멤버 = 직접 멤버 또는 멤버로 둔 조직도 부서의 구성원(WP-1057).
                    ProjectMembership.isMember(ISSUE.PROJECT_ID, DSL.val(recipientId)),
                    recipientIsAdmin ? DSL.trueCondition() : DSL.falseCondition()));
    Condition eventReadable =
        NOTIFICATION
            .EVENT_ID
            .isNull()
            .or(
                DSL.exists(
                    DSL.selectOne()
                        .from(CALENDAR_EVENT.as("ev"))
                        .where(CALENDAR_EVENT.as("ev").ID.eq(NOTIFICATION.EVENT_ID))
                        .and(
                            CALENDAR_EVENT
                                .as("ev")
                                .OWNER_ID
                                .eq(recipientId)
                                .or(
                                    DSL.exists(
                                        DSL.selectOne()
                                            .from(EVENT_ATTENDEE)
                                            .where(
                                                EVENT_ATTENDEE.EVENT_ID.eq(NOTIFICATION.EVENT_ID))
                                            .and(EVENT_ATTENDEE.USER_ID.eq(recipientId)))))));
    return issueReadable
        .and(eventReadable)
        .and(wikiReadableByRecipient(recipientId))
        .and(boardReadableByRecipient(recipientId, recipientIsBoardManager))
        .and(draftReviewedByRecipient(recipientId))
        .and(approvalReadableByRecipient(recipientId));
  }

  /** 초안 확인 부탁(WP-3169)이면 받는 사람이 그 초안의 확인할 사람이어야 한다 — 초안은 그 사람만 보므로 게시판 읽기 권한은 보지 않는다. */
  private static Condition draftReviewedByRecipient(long recipientId) {
    var draft = BOARD_POST_DRAFT.as("nr_dr");
    return NOTIFICATION
        .BOARD_POST_DRAFT_ID
        .isNull()
        .or(
            DSL.exists(
                DSL.selectOne()
                    .from(draft)
                    .where(draft.ID.eq(NOTIFICATION.BOARD_POST_DRAFT_ID))
                    .and(draft.REVIEWER_ID.eq(recipientId))));
  }

  /**
   * 결재 알림이면 받는 사람이 그 문서를 지금도 볼 수 있어야 한다(WP-3196) — 기안자이거나 결재선(결재·합의·참조)에 든 사람. 결재선에서 빠진 사람에게 문서
   * 제목·번호를 계속 보여 주지 않는다. 결재 모듈을 부르지 않고 jOOQ 표로 직접 판정한다(모듈 경계).
   */
  private static Condition approvalReadableByRecipient(long recipientId) {
    var doc = APPROVAL_DOCUMENT.as("nr_ad");
    var step = APPROVAL_LINE_STEP.as("nr_as");
    return NOTIFICATION
        .APPROVAL_DOCUMENT_ID
        .isNull()
        .or(
            DSL.exists(
                DSL.selectOne()
                    .from(doc)
                    .where(doc.ID.eq(NOTIFICATION.APPROVAL_DOCUMENT_ID))
                    .and(
                        doc.DRAFTER_ID
                            .eq(recipientId)
                            .or(
                                DSL.exists(
                                    DSL.selectOne()
                                        .from(step)
                                        .where(step.DOCUMENT_ID.eq(doc.ID))
                                        .and(step.USER_ID.eq(recipientId)))))));
  }

  /**
   * 게시판 글 알림(새 글·필독 다시 알림)이면 받는 사람이 그 게시판을 지금도 읽을 수 있어야 한다(WP-3158) — 범위에서 빠진 사람에게 글 제목을 계속 보여 주지
   * 않게 한다. 규칙은 게시판과 같은 {@link BoardAccess#canRead}.
   */
  private static Condition boardReadableByRecipient(long recipientId, boolean boardManager) {
    var post = BOARD_POST.as("nr_bp");
    var board = BOARD.as("nr_bd");
    // 판정은 알림 행마다가 아니라 게시판마다 한 번 한다(바깥 행을 보지 않는 부분 질의).
    var readableBoards =
        DSL.select(board.ID)
            .from(board)
            .where(BoardAccess.canRead(board.ID, DSL.val(recipientId), boardManager));
    return NOTIFICATION
        .BOARD_POST_ID
        .isNull()
        .or(
            DSL.exists(
                DSL.selectOne()
                    .from(post)
                    .where(post.ID.eq(NOTIFICATION.BOARD_POST_ID))
                    .and(post.BOARD_ID.in(readableBoards))));
  }

  /**
   * 노트 공유 알림이면 받는 사람이 그 노트를 지금도 열 수 있어야 한다(WP-579, WP-491·517 과 같은 방식으로 못 열면 목록·안읽음 수에서 뺀다) — 지정에서
   * 빠지거나 공유가 해제·만료돼도 예전 알림이 노트의 현재(바뀐) 제목을 계속 보여 주지 않게 한다. 열 수 있는 경우: 노트 스페이스의 멤버(직접 멤버이거나 멤버로 둔
   * 조직도 부서·하위 부서의 구성원 — 공용 {@link WikiSpaceMembership#isMember}, WP-1052)이거나, 이 노트를 지금 덮는(자기 공유 또는
   * 하위 포함 조상 공유) 만료 전 공유에 받는 사람이 지정한 사람으로 들어 있거나, 지정한 조직도 부서(하위 부서 포함)의 구성원이다(WP-1023). 조상 공유는 그
   * 사이(노트 포함)에 상속이 멈추는 페이지(상위 공유 제외 표시·따로 켠 공유, WP-987)가 없을 때만 덮는다 — {@code WikiShareAccess} 의 범위
   * 판정과 같은 규칙.
   *
   * <p>알림을 누르면 가는 입구({@code WikiShareAccess#entry} — 멤버 또는 {@code
   * WikiShareRepository#findCoveringTokens} 가 찾은 지정 공유 토큰)와 <b>같은 규칙</b>이어야 한다. 워크스페이스 전체 공유는 입구가
   * 토큰을 주지 않으므로(토큰을 페이지 id 로 캐낼 수 없게) 여기서도 열 수 있음으로 보지 않는다 — 보이는데 누르면 「열 수 없음」이 되지 않게. 지정 목록은 대상이
   * PEOPLE 이 아니게 되면 비워진다. 둘이 같은지는 WikiShareNotificationTest.notification_visibility_matches_entry 가
   * 지킨다. 조상 체인은 자기 포함 재귀로 구해 이동도 즉시 반영한다. 대상 판정(지정한 사람·지정한 부서 구성원, WP-1023)은 공용 {@link
   * WikiShareTargets#listedOn} 을 그대로 끼워 쓴다 — 입구({@code WikiShareRepository})와 같은 조건이라 갈라지지 않고,
   * notify 가 wiki 패키지를 import 하지 않는다. 그 안의 「내 부서와 그 상위 부서」 부분 질의는 바깥 행을 보지 않아 목록 조회당 한 번만 계산된다. 쿼리는
   * NOTIFICATION 을 별칭 없이 써야 한다.
   */
  private static Condition wikiReadableByRecipient(long recipientId) {
    return NOTIFICATION
        .WIKI_PAGE_ID
        .isNull()
        .or(
            DSL.condition(
                """
                exists (
                  select 1 from wiki_page wp
                  where wp.id = notification.wiki_page_id
                    and (
                      ({0})
                      or exists (
                        with recursive chain(id, parent_id, depth) as (
                          select id, parent_id, 0 from wiki_page where id = notification.wiki_page_id
                          union
                          select p.id, p.parent_id, c.depth + 1 from wiki_page p join chain c on p.id = c.parent_id
                          where c.depth < 1000
                        )
                        select 1 from wiki_page_share s
                        join chain sc on sc.id = s.page_id
                        where (sc.depth = 0 or s.include_children)
                          and (s.expires_at is null or s.expires_at > now())
                          and {1}
                          and not exists (
                            select 1 from chain b
                            where b.depth < sc.depth
                              and (exists (select 1 from wiki_page_share_exclusion e where e.page_id = b.id)
                                   or exists (select 1 from wiki_page_share s2 where s2.page_id = b.id
                                              and (s2.expires_at is null or s2.expires_at > now())))
                          )
                      )
                    )
                )
                """,
                // 스페이스 멤버 판정(직접 멤버 또는 멤버로 둔 조직도 부서의 구성원, WP-1052)도 입구와 같은 한 규칙 — 별칭 wp 의 스페이스 열.
                WikiSpaceMembership.isMember(
                    DSL.field(DSL.name("wp", "space_id"), Long.class), DSL.val(recipientId)),
                // 대상 판정(지정한 사람·지정한 부서 구성원)은 입구 판정과 같은 한 규칙(WP-1023) — 별칭 s 의 공유 id 열과 받는 사람 값.
                WikiShareTargets.listedOn(
                    DSL.field(DSL.name("s", "id"), Long.class), DSL.val(recipientId))));
  }

  /**
   * 이슈 프로젝트의 활성 사람 OWNER id(id 순) — 워크플로우 되돌림 한도 알림(WP-1985)의 수신 후보. OWNER 는 직접 멤버 행에만 있다(부서로 들어온
   * 사람은 MEMBER 고정, V233). AI OWNER 는 알림을 읽을 사람이 아니라 빼고, 활성은 프로젝트 멤버 목록과 같은 규칙({@link
   * WorkspaceActive} — 전역 활성 + 그 워크스페이스 멤버십 ACTIVE)이다. project_member·issue 는 RLS 대상이라 테넌트 GUC 가
   * 주입된 트랜잭션 안에서 부른다.
   */
  public List<Long> findActiveHumanOwnerIds(long issueId) {
    return dsl.select(USER.ID)
        .from(PROJECT_MEMBER)
        .join(ISSUE)
        .on(ISSUE.PROJECT_ID.eq(PROJECT_MEMBER.PROJECT_ID))
        .join(USER)
        .on(USER.ID.eq(PROJECT_MEMBER.USER_ID))
        .leftJoin(MEMBERSHIP)
        .on(WorkspaceActive.join(PROJECT_MEMBER.USER_ID, PROJECT_MEMBER.TENANT_ID))
        .where(ISSUE.ID.eq(issueId))
        .and(PROJECT_MEMBER.ROLE.eq("OWNER"))
        .and(USER.KIND.eq("HUMAN"))
        .and(WorkspaceActive.condition())
        .orderBy(USER.ID)
        .fetch(USER.ID);
  }

  /**
   * 이슈 알림을 새로 만들 수신자 중 그 이슈의 프로젝트를 지금 볼 수 있는 사람만 남긴다(WP-501). 규칙은 목록 숨김(WP-491)과 같다 — 빠진 사람에게 알림 행을
   * 만들면 웹 푸시가 생성 시점의 이슈 제목을 그대로 실어 보낸다.
   */
  public List<Long> filterCanReadIssue(long issueId, Collection<Long> userIds) {
    if (userIds.isEmpty()) return List.of();
    Condition admin =
        DSL.exists(
            DSL.selectOne()
                .from(USER_ROLE)
                .join(ROLE)
                .on(ROLE.ID.eq(USER_ROLE.ROLE_ID))
                .where(USER_ROLE.USER_ID.eq(USER.ID), ROLE.NAME.eq("ADMIN")));
    // 멤버 = 직접 멤버 또는 멤버로 둔 조직도 부서의 구성원(WP-1057). 사람이 바깥 열(USER.ID)이라 상위 부서 재귀를 수신자마다 돌지 않게, 직접 멤버는
    // (프로젝트, 사람) 조인으로 보고 부서 쪽은 이 이슈 프로젝트의 부서 구성원을 후보로 좁혀 한 번만 구한다(같은 규칙 — 공용 ProjectMembership).
    var ci = ISSUE.as("nr_ci");
    Field<Long> projectId = DSL.field(DSL.select(ci.PROJECT_ID).from(ci).where(ci.ID.eq(issueId)));
    var dept =
        ProjectMembership.departmentAudience("nr_dept", g -> g.PROJECT_ID.eq(projectId), userIds);
    Condition member =
        PROJECT_MEMBER
            .USER_ID
            .isNotNull()
            .or(USER.ID.in(DSL.select(dept.userId()).from(dept.table())));
    return dsl.select(USER.ID)
        .from(USER)
        .join(ISSUE)
        .on(ISSUE.ID.eq(issueId))
        .join(PROJECT)
        .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
        .leftJoin(PROJECT_MEMBER)
        .on(PROJECT_MEMBER.PROJECT_ID.eq(ISSUE.PROJECT_ID))
        .and(PROJECT_MEMBER.USER_ID.eq(USER.ID))
        .where(USER.ID.in(userIds), projectReadableBy(member, admin))
        .fetch(USER.ID);
  }

  /**
   * ISSUE·PROJECT 가 조인된 쿼리에서 프로젝트 멤버(member)인 사람이 그 프로젝트를 볼 수 있는가 — ProjectAccessGuard.isReadable 과
   * 같은 규칙: OPEN 은 전원, TEAM 은 멤버 또는 ADMIN, PERSONAL 은 멤버(소유자)만. 삭제된 프로젝트는 누구도 볼 수 없다(WP-563) — 프로젝트
   * 삭제는 프로젝트 행에만 deleted_at 을 찍고 이슈는 그대로 두므로, 이슈 삭제(#618) 조건만으로는 그 알림이 목록·안읽음 수에 남는다.
   */
  private static Condition projectReadableBy(Condition member, Condition isAdmin) {
    return PROJECT
        .DELETED_AT
        .isNull()
        .and(PROJECT.TYPE.eq("OPEN").or(PROJECT.TYPE.ne("PERSONAL").and(isAdmin)).or(member));
  }

  /** 단건 읽음 — recipient 스코프 + 이미 읽은 건·보관된 건(WP-1689) 제외. 영향 행 수 반환(타인 id 면 0). */
  public int markRead(long recipientId, long id) {
    return dsl.update(NOTIFICATION)
        .set(NOTIFICATION.READ_AT, OffsetDateTime.now())
        .where(
            NOTIFICATION
                .ID
                .eq(id)
                .and(NOTIFICATION.RECIPIENT_ID.eq(recipientId))
                .and(NOTIFICATION.READ_AT.isNull())
                .and(NOTIFICATION.ARCHIVED_AT.isNull()))
        .execute();
  }

  /** 본인의 한 이슈 알림 중 안 읽은 것을 읽음으로 — 바뀐 알림 id 를 돌려준다(WP-720, AI 가 그 이슈를 처리한 뒤 한 번에). */
  public List<Long> markReadByIssue(long recipientId, long issueId) {
    return dsl.update(NOTIFICATION)
        .set(NOTIFICATION.READ_AT, OffsetDateTime.now())
        .where(
            NOTIFICATION
                .RECIPIENT_ID
                .eq(recipientId)
                .and(NOTIFICATION.ISSUE_ID.eq(issueId))
                .and(NOTIFICATION.READ_AT.isNull())
                .and(NOTIFICATION.ARCHIVED_AT.isNull()))
        .returning(NOTIFICATION.ID)
        .fetch(NOTIFICATION.ID);
  }

  /**
   * 한 이슈의 특정 종류 알림 중 안 읽은 것의 id — 모든 받는 사람 것(WP-2351). 반응 없음 멈춤이 풀릴 때 재개 트랜잭션 안에서 불러, 그 순간 커밋돼 보이는
   * 「조치 필요」 알림만 정리 대상으로 잡는다. 보관된 알림도 포함한다(보관함에서 안 읽음으로 남지 않게).
   */
  public List<Long> findUnreadIdsByIssueAndType(long issueId, String type) {
    return dsl.select(NOTIFICATION.ID)
        .from(NOTIFICATION)
        .where(
            NOTIFICATION
                .ISSUE_ID
                .eq(issueId)
                .and(NOTIFICATION.TYPE.eq(type))
                .and(NOTIFICATION.READ_AT.isNull()))
        .fetch(NOTIFICATION.ID);
  }

  /**
   * 주어진 알림 중 아직 안 읽은 것을 받는 사람과 상관없이 읽음으로(WP-2351) — {@link #findUnreadIdsByIssueAndType} 로 잡아 둔 반응
   * 없음 알림을 정리한다. archived_at 은 그대로 둔다. 그사이 받는 사람이 읽은 알림은 건너뛴다. 바뀐 (recipientId, id) 쌍을 돌려준다.
   */
  public List<Record2<Long, Long>> markReadByIds(Collection<Long> ids) {
    if (ids.isEmpty()) return List.of();
    return dsl.update(NOTIFICATION)
        .set(NOTIFICATION.READ_AT, OffsetDateTime.now())
        .where(NOTIFICATION.ID.in(ids).and(NOTIFICATION.READ_AT.isNull()))
        .returningResult(NOTIFICATION.RECIPIENT_ID, NOTIFICATION.ID)
        .fetch();
  }

  /** 본인 안읽음 전체 읽음 — 보관된 알림(목록에 없는 것)은 건드리지 않는다(WP-1689). 영향 행 수 반환. */
  public int markAllRead(long recipientId) {
    return dsl.update(NOTIFICATION)
        .set(NOTIFICATION.READ_AT, OffsetDateTime.now())
        .where(
            NOTIFICATION
                .RECIPIENT_ID
                .eq(recipientId)
                .and(NOTIFICATION.READ_AT.isNull())
                .and(NOTIFICATION.ARCHIVED_AT.isNull()))
        .execute();
  }

  /**
   * 본인의 읽은 알림을 모두 보관(WP-1689) — 보관한 알림 id 를 돌려준다(웹이 그 묶음만 되돌리기). 읽은 알림만 보관하므로 read_at 은 바꾸지 않는다.
   * 목록에 보이는 알림만 보관한다({@link #visibleIds}) — recipientIsAdmin 은 listRecent 와 같은 ADMIN 갈래,
   * recipientIsBoardManager 는 게시판 알림의 읽기 판정({@code board:manage}, WP-3158).
   *
   * <p>기준 시각은 JVM 시각 하나를 보관 시각과 「이때까지 읽은 것」 경계로 함께 쓴다 — read_at 을 쓰는 markRead* 가 JVM 시각을 쓰므로 같은 시계로
   * 비교해야 「모두 읽음」 직후의 보관이 방금 읽은 알림을 놓치지 않는다(DB now() 는 트랜잭션 시작 시각이라 같은 트랜잭션에서 읽음 → 보관하면 빠진다).
   */
  public List<Long> archiveRead(long recipientId, boolean recipientIsAdmin) {
    return archiveRead(recipientId, recipientIsAdmin, false);
  }

  /** 위 + 게시판 관리 권한(WP-3158). */
  public List<Long> archiveRead(
      long recipientId, boolean recipientIsAdmin, boolean recipientIsBoardManager) {
    OffsetDateTime now = OffsetDateTime.now();
    return dsl.update(NOTIFICATION)
        .set(NOTIFICATION.ARCHIVED_AT, now)
        .where(
            NOTIFICATION
                .RECIPIENT_ID
                .eq(recipientId)
                // read_at <= now — NULL(안 읽음)은 비교가 참이 아니라 읽은 알림만 남는다.
                .and(NOTIFICATION.READ_AT.le(now))
                .and(NOTIFICATION.ARCHIVED_AT.isNull())
                .and(
                    NOTIFICATION.ID.in(
                        visibleIds(recipientId, recipientIsAdmin, recipientIsBoardManager))))
        .returning(NOTIFICATION.ID)
        .fetch(NOTIFICATION.ID);
  }

  /**
   * 목록(listRecent)에 지금 보이는 본인 알림 id — 같은 보이기 조건(지운 이슈 제외, 볼 수 있는 프로젝트·일정·노트·게시판만). 보관이 목록에 없는 행까지
   * 치워 「N개 보관」이 사용자가 본 것보다 커지지 않게 한다. 보이기 조건이 ISSUE·PROJECT LEFT JOIN 을 요구하므로 UPDATE 에 바로 걸지 않고 부분
   * 질의로 둔다 (조건이 별칭 없는 notification 을 가리키므로 부분 질의 안의 notification 으로 묶인다).
   */
  private Select<Record1<Long>> visibleIds(
      long recipientId, boolean recipientIsAdmin, boolean recipientIsBoardManager) {
    return DSL.select(NOTIFICATION.ID)
        .from(NOTIFICATION)
        .leftJoin(ISSUE)
        .on(ISSUE.ID.eq(NOTIFICATION.ISSUE_ID))
        .leftJoin(PROJECT)
        .on(PROJECT.ID.eq(ISSUE.PROJECT_ID))
        .where(
            NOTIFICATION
                .RECIPIENT_ID
                .eq(recipientId)
                .and(ISSUE.DELETED_AT.isNull())
                .and(readableByRecipient(recipientId, recipientIsAdmin, recipientIsBoardManager)));
  }

  /**
   * 보관 되돌리기(WP-1689) — 주어진 id 중 본인 것이면서 보관된 것만 목록으로 돌려놓고 그 id 를 돌려준다. 남의 id·보관 안 된 id 는 조건에서 걸러져 소리
   * 없이 무시된다(남의 알림이 있는지 알려 주지 않게). 개수 상한은 컨트롤러가 건다.
   *
   * <p>WP-1690: read_at 도 지금으로 바꾼다. 그대로 두면 읽은 지 7일 넘은 알림은 되돌리자마자 다음 자동 보관 작업({@link
   * #autoArchiveReadBefore})이 다시 골라 보관함으로 돌려보낸다. 읽은 상태는 유지되고(「읽은 상태로 목록에 돌아감」), 자동 보관 시계만 되돌린 때부터
   * 다시 7일이 된다. 시각은 archiveRead 와 같은 이유로 JVM 시각 한 번을 쓴다.
   */
  public List<Long> unarchive(long recipientId, Collection<Long> ids) {
    if (ids.isEmpty()) return List.of();
    OffsetDateTime now = OffsetDateTime.now();
    return dsl.update(NOTIFICATION)
        .setNull(NOTIFICATION.ARCHIVED_AT)
        .set(NOTIFICATION.READ_AT, now)
        .where(
            NOTIFICATION
                .RECIPIENT_ID
                .eq(recipientId)
                .and(NOTIFICATION.ID.in(ids))
                .and(NOTIFICATION.ARCHIVED_AT.isNotNull()))
        .returning(NOTIFICATION.ID)
        .fetch(NOTIFICATION.ID);
  }

  /**
   * 자동 보관(WP-1690) — 읽은 지 오래된(read_at &lt; cutoff) 미보관 알림을 최대 batch 개 골라 보관하고 바꾼 수를 돌려준다. 안 읽은
   * 알림(read_at null)은 조건에서 빠져 보관되지 않는다. 시스템 잡이 쓰므로 수신자 조건이 없고 테넌트 범위는 RLS 가 정한다. 한 번에 바꾸는 행 수를 묶음으로
   * 끊어 긴 락·트랜잭션을 피한다(호출자가 0 이 될 때까지 반복). 보관 시각은 archiveRead 와 같이 JVM 시각이다.
   */
  public int autoArchiveReadBefore(OffsetDateTime cutoff, int batch) {
    return dsl.update(NOTIFICATION)
        .set(NOTIFICATION.ARCHIVED_AT, OffsetDateTime.now())
        .where(
            NOTIFICATION.ID.in(
                DSL.select(NOTIFICATION.ID)
                    .from(NOTIFICATION)
                    .where(NOTIFICATION.ARCHIVED_AT.isNull().and(NOTIFICATION.READ_AT.lt(cutoff)))
                    .limit(batch)))
        .execute();
  }

  /**
   * 보관 알림 정리(WP-1690) — 보관한 지 오래된(archived_at &lt; cutoff) 알림을 최대 batch 개 지우고 지운 수를 돌려준다. 보관되지 않은
   * 알림은 아무리 오래돼도 남는다. 수신자 조건 없음(RLS 테넌트 범위), 묶음 단위 반복은 호출자가 한다. 고르기는 V302 의
   * idx_notification_archived_at 을 탄다.
   */
  public int deleteArchivedBefore(OffsetDateTime cutoff, int batch) {
    return dsl.deleteFrom(NOTIFICATION)
        .where(
            NOTIFICATION.ID.in(
                DSL.select(NOTIFICATION.ID)
                    .from(NOTIFICATION)
                    .where(NOTIFICATION.ARCHIVED_AT.lt(cutoff))
                    .limit(batch)))
        .execute();
  }
}
