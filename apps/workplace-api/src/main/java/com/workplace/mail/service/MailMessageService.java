package com.workplace.mail.service;

import com.workplace.auth.service.AssistantResolver;
import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.dto.BodyTarget;
import com.workplace.mail.dto.EmailAccountResponse;
import com.workplace.mail.dto.EmailMessageDetail;
import com.workplace.mail.dto.EmailMessageSummary;
import com.workplace.mail.dto.MailListCursor;
import com.workplace.mail.dto.MailSummaryResponse;
import com.workplace.mail.dto.MailSyncStatus;
import com.workplace.mail.dto.MailUnreadCounts;
import com.workplace.mail.dto.MarkAllReadRequest;
import com.workplace.mail.event.InlineContentIdBackfillRequestedEvent;
import com.workplace.mail.event.MessagesSeenChangedEvent;
import com.workplace.mail.exception.EmailAccountNotFoundException;
import com.workplace.mail.exception.EmailFolderNotFoundException;
import com.workplace.mail.exception.EmailMessageNotFoundException;
import com.workplace.mail.outbound.MailChangeNotifier;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.mail.repository.EmailFolderRepository;
import com.workplace.mail.repository.EmailFolderRepository.FolderTarget;
import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.mail.repository.MailPeopleRepository;
import com.workplace.mail.service.folder.FolderRole;
import com.workplace.mail.service.folder.ImapFolderClassifier;
import com.workplace.mail.service.invite.MailInviteService;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.core.task.TaskRejectedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/** 받은편지함 조회(목록·검색·상세). 모든 조회는 본인 소유 계정/메시지로 격리한다. 단건 조회(get) 시 DB seen=true 자동 업데이트(읽음 처리). */
@Service
@Slf4j
public class MailMessageService {

  /** 목록 기본/최대 건수. */
  private static final int DEFAULT_LIMIT = 50;

  /**
   * 목록 folder 값 중 계정의 휴지통 행을 가리키는 예약 이름(WP-1681 — 서버 휴지통 이름과 무관하게 웹·MCP 가 같은 값으로 연다). 값은 휴지통 역할 이름을
   * 그대로 쓰되, MCP list_mail 의 문서화된 계약(folder=TRASH)이라 역할 enum 이 바뀌어도 이 이름은 고정이다.
   */
  public static final String FOLDER_TRASH = FolderRole.TRASH.name();

  private static final int MAX_LIMIT = 200;

  private final EmailAccountRepository accountRepo;
  private final EmailMessageRepository messageRepo;

  /** WP-960: folderId 보기의 폴더 확인·서버 폴더 안 읽은 수 증감. */
  private final EmailFolderRepository folderRepo;

  private final MailBodyFetcher bodyFetcher;
  private final MailSyncProgress progress;
  private final ApplicationEventPublisher eventPublisher;
  private final MailChangeNotifier notifier;
  private final AssistantResolver assistantResolver;
  private final DSLContext dsl;

  /** WP-986: 일정 초대 카드. */
  private final MailInviteService inviteService;

  /** WP-68: 첨부 행이 없는 인라인 전용 Graph 메일의 첨부 목록 즉시 적재. */
  private final MailInlineContentIdBackfiller inlineBackfiller;

  /** WP-1325: 목록 보낸 사람이 구성원인지(내부/외부 메일) 일괄 판정. */
  private final MailPeopleRepository peopleRepo;

  /**
   * 짧은-트랜잭션용 TransactionTemplate — @Primary {@code TenantAwareTransactionManager} 로 구성해 트랜잭션 진입 시
   * RLS GUC(app.tenant_id) 가 주입된다.
   */
  private final TransactionTemplate txTemplate;

  public MailMessageService(
      EmailAccountRepository accountRepo,
      EmailMessageRepository messageRepo,
      EmailFolderRepository folderRepo,
      MailBodyFetcher bodyFetcher,
      MailSyncProgress progress,
      ApplicationEventPublisher eventPublisher,
      MailInlineContentIdBackfiller inlineBackfiller,
      MailChangeNotifier notifier,
      AssistantResolver assistantResolver,
      DSLContext dsl,
      PlatformTransactionManager txManager,
      MailInviteService inviteService,
      MailPeopleRepository peopleRepo) {
    this.accountRepo = accountRepo;
    this.messageRepo = messageRepo;
    this.folderRepo = folderRepo;
    this.bodyFetcher = bodyFetcher;
    this.progress = progress;
    this.eventPublisher = eventPublisher;
    this.inlineBackfiller = inlineBackfiller;
    this.notifier = notifier;
    this.assistantResolver = assistantResolver;
    this.dsl = dsl;
    this.txTemplate = new TransactionTemplate(txManager);
    this.inviteService = inviteService;
    this.peopleRepo = peopleRepo;
  }

  /** 계정의 메시지 목록(폴더 스코프·최신순·선택 검색어·#466 unread·P2 category/needsReply 필터). 계정이 본인 소유가 아니면 404. */
  @Transactional(readOnly = true)
  public List<EmailMessageSummary> list(
      long userId,
      long accountId,
      String folder,
      String query,
      boolean unread,
      String category,
      boolean needsReply,
      int limit) {
    return list(userId, accountId, folder, null, query, unread, category, needsReply, limit);
  }

  /** WP-960: folderId(서버 메일함)를 받는 목록의 첫 페이지(커서 없음). */
  @Transactional(readOnly = true)
  public List<EmailMessageSummary> list(
      long userId,
      long accountId,
      String folder,
      Long folderId,
      String query,
      boolean unread,
      String category,
      boolean needsReply,
      int limit) {
    return list(
        userId, accountId, folder, folderId, query, unread, category, needsReply, null, limit);
  }

  /**
   * WP-960: folderId(서버 메일함)를 받는 목록. folderId 가 있으면 계정의 메일함인지 확인하고(아니면 404) 그 메일함 이름으로 같은 보기 조건을 쓴다
   * — 분류·회신필요는 받은편지함 전용이라 무시한다. 없으면 folder 이름(기본 INBOX) 그대로, 단 {@link #FOLDER_TRASH} 는 계정의 휴지통
   * 행(없으면 빈 목록, WP-1681). cursor 가 있으면 그 행 다음 페이지(WP-965).
   */
  @Transactional(readOnly = true)
  public List<EmailMessageSummary> list(
      long userId,
      long accountId,
      String folder,
      Long folderId,
      String query,
      boolean unread,
      String category,
      boolean needsReply,
      MailListCursor cursor,
      int limit) {
    return list(
        userId,
        accountId,
        folder,
        folderId,
        query,
        unread,
        category,
        needsReply,
        cursor,
        limit,
        false);
  }

  /**
   * WP-2981: conversation=true 면 대화 묶음 목록 — 같은 대화(thread_id)를 지금 메일함의 최신 한 통으로 묶고 대표 행에 대화 요약을 붙인다.
   * 단 검색어가 있거나 휴지통(folder=TRASH, folderId·folder 이름으로 고른 휴지통 역할 또는 표시 이름이 휴지통·스팸인 메일함)이면 묶지 않고 한
   * 통씩(conversation=null) — 휴지통은 지운 메일을 한 통씩 되살리고, 검색은 맞는 메일 자체를 보여야 해서다. 별표 모아 보기는 컨트롤러가 먼저 가른다.
   */
  @Transactional(readOnly = true)
  public List<EmailMessageSummary> list(
      long userId,
      long accountId,
      String folder,
      Long folderId,
      String query,
      boolean unread,
      String category,
      boolean needsReply,
      MailListCursor cursor,
      int limit,
      boolean conversation) {
    EmailAccountResponse account =
        accountRepo
            .findByIdAndUser(userId, accountId)
            .orElseThrow(() -> new EmailAccountNotFoundException(accountId));
    int effective = limit <= 0 ? DEFAULT_LIMIT : Math.min(limit, MAX_LIMIT);
    boolean grouped = conversation && (query == null || query.isBlank());
    List<EmailMessageSummary> rows;
    if (folderId != null) {
      FolderTarget box = folderTarget(accountId, folderId);
      if (grouped && groupable(box)) {
        rows =
            messageRepo.listConversations(
                accountId,
                account.emailAddress(),
                box.name(),
                unread,
                null,
                false,
                cursor,
                effective);
      } else {
        rows =
            messageRepo.listByAccount(
                accountId, box.name(), query, unread, null, false, cursor, effective);
      }
    } else if (FOLDER_TRASH.equals(folder)) {
      // WP-1681: folder=TRASH 는 계정의 휴지통 행으로 읽는다(서버 이름과 무관). 아직 휴지통 행이 없으면 빈 목록 — 오류가 아니다.
      Optional<FolderTarget> trash = folderRepo.findTrash(accountId);
      if (trash.isEmpty()) {
        return List.of();
      }
      rows =
          messageRepo.listByAccount(
              accountId, trash.get().name(), query, unread, null, false, cursor, effective);
    } else {
      String folderName = (folder == null || folder.isBlank()) ? "INBOX" : folder;
      // 이름으로 고른 메일함도 folderId 경로와 같은 규칙으로 휴지통·스팸이면 묶지 않는다(WP-2981 리뷰 후속). 폴더 행이 아직 없으면 이름만으로 본다.
      boolean groupHere =
          grouped
              && folderRepo
                  .findTargetByName(accountId, folderName)
                  .map(MailMessageService::groupable)
                  .orElseGet(() -> !ImapFolderClassifier.isTrashOrJunkLabel(null, folderName));
      rows =
          groupHere
              ? messageRepo.listConversations(
                  accountId,
                  account.emailAddress(),
                  folderName,
                  unread,
                  category,
                  needsReply,
                  cursor,
                  effective)
              : messageRepo.listByAccount(
                  accountId, folderName, query, unread, category, needsReply, cursor, effective);
    }
    return markExternalSenders(rows);
  }

  /**
   * 대화로 묶어 보여 줄 메일함인지(WP-2981). 휴지통 역할이거나 표시 이름이 휴지통·스팸인 메일함은 묶지 않는다 — 대화 요약이 그런 메일함을 세지 않아
   * messageCount 가 0 이 되기 때문이다.
   */
  private static boolean groupable(FolderTarget box) {
    return !FolderRole.TRASH.matches(box.role())
        && !ImapFolderClassifier.isTrashOrJunkLabel(box.displayName(), box.name());
  }

  /**
   * WP-1742 별표 모아 보기 — 계정의 모든 메일함(받은편지함·보낸편지함·보관·사용자 메일함, 휴지통 제외)에서 별표한 메일을 일반 목록과 같은 정렬·커서·limit
   * 규칙으로 읽는다. 메일마다 원래 메일함 이름(folderName)을 채운다. 검색어·안 읽음은 함께 적용한다. 계정이 본인 소유가 아니면 404.
   */
  @Transactional(readOnly = true)
  public List<EmailMessageSummary> listFlagged(
      long userId, long accountId, String query, boolean unread, MailListCursor cursor, int limit) {
    accountRepo
        .findByIdAndUser(userId, accountId)
        .orElseThrow(() -> new EmailAccountNotFoundException(accountId));
    int effective = limit <= 0 ? DEFAULT_LIMIT : Math.min(limit, MAX_LIMIT);
    return markExternalSenders(
        messageRepo.listFlagged(accountId, query, unread, cursor, effective));
  }

  /**
   * 대화 펼침(WP-2981) — 대화 묶음 행을 펼칠 때 부른다. 기준 메일과 같은 대화의 모든 메일(휴지통·스팸 제외)을 최신순으로, 행마다 원래 메일함을 채워 돌려준다.
   * 기준 메일이 내 메일이 아니거나 없으면 404.
   */
  @Transactional(readOnly = true)
  public List<EmailMessageSummary> listConversation(long userId, long messageId) {
    return markExternalSenders(
        messageRepo
            .listConversationOf(userId, messageId)
            .orElseThrow(() -> new EmailMessageNotFoundException(messageId)));
  }

  /**
   * 목록 행마다 보낸 사람이 외부인지 붙인다(WP-1325). 내부 = 보낸 사람 주소가 이 워크스페이스 구성원(나 포함)의 로그인 이메일이나 메일 계정 주소와 같음 — 메일
   * 도메인으로 추정하지 않는다(기준 A, 이슈 챗 확정). 한 페이지의 주소를 모아 한 번에 판정하고, 보낸 사람 주소가 없으면 판정하지 않는다(null).
   */
  private List<EmailMessageSummary> markExternalSenders(List<EmailMessageSummary> rows) {
    if (rows.isEmpty()) {
      return rows;
    }
    Set<String> members =
        peopleRepo.memberAddressesOf(rows.stream().map(EmailMessageSummary::fromAddress).toList());
    return rows.stream()
        .map(
            r ->
                r.withExternalSender(
                    MailPeopleRepository.senderKey(r.fromAddress()) == null
                        ? null
                        : !MailPeopleRepository.isMember(members, r.fromAddress())))
        .toList();
  }

  /** WP-960: 계정의 메일함 이름(서버 키). 계정에 없는 메일함이면 404. 호출자 트랜잭션 안에서 부른다. */
  private String folderName(long accountId, long folderId) {
    return folderTarget(accountId, folderId).name();
  }

  /** WP-960: 계정의 메일함(서버 키·역할). 계정에 없는 메일함이면 404. 호출자 트랜잭션 안에서 부른다. */
  private FolderTarget folderTarget(long accountId, long folderId) {
    return folderRepo
        .findTarget(accountId, folderId)
        .orElseThrow(EmailFolderNotFoundException::new);
  }

  /** 사이드바용 계정단위 회신필요 건수(단일 술어: AI 판정 true + 안 읽음). 계정이 본인 소유가 아니면 404. */
  @Transactional(readOnly = true)
  public long countNeedsReplyForAccount(long userId, long accountId) {
    accountRepo
        .findByIdAndUser(userId, accountId)
        .orElseThrow(() -> new EmailAccountNotFoundException(accountId));
    return messageRepo.countNeedsReplyForAccount(accountId);
  }

  /** WP-186 AI 분류 활성 여부 — {@link MailClassifierProbe} 규칙. false 면 웹은 분류 보기를 감추고 받은편지함을 전체로 본다. */
  boolean classificationActive(long userId, EmailAccountResponse account) {
    return probe(userId).active(account.aiEnabled());
  }

  private MailClassifierProbe probe(long userId) {
    return new MailClassifierProbe(assistantResolver, userId);
  }

  /**
   * WP-186 사이드바 안 읽은 수(+ WP-1742 별표 메일 수). 계정이 본인 소유가 아니면 404. RLS GUC 주입을 위해 읽기 전용 트랜잭션 안에서
   * 읽는다(#444).
   */
  @Transactional(readOnly = true)
  public MailUnreadCounts unreadCounts(long userId, long accountId) {
    EmailAccountResponse account =
        accountRepo
            .findByIdAndUser(userId, accountId)
            .orElseThrow(() -> new EmailAccountNotFoundException(accountId));
    EmailMessageRepository.UnreadAggregate agg = messageRepo.countUnreadAggregate(accountId);
    return new MailUnreadCounts(
        classificationActive(userId, account),
        agg.inbox(),
        agg.byCategory(),
        agg.needsReply(),
        messageRepo.countFlagged(accountId)); // WP-1742: 별표 모아 보기 메일 수(읽음 무관)
  }

  /** WP-186 탭 배지 합계 — 활성(비활성 제외) 계정마다 업무(분류 꺼지면 받은편지함) 안 읽은 수를 더한다. */
  @Transactional(readOnly = true)
  public MailUnreadCounts.Summary unreadSummary(long userId) {
    MailClassifierProbe probe = probe(userId);
    long total = 0;
    for (EmailAccountResponse account : accountRepo.listByUser(userId)) {
      total +=
          probe.active(account.aiEnabled())
              ? messageRepo.countUnreadWork(account.id())
              : messageRepo.countUnreadInbox(account.id());
    }
    return new MailUnreadCounts.Summary(total);
  }

  /**
   * 홈 위젯용 메일 요약 — 본인 INBOX 안읽음 수 + 회신 필요 수 + 분류 활성 여부 + 최근 안읽은 메일 N건(#474).
   *
   * <p>분류 활성은 메일 화면과 같은 판정({@link MailClassifierProbe})을 활성 계정 중 하나라도 만족하면 true 다(WP-210). 공통 비서가
   * 회신필요를 판정하는데 개인 비서 사용 스위치만 보고 회신필요를 숨기던 불일치를 없앤다.
   *
   * <p>RLS GUC(app.tenant_id)는 트랜잭션-로컬({@code set_config(...,true)})이라 반드시 트랜잭션 경계 안에서 읽어야 한다. 경계가
   * 없으면 GUC 미주입 → RLS fail-closed 로 0행이 되는 버그(#444). 네 읽기 모두 하나의 읽기 전용 트랜잭션으로 묶어 GUC 주입을 보장한다.
   */
  @Transactional(readOnly = true)
  public MailSummaryResponse summary(long userId, int recentLimit) {
    MailClassifierProbe probe = probe(userId);
    return new MailSummaryResponse(
        messageRepo.countUnread(userId),
        messageRepo.countNeedsReply(userId),
        accountRepo.listByUser(userId).stream().anyMatch(a -> probe.active(a.aiEnabled())),
        messageRepo.listRecentUnread(userId, recentLimit));
  }

  /**
   * 메시지 단건 상세. 본인 소유가 아니거나 없으면 404. 본문이 미적재(text/html 모두 null)면 OnDemand 로 IMAP 에서 적재 후 다시 읽어 반환한다.
   *
   * <p>RLS GUC(app.tenant_id)는 트랜잭션-로컬이므로 각 DB 접근을 짧은 트랜잭션({@code txTemplate})으로 감싼다 — 없으면 첫 RLS
   * 스코프 SELECT 가 빈 결과 → 거짓 404. 미적재 본문 적재({@link MailBodyFetcher#fetchBody})는 IMAP 왕복을 포함하므로 메시지 단위
   * 짧은 트랜잭션으로 감싸(backfill 과 동일 패턴) 커넥션 점유를 그 메시지 적재 구간으로 한정한다. 본문 적재가 필요 없는 warm 경로에서는 DB 커넥션을
   * 조회/읽음처리 사이에 즉시 반납한다(#232).
   *
   * @param markSeen false 면 읽음 처리·역동기화 생략(AI 조회, WP-147)
   */
  public EmailMessageDetail get(long userId, long messageId, boolean markSeen) {
    EmailMessageDetail detail = loadDetail(userId, messageId);
    if (detail.bodyText() == null && detail.bodyHtml() == null) {
      // 미적재 대상 조회는 짧은 트랜잭션으로. 로컬 보낸메일(서버 좌표 없음)/이미 적재된 건은 가드로 스킵.
      BodyTarget target =
          txTemplate.execute(
              status ->
                  messageRepo
                      .findBodyTargetForUser(userId, messageId)
                      // WP-130: Graph(provider_message_id)도 온디맨드 적재 — 적재·검증 전엔 공유 본문이 가려진다
                      .filter(
                          t ->
                              t.bodyFetchedAt() == null
                                  && (t.imapUid() != 0 || t.providerMessageId() != null))
                      .orElse(null));
      // 본문 적재(IMAP I/O + 소유 검증·쓰기)는 메시지 단위 짧은 트랜잭션으로 감싼다 — fetchBody 의 RLS write 에 GUC 가 주입되도록.
      if (target != null) {
        txTemplate.executeWithoutResult(status -> bodyFetcher.fetchBody(userId, target));
      }
      detail = loadDetail(userId, messageId);
    }
    // WP-68: 인라인 이미지만 있어 첨부 행이 없는 Graph 레거시 메일 — 본문 온디맨드 적재처럼 즉시 채우고 다시 읽는다
    if (detail.attachments().isEmpty()
        && InlineImageSupport.refsCid(detail.bodyHtml())
        && inlineBackfiller.loadMissingAttachmentsNow(userId, messageId)) {
      detail = loadDetail(userId, messageId);
    }
    requestContentIdBackfillIfNeeded(userId, detail);
    // 읽음 처리 — markSeen(구 클라이언트 기본값)이고 seen=false 일 때만. AI 조회(WP-147)·웹(WP-214)은 markSeen=false 로
    // 건너뛴다.
    // WP-187: 이번 호출이 실제로 읽음으로 바꾼 경우에만 역동기화를 발행한다(동시 열람·이미 읽음이면 0행 → 생략). 계정 id 가 필요해 소유 대상 조회와
    // 갱신을 한 트랜잭션으로 묶는다. 열람 경로는 mailChanged 를 보내지 않는다 — 웹이 자기 열람 이벤트로 상세를 다시 받게 되므로(R4).
    if (markSeen && !detail.seen()) {
      Long accountId =
          txTemplate.execute(
              status -> {
                BodyTarget target =
                    messageRepo.findBodyTargetForUser(userId, messageId).orElse(null);
                if (target == null || messageRepo.markSeen(messageId) <= 0) {
                  return null;
                }
                folderRepo.adjustServerUnread(List.of(messageId), -1); // WP-960 서버 메일함 안 읽은 수
                return target.accountId();
              });
      if (accountId != null) {
        publishSeenChanged(userId, accountId, List.of(messageId));
      }
      detail = detail.withSeen(true); // 분류(WP-1341)·첨부는 그대로
    }
    // WP-986: 일정 초대·취소 카드 — 본문 적재 때 기록한 초대에 내 캘린더 상태를 합친다(초대 메일이 아니면 null)
    return detail.withCalendarInvite(inviteService.view(userId, messageId));
  }

  /**
   * 명시적 읽음 처리(WP-146, MCP mark_mail_read). 본인 메일이 아니면 404. 이미 읽었으면 아무것도 하지 않는다(멱등 — 역동기화·
   * resource.changed 재발행 없음). 읽음으로 바뀌면 열려 있는 웹 탭이 목록·카운트를 갱신하도록 mail updated 를 소유자에게 보낸다.
   */
  public void markRead(long userId, long messageId) {
    changeSeen(userId, messageId, true);
  }

  /**
   * WP-187 안읽음으로 표시 — markRead 와 대칭. 본인 메일이 아니면 404, 이미 안 읽음이면 아무것도 하지 않는다(멱등 — 알림·역동기화 없음). 바뀐
   * 경우에만 열린 웹 탭이 목록·카운트를 갱신하도록 mailChanged 를 같은 트랜잭션에서 보내고, 커밋 후 원본 서버 반영 이벤트를 발행한다.
   */
  public void markUnread(long userId, long messageId) {
    changeSeen(userId, messageId, false);
  }

  /**
   * 한 통 읽음/안읽음 전환 공용부(markRead·markUnread).
   *
   * <p>소유 확인(없으면 404)과 갱신을 한 트랜잭션으로 처리한다. UPDATE 반환 행 수로 "이번에 바뀐 건"만 판별(동시 호출에서도 한 번만 발행).
   * MailChangeNotifier 는 트랜잭션 안에서 호출해야 한다(AFTER_COMMIT 디스패처는 트랜잭션 밖 발행을 유실). 바뀌었으면 계정 id, 아니면 null
   * — 공개 반환형(void)은 MCP 계약 그대로 둔다.
   */
  private void changeSeen(long userId, long messageId, boolean seen) {
    Long changedAccountId =
        txTemplate.execute(
            status -> {
              BodyTarget target =
                  messageRepo
                      .findBodyTargetForUser(userId, messageId)
                      .orElseThrow(() -> new EmailMessageNotFoundException(messageId));
              int updated =
                  seen ? messageRepo.markSeen(messageId) : messageRepo.markUnseen(messageId);
              if (updated <= 0) {
                return null;
              }
              // WP-960: 서버 메일함(보관·사용자) 메일이면 그 메일함 안 읽은 수를 같은 트랜잭션에서 맞춘다
              folderRepo.adjustServerUnread(List.of(messageId), seen ? -1 : 1);
              // 읽음·안읽음 모두 messageId 를 싣는다 — 열린 상세가 새 상태를 다시 받는다.
              // 웹 상세 조회는 읽음 처리하지 않으므로(WP-214) 안읽음 직후 재조회가 다시 읽음 처리하지 않는다.
              notifier.mailChanged(userId, target.accountId(), messageId, userId);
              return target.accountId();
            });
    if (changedAccountId != null) {
      publishSeenChanged(userId, changedAccountId, List.of(messageId));
    }
  }

  /**
   * WP-1741 별표 켜기/끄기 — 로컬 flagged 를 바꾸고 원본 서버(IMAP \Flagged·Graph flag) 반영 대기를 켠다. 읽음 전환({@link
   * #changeSeen})과 같은 흐름이다: 소유 확인(없으면 404)·갱신·변경 알림(mail updated)을 한 트랜잭션에서 하고, 커밋 후 역동기화 이벤트를
   * 발행한다. 이미 같은 값이면 아무것도 하지 않는다(멱등 — 알림·역동기화 없음). 서버 반영이 실패해도 로컬 별표는 남고 재시도 배치가 나중에 보낸다.
   */
  public void setFlagged(long userId, long messageId, boolean flagged) {
    Long changedAccountId =
        txTemplate.execute(
            status -> {
              BodyTarget target =
                  messageRepo
                      .findBodyTargetForUser(userId, messageId)
                      .orElseThrow(() -> new EmailMessageNotFoundException(messageId));
              if (messageRepo.markFlagged(messageId, flagged) <= 0) {
                return null;
              }
              // 열린 웹 탭의 목록·상세가 새 별표를 다시 받도록 messageId 를 싣는다
              notifier.mailChanged(userId, target.accountId(), messageId, userId);
              return target.accountId();
            });
    if (changedAccountId != null) {
      // 읽음과 같은 역동기화 이벤트·디스패처를 쓴다 — 디스패처는 계정의 대기 행(읽음·별표) 전체를 처리 시점 값으로 반영한다
      publishSeenChanged(userId, changedAccountId, List.of(messageId));
    }
  }

  /**
   * WP-187 모두 읽음 확인용 — 지금 보기의 안 읽은 메일 수와 기준 시각 asOf. asOf 는 앱 서버가 아니라 DB 시각(같은 트랜잭션의 now())으로 정한다:
   * 경계 비교 대상인 created_at 이 DB 시각이라 시계 오차가 끼지 않게 하려는 것이며, 클라이언트는 이 값을 실행 요청에 그대로 되돌려 보낸다.
   */
  @Transactional(readOnly = true)
  public UnreadInView unreadCountInView(
      long userId, long accountId, String category, boolean needsReply, String query) {
    return unreadCountInView(userId, accountId, null, category, needsReply, query);
  }

  /** WP-960: folderId(서버 메일함) 보기의 건수. folderId 가 있으면 분류·회신필요는 무시하고, 계정 메일함이 아니면 404. */
  @Transactional(readOnly = true)
  public UnreadInView unreadCountInView(
      long userId,
      long accountId,
      Long folderId,
      String category,
      boolean needsReply,
      String query) {
    accountRepo
        .findByIdAndUser(userId, accountId)
        .orElseThrow(() -> new EmailAccountNotFoundException(accountId));
    OffsetDateTime asOf = dbNow();
    if (folderId != null) {
      return new UnreadInView(
          messageRepo.countUnreadInView(
              accountId, folderName(accountId, folderId), null, false, query, asOf),
          asOf);
    }
    return new UnreadInView(
        messageRepo.countUnreadInView(accountId, category, needsReply, query, asOf), asOf);
  }

  /**
   * WP-187 모두 읽음 — 한 트랜잭션에서 갱신 + 변경이 있을 때만 계정 단위 변경 알림 1회, 커밋 후 일괄 역동기화 이벤트 1건. asOf 가 없으면 현재 DB
   * 시각을 쓴다(그 경우 확인 이후 도착분도 포함될 수 있으나 클라이언트는 항상 asOf 를 보낸다).
   */
  public int markAllRead(long userId, long accountId, MarkAllReadRequest req) {
    return markAllRead(userId, accountId, null, req);
  }

  /**
   * WP-960: folderId(서버 메일함) 보기의 모두 읽음. folderId 가 있으면 분류·회신필요는 무시하고, 계정 메일함이 아니면 404. 바뀐 메일만큼 그
   * 메일함의 서버 안 읽은 수를 같은 트랜잭션에서 줄인다.
   */
  public int markAllRead(long userId, long accountId, Long folderId, MarkAllReadRequest req) {
    List<Long> ids =
        txTemplate.execute(
            status -> {
              accountRepo
                  .findByIdAndUser(userId, accountId)
                  .orElseThrow(() -> new EmailAccountNotFoundException(accountId));
              OffsetDateTime asOf = req.asOf() != null ? req.asOf() : dbNow();
              List<Long> changed =
                  folderId != null
                      ? messageRepo.markAllSeenInView(
                          accountId,
                          folderName(accountId, folderId),
                          null,
                          false,
                          req.query(),
                          asOf)
                      : messageRepo.markAllSeenInView(
                          accountId, req.category(), req.needsReply(), req.query(), asOf);
              folderRepo.adjustServerUnread(changed, -1);
              if (!changed.isEmpty()) {
                // 이동·휴지통 등 다른 계정 단위 변경과 구분되게 종류(read-all)를 싣는다 — 웹이 자기 모두 읽음 반향만 거른다.
                notifier.mailReadAllChanged(userId, accountId, userId);
              }
              return changed;
            });
    publishSeenChanged(userId, accountId, ids);
    return ids.size();
  }

  /** 현재 DB 시각(now()) — 모두 읽음 경계(asOf)는 created_at 과 같은 시계를 써야 시계 오차가 끼지 않는다. */
  private OffsetDateTime dbNow() {
    return dsl.select(DSL.currentOffsetDateTime()).fetchOne(0, OffsetDateTime.class);
  }

  /** WP-187 건수 응답 — 건수와 기준 시각(DB 시각). */
  public record UnreadInView(long count, OffsetDateTime asOf) {}

  /**
   * 역동기화 이벤트 발행 공용부(WP-187) — TenantContext 가 null 이면 내부 경로이므로 생략(방어적). 빈 목록은 발행하지 않는다. 목록은 비동기
   * 리스너로 넘어가므로 불변 복사본으로 보낸다.
   *
   * <p>트랜잭션 밖 발행이라 @Async 리스너 실행기에 바로 제출된다 — 큐가 차서 거절({@link TaskRejectedException})돼도 DB 변경은 이미
   * 커밋됐으므로 요청을 실패시키지 않는다. 행은 반영 대기(seen_push_pending, 다음 시도=지금)로 남아 재시도 배치({@link
   * MailReadSyncRetryScheduler})가 줍는다(WP-188).
   */
  private void publishSeenChanged(long userId, long accountId, List<Long> messageIds) {
    Long tenantId = TenantContext.get();
    if (tenantId != null && !messageIds.isEmpty()) {
      try {
        eventPublisher.publishEvent(
            new MessagesSeenChangedEvent(tenantId, userId, accountId, List.copyOf(messageIds)));
      } catch (TaskRejectedException e) {
        // 로그에는 계정 id 와 건수만 남긴다(메일 식별 정보 제외).
        log.warn(
            "메일 읽음 역동기화 큐가 가득 차 이번 반영을 건너뜀 — 재시도 배치가 처리: accountId={}, count={}",
            accountId,
            messageIds.size());
      }
    }
  }

  /**
   * 본문이 cid: 를 참조하는데 Content-ID 가 비어 있는 이미지 첨부가 있으면 지연 백필을 요청한다(WP-68). 대상 판정(Graph 계정·조회 가능 여부)은
   * 리스너가 다시 하므로 여기선 값싼 사전 필터만 둔다. TenantContext 가 없으면 내부 경로이므로 생략.
   */
  private void requestContentIdBackfillIfNeeded(long userId, EmailMessageDetail detail) {
    // 첨부 검사(대개 false)를 먼저 — 대부분의 열람이 본문 HTML 스캔 없이 끝난다
    boolean missing =
        detail.attachments().stream()
            .anyMatch(a -> a.contentId() == null && InlineImageSupport.isImage(a.contentType()));
    if (!missing || !InlineImageSupport.refsCid(detail.bodyHtml())) {
      return;
    }
    Long tenantId = TenantContext.get();
    if (tenantId != null) {
      eventPublisher.publishEvent(
          new InlineContentIdBackfillRequestedEvent(tenantId, userId, detail.id()));
    }
  }

  /** 상세 단건을 짧은 트랜잭션으로 조회(RLS GUC 주입). 없으면 404. */
  private EmailMessageDetail loadDetail(long userId, long messageId) {
    return txTemplate.execute(
        status ->
            messageRepo
                .findDetailByIdAndUser(userId, messageId)
                .orElseThrow(() -> new EmailMessageNotFoundException(messageId)));
  }

  /**
   * 채팅 앱 링크 카드(WP-1236) — 메일 링크(/mail/{accountId}?messageId={id})를 보는 사람이 그 메일 계정의 주인일 때만 제목·보낸
   * 사람·날짜를 준다. 상세 조회({@link #get})와 같은 소유 판정이고, 타인 메일·없는 메일은 같은 404. 카드는 채팅 화면에 링크마다 불리므로 본문 IMAP
   * 적재·읽음 처리 없이 저장된 머리 행만 읽는다.
   */
  @Transactional(readOnly = true)
  public EmailMessageRepository.MailLinkCard linkCard(long userId, long messageId) {
    return messageRepo
        .findLinkCardByIdAndUser(userId, messageId)
        .orElseThrow(() -> new EmailMessageNotFoundException(messageId));
  }

  /** 계정 동기화 진행 상태(폴링용). 계정이 본인 소유가 아니면 404. */
  @Transactional(readOnly = true)
  public MailSyncStatus syncStatus(long userId, long accountId) {
    accountRepo
        .findByIdAndUser(userId, accountId)
        .orElseThrow(() -> new EmailAccountNotFoundException(accountId));
    return progress.snapshot(accountId);
  }
}
