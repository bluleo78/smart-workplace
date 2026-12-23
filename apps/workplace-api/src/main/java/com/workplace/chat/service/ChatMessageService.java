package com.workplace.chat.service;

import com.workplace.chat.dto.ChatMessagePage;
import com.workplace.chat.dto.ChatMessageResponse;
import com.workplace.chat.dto.CreateChatMessageRequest;
import com.workplace.chat.dto.UpdateChatMessageRequest;
import com.workplace.chat.exception.ChatMessageAuthorMismatchException;
import com.workplace.chat.exception.ChatMessageNotFoundException;
import com.workplace.chat.exception.ChatThreadIssueDeletedException;
import com.workplace.chat.exception.ChatThreadNotMemberException;
import com.workplace.chat.exception.EmptyChatMessageException;
import com.workplace.chat.exception.InvalidChatAttachmentException;
import com.workplace.chat.outbound.ChatAgentWake;
import com.workplace.chat.outbound.ChatDomainEvents.ChatMessageCreatedEvent;
import com.workplace.chat.outbound.ChatDomainEvents.ChatMessageDeletedEvent;
import com.workplace.chat.outbound.ChatDomainEvents.ChatMessageOptionsEvent;
import com.workplace.chat.outbound.ChatDomainEvents.ChatMessageUpdatedEvent;
import com.workplace.chat.outbound.ChatDomainEvents.ChatThreadProgressEvent;
import com.workplace.chat.outbound.ChatDomainEvents.ChatThreadReadEvent;
import com.workplace.chat.outbound.ChatDomainEvents.ChatThreadTypingEvent;
import com.workplace.chat.outbound.ChatMessageOrigin;
import com.workplace.chat.repository.ChatMessageAttachmentRepository;
import com.workplace.chat.repository.ChatMessageRepository;
import com.workplace.chat.repository.ChatThreadMemberRepository;
import com.workplace.chat.repository.IssueStakeholderLookup;
import com.workplace.drive.api.DriveFileUsage;
import com.workplace.drive.service.DriveLinkService;
import com.workplace.global.dto.AiProgressStep;
import com.workplace.global.dto.UserSummary;
import com.workplace.global.service.UserMentionHydrator;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.MentionParser;
import com.workplace.global.util.PersonNames;
import com.workplace.issue.outbound.IssueHumanReplyPosted;
import com.workplace.issue.outbound.IssueRecurrenceSummaries;
import com.workplace.issue.outbound.RecurringQuestionAnswers;
import com.workplace.issue.outbound.WorkflowAnswer;
import com.workplace.issue.outbound.WorkflowQuestionAnswers;
import com.workplace.user.dto.AgentUsernames;
import com.workplace.user.dto.UserKind;
import com.workplace.user.service.ServerAgentResolver;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Set;
import java.util.stream.Stream;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** chat 메시지 CRUD + @mention 파싱 + ChatMessageCreatedEvent 발행. */
@Service
@RequiredArgsConstructor
public class ChatMessageService {

  private final ChatMessageRepository messageRepo;
  private final ChatThreadMemberRepository memberRepo;
  private final ChatUserHydrator hydrator;
  private final UserMentionHydrator userMentionHydrator;
  private final ChatThreadContextResolver contextResolver;
  private final ApplicationEventPublisher publisher;
  // #358: 첨부 바인딩.
  private final ChatMessageAttachmentService attachmentService;
  // 첨부·드라이브 링크 하이드레이션(WP-102 — 스레드 최근 메시지와 공용).
  private final ChatMessageHydrator messageHydrator;
  // #358: 드라이브 교차링크 생성·원본 조회(목록 하이드레이션은 messageHydrator). messaging 과 동일하게 직접 주입.
  private final DriveLinkService driveLinkService;
  // #621: 스레드에 연결된 이슈가 삭제됐는지 확인하는 가드용 조회.
  private final IssueStakeholderLookup issueLookup;
  // WP-213: 이슈 토크 읽기/쓰기 접근 판정 + 보낼 때 자동 참여.
  private final ChatThreadAccess threadAccess;
  // WP-1312: 사람 글이 반복 회차 질문의 답이면 issue 모듈이 같은 AI 의 이어 처리를 보낸다.
  private final RecurringQuestionAnswers recurringAnswers;
  // WP-2093: 사람 글이 워크플로우 질문 대기의 답이면 issue 모듈이 실행을 answered 로 옮겨 질문한 AI 노드로 돌린다.
  private final WorkflowQuestionAnswers workflowAnswers;
  // WP-1377: 실행 일정이 걸린 작업의 담당 AI 가 멘션 없는 글에도 답할지 판정.
  private final ChatImplicitAgentResolver implicitAgentResolver;

  /** WP-1375: 반복 업무 이슈면 챗 이벤트에 반복 요약을 싣는다(issue 모듈 포트). */
  private final IssueRecurrenceSummaries recurrenceSummaries;

  /** WP-1375: 반복 요약을 읽을지 — dispatcher 와 같은 실행 AI(INTERNAL·활성) 선택에 쓴다. */
  private final ServerAgentResolver agentResolver;

  /** WP-1680: 수정에서 첨부를 뺄 때 지금 붙은 첨부 조회·연결 삭제·만료 재설정. */
  private final ChatMessageAttachmentRepository attachmentRepo;

  /** WP-1680: 수정에서 뺀 첨부 중 드라이브(휴지통 포함)가 쓰는 file 은 만료를 걸지 않는다 — 그 수명은 드라이브가 맡는다. */
  private final DriveFileUsage driveFileUsage;

  /**
   * 수정에서 뺀 첨부에 다시 거는 만료(시, WP-1680). 업로드 임시 파일과 같은 값(기본 24h) — 메시지 첨부엔 「되돌리기」 경로가 없어 길게 둘 이유가 없다.
   * lombok.config 가 @Value 를 생성자 인자로 옮긴다.
   */
  @Value("${workplace.storage.attachment.temp-expiry-hours:24}")
  private final int tempExpiryHours;

  /** 메시지 작성(화면·일반 API). 질문 표시는 받지 않는다 — 질문은 report_agent_work 만 만든다(스펙 §3.1). */
  @Transactional
  public ChatMessageResponse create(long callerId, long threadId, CreateChatMessageRequest req) {
    return doCreate(callerId, threadId, req, ChatMessageOrigin.USER, null);
  }

  /**
   * AI 작업 보고(report_agent_work)의 글(WP-373). question 을 생성과 함께 저장하고, 작성자가 사람이어도 "사람의 답"
   * (IssueHumanReplyPosted)으로 치지 않는다 — 사람이 자기 AI 도구로 남긴 진행 보고가 다른 AI 의 답변 필요를 풀면 안 된다(스펙 §3.2).
   * fileIds 는 보고와 함께 붙일 스테이징 파일 — 화면 작성과 같은 바인딩 경로로 클레임한다(WP-515).
   *
   * <p>options 는 질문 글의 답 선택지(WP-1569) — 받은 그대로 저장하고 생성 이벤트·SSE 에 함께 싣는다. 「질문에만」은 호출자(보고 서비스)가 정해
   * 넘긴다. null 이면 선택지 없음 — 질문이면 커밋 뒤 {@link QuestionOptionsService} 가 질문 글에서 뽑아 채운다.
   */
  @Transactional
  public ChatMessageResponse createFromReport(
      long callerId,
      long threadId,
      String body,
      boolean question,
      List<Long> fileIds,
      List<String> options) {
    return doCreate(
        callerId,
        threadId,
        new CreateChatMessageRequest(body, fileIds, List.of()),
        question ? ChatMessageOrigin.REPORT_QUESTION : ChatMessageOrigin.REPORT,
        options);
  }

  /**
   * 메시지 작성 본체. 스레드 멤버가 아니어도 댓글 작성 권한이 있으면 이 시점에 대화에 자동 참여한다(WP-213). 빈 메시지(본문도 첨부도 드라이브링크도 없음) 거부.
   * 첨부/드라이브링크 바인딩 후 하이드레이트된 응답 반환. mention 파싱 후 INSERT, AFTER_COMMIT 이벤트 발행.
   */
  private ChatMessageResponse doCreate(
      long callerId,
      long threadId,
      CreateChatMessageRequest req,
      ChatMessageOrigin origin,
      List<String> options) {
    // 거부될 요청(권한 없음·삭제된 이슈·빈 메시지)으로는 대화에 참여시키지 않도록 쓰기 권한부터 확인하고, 참여는 검증을 모두 통과한 뒤 한다.
    var joinCtx = threadAccess.ensureCanPost(threadId, callerId);
    // 첨부·드라이브 링크가 든 글은 내용 쓰기 권한자만 — 「보기 전용 멤버 댓글」로 열린 보기 전용 멤버는 글만 쓴다(WP-3067).
    if (!req.fileIds().isEmpty() || !req.driveFileIds().isEmpty()) {
      threadAccess.ensureCanWrite(threadId, callerId);
    }
    // WP-3067: 보기 전용 멤버(설정으로 글만 쓰는 사람)면 AI 를 깨우거나 AI 작업을 재개하지 않는다 — 댓글 경로(actorCanWrite)와 같은 보호.
    boolean actorCanWrite = threadAccess.actorCanWriteContent(threadId, callerId);
    // #621: 원본 이슈가 소프트삭제됐으면 스레드가 남아있어도 메시지 전송을 막는다.
    if (issueLookup.isIssueDeletedByThreadId(threadId)) {
      throw new ChatThreadIssueDeletedException(threadId);
    }
    // 빈 메시지 거부: 본문·첨부·드라이브 링크가 모두 없으면 작성 불가 (400).
    // 제로폭 문자·점자 빈칸 등 보이지 않는 글자만 있는 본문도 비어 있는 것으로 본다(WP-777)
    boolean bodyEmpty = !PersonNames.hasVisibleChar(req.body());
    if (bodyEmpty && req.fileIds().isEmpty() && req.driveFileIds().isEmpty()) {
      throw new EmptyChatMessageException();
    }
    // 같은 트랜잭션에서 먼저 참여시켜야 아래 드라이브 링크 생성의 멤버십 검사가 새 멤버를 본다.
    threadAccess.join(joinCtx, threadId, callerId);
    // body 가 null 일 수 있어 빈 문자열로 방어 후 멘션 파싱.
    List<Long> mentionUserIds =
        userMentionHydrator.filterExistingUserIds(
            MentionParser.parse(req.body() == null ? "" : req.body()));

    // 멘션된 AGENT 는 thread 멤버로 add-only 추가 — AI 가 답을 작성하려면 멤버여야 함(6c).
    List<Long> agentMentionIds =
        hydrator.summariesOf(mentionUserIds).stream()
            .filter(u -> "AGENT".equals(u.kind()))
            // WP-638: 남의 개인 비서는 스레드에 들이지 않는다 — 주인 전용(주인 키로 도는 AGENT).
            .filter(u -> !AgentUsernames.isOthersPersonalAssistant(u.username(), callerId))
            .map(UserSummary::id)
            .toList();
    if (!agentMentionIds.isEmpty() && actorCanWrite) {
      memberRepo.insertIgnoreConflict(threadId, agentMentionIds);
    }

    long messageId =
        messageRepo.insert(
            threadId, callerId, req.body(), mentionUserIds, origin.question(), options);
    // 선업로드 첨부 바인딩 + 영구 승격(같은 트랜잭션 — RLS 컨텍스트 공유).
    attachmentService.bindToMessage(callerId, messageId, req.fileIds());
    // 드라이브 파일 교차링크 — 발신자 thread 멤버 + 각 파일 ≥VIEWER 검증은 createLink 내부.
    // 파일 행은 먼저 id 순으로 한꺼번에 잠근다 — 드라이브 일괄 이동과의 교착 방지(WP-3316). 연결 순서는 요청 그대로.
    driveLinkService.lockFilesForLink(req.driveFileIds());
    for (Long driveFileId : req.driveFileIds()) {
      driveLinkService.createLink(
          callerId, driveFileId, ChatMessageHydrator.SOURCE_TYPE, messageId);
    }

    // 첨부·드라이브 링크 하이드레이트 포함 응답 생성(같은 트랜잭션 내 — RLS 안전).
    ChatMessageResponse saved = findOne(messageId, callerId);
    var context = contextResolver.resolve(threadId);
    UserSummary actor = hydrator.summaryOf(callerId);
    boolean humanReply = !origin.fromReport() && UserKind.HUMAN.equals(actor.kind());
    // WP-1312: 사람이 화면에서 쓴 글이 반복 회차가 남긴 질문의 답이면(멘션 없어도) issue 모듈이 같은 AI 의 이어 처리를 보낸다. 깨운 AI 를
    // 챗 이벤트에 실어 같은 글의 @멘션 챗 응답이 그 AI 를 또 깨우지 않게 한다. 이벤트를 만들기 전에 불러야 실을 수 있다.
    // WP-2093: 워크플로우 질문 대기의 답을 먼저 본다 — 답으로 소비했으면(깨운 AI 가 없어도) 반복 질문 답·암묵 응답은 보지 않는다(같은 글로
    // 실행 이동과 또 다른 AI 실행을 함께 일으키지 않게). 이동이 깨운 AI 중 첫째를 같은 자리(followUpAgentId)에 싣고, AI 담당이 여럿인 노드면
    // 둘째부터도 같은 글의 멘션 응답으로 또 깨우지 않게 깨운 AI 전부를 이벤트(workflowWokenAgentIds)에 함께 싣는다.
    Long followUpAgentId = null;
    WorkflowAnswer workflowAnswer = WorkflowAnswer.NOT_ANSWER;
    if (humanReply && actorCanWrite) {
      workflowAnswer = workflowAnswers.answer(context.issueId(), messageId, callerId, req.body());
      if (!workflowAnswer.consumed()) {
        var woken = recurringAnswers.answer(context.issueId(), messageId, callerId, req.body());
        if (woken.isPresent()) followUpAgentId = woken.getAsLong();
      } else if (!workflowAnswer.wokenAgentIds().isEmpty()) {
        followUpAgentId = workflowAnswer.wokenAgentIds().getFirst();
      }
    }
    // WP-1377: 멘션이 하나도 없는 사람 글이고 이어 처리로 깨운 AI 가 없으면, 실행 일정의 담당 AI 가 멘션 없이도 답할지 본다. 멘션이 있으면 지금 멘션
    // 규칙만 쓴다(사람끼리 멘션 대화에 AI 가 끼지 않게). 이어 처리가 있으면 그 처리로만 답한다(같은 글에 이중 실행 금지).
    Long implicitAgentId = null;
    if (humanReply
        && actorCanWrite
        && !workflowAnswer.consumed()
        && mentionUserIds.isEmpty()
        && followUpAgentId == null) {
      // 판정이 실패해도 글은 저장한다 — 세이브포인트로 감싸 실패는 「답할 AI 없음」으로 본다(이어 처리 답 판정과 같은 격리).
      implicitAgentId =
          implicitAgentResolver.isolated(
              context.issueId(),
              () -> {
                Long agentId =
                    implicitAgentResolver.resolveForPost(
                        context.issueId(), threadId, messageId, callerId);
                // 답할 AI 는 스레드 멤버로 넣는다(add-only) — 멘션된 AI 처럼 답을 쓰려면 멤버여야 한다. 이미 멤버면(대개 AI 가 이미 답한
                // 스레드) 쓰기를 건너뛴다.
                if (agentId != null && !memberRepo.isMember(threadId, agentId)) {
                  memberRepo.insertIgnoreConflict(threadId, List.of(agentId));
                }
                return agentId;
              });
    }
    publisher.publishEvent(
        buildEvent(
            context,
            threadId,
            messageId,
            actor,
            req.body(),
            mentionUserIds,
            saved,
            origin,
            followUpAgentId,
            workflowAnswer.wokenAgentIds(),
            implicitAgentId,
            actorCanWrite));
    // WP-377: 사람이 올린 글이면 답변 필요로 멈춘 AI 구성원 작업을 작업 중으로 되돌리도록 알린다. 보고 경로의 글은 제외(WP-373).
    // WP-1377: 멘션 없이 답할 담당 AI 도 멘션된 AI 처럼 뺀다 — 이 글로 이미 chat.message.posted 로 깨우므로, 답변 필요로 멈춰 있던 그
    // AI 를
    // 재개 알림(AgentsResumedByChatReply)으로 또 깨우지 않게. implicitAgentId 는 멘션이 없을 때만 실리므로 둘 중 하나만 있다.
    // WP-2093: 워크플로우 답 이동이 깨운 AI 도 모두 뺀다 — 노드 진입이 이미 깨웠다.
    if (humanReply && actorCanWrite) {
      List<Long> alreadyWoken =
          Stream.concat(
                  (implicitAgentId == null ? mentionUserIds : List.of(implicitAgentId)).stream(),
                  workflowAnswer.wokenAgentIds().stream())
              .distinct()
              .toList();
      publisher.publishEvent(IssueHumanReplyPosted.chat(context.issueId(), callerId, alreadyWoken));
    }
    return saved;
  }

  /**
   * 본인만 수정. mention 재파싱. edited_at 갱신. 삭제된 메시지는 404.
   *
   * <p>{@code keepFileIds} 가 있으면(WP-1680) 목록에 없는 첨부를 뺀다 — 검사 순서는 볼 수 없음 404 → 작성자 아님 403 → 쓰기 권한
   * 403 → 메시지 행 잠금(없거나 삭제됨 404) → keep 검증 400 → 빈 결과 400 이라 앞선 거절에서는 아무것도 지우지 않는다. 수정 이벤트는 늘 수정 뒤
   * 첨부 전체 목록을 싣는다.
   */
  @Transactional
  public ChatMessageResponse update(long callerId, long messageId, UpdateChatMessageRequest req) {
    long threadId = visibleThreadOf(callerId, messageId);
    long authorId =
        messageRepo
            .findAuthorId(messageId)
            .orElseThrow(() -> new ChatMessageNotFoundException(messageId));
    if (authorId != callerId) throw new ChatMessageAuthorMismatchException(messageId, callerId);
    // 작성자여도 지금 쓰기 권한이 있어야 한다 — 프로젝트에서 빠진 뒤 옛 글을 고치지 못하게(WP-475).
    threadAccess.ensureCanPost(threadId, callerId);
    List<Long> keep = req.keepFileIdsDistinct();
    List<Long> removed = List.of();
    String body = req.body();
    if (keep != null) {
      // 첨부 빼기는 연결을 지우고 만료를 거는 파괴적 쓰기 — 작성처럼 삭제된 이슈의 스레드에서는 막는다(#621, WP-1680).
      // 본문만 고치는 수정은 예전 그대로 둔다(동작 바꾸지 않음).
      if (issueLookup.isIssueDeletedByThreadId(threadId)) {
        throw new ChatThreadIssueDeletedException(threadId);
      }
      removed = checkKeepFileIds(messageId, keep, body);
      // 보이는 글자가 없는 본문은 NULL 로 둔다 — 첨부만 있는 메시지를 보낼 때와 같은 꼴(응답 본문은 "", WP-717).
      if (!PersonNames.hasVisibleChar(body)) body = null;
    }
    // body 가 null 일 수 있어(첨부만 남긴 수정) 멘션 파싱은 빈 문자열로 방어한다(WP-1680).
    List<Long> mentionUserIds =
        userMentionHydrator.filterExistingUserIds(MentionParser.parse(body == null ? "" : body));
    // 삭제된 메시지는 수정 대상이 아니다 — 없는 메시지와 같게 404(WP-680, 팀 채팅 WP-509 와 같은 규칙).
    if (messageRepo.update(messageId, body, mentionUserIds) == 0) {
      throw new ChatMessageNotFoundException(messageId);
    }
    removeAttachments(messageId, removed);
    // WP-1569: 고친 질문 글의 답 선택지는 지운다(다시 뽑지 않음) — 옛 본문에서 나온 칩이 남지 않게.
    boolean optionsCleared = messageRepo.clearOptions(messageId) == 1;
    ChatMessageResponse saved = findOne(messageId, callerId);
    // SSE fan-out 용 수정 이벤트 발행 (mention 은 hydrate 후 전달).
    publisher.publishEvent(
        new ChatMessageUpdatedEvent(
            saved.threadId(),
            messageId,
            saved.body(),
            hydrator.summariesOf(mentionUserIds),
            saved.editedAt(),
            saved.attachments()));
    // WP-1569: chat.message.updated 웹 처리기는 options 를 건드리지 않으므로, 지웠으면 options 만 고치는
    // chat.message.options(null)로
    // 따로 알린다.
    if (optionsCleared) {
      publisher.publishEvent(new ChatMessageOptionsEvent(saved.threadId(), messageId, null));
    }
    return saved;
  }

  /**
   * 수정의 keepFileIds 를 검증하고 뺄 첨부 file id 를 돌려준다(WP-1680). 메시지 행을 먼저 잠가 「지금 첨부 읽기 → 비교 → 연결 삭제」를 같은
   * 트랜잭션에서 직렬화한다 — 다른 요청이 먼저 뺀 첨부를 옛 화면 상태로 남기라고 하면 잠금 뒤 다시 읽은 목록에 없어 400 이 난다(조용히 되살리지 않는다).
   *
   * <p>거절: 없거나 삭제된 메시지 404, 지금 붙지 않은 id 400, 본문(보이는 글자)·남길 첨부·드라이브 링크가 모두 비면 400 — 드라이브 링크가 남으면 빈
   * 메시지가 아니다(작성의 빈 메시지 판정과 같다).
   */
  private List<Long> checkKeepFileIds(long messageId, List<Long> keep, String body) {
    if (!messageRepo.lockActive(messageId)) throw new ChatMessageNotFoundException(messageId);
    List<Long> current = attachmentRepo.fileIdsOfMessage(messageId);
    if (!current.containsAll(keep)) throw InvalidChatAttachmentException.notOnMessage();
    // 드라이브 링크는 있는지만 본다 — 메시지 전체 조회 대신 링크 존재 쿼리 하나로.
    if (!PersonNames.hasVisibleChar(body)
        && keep.isEmpty()
        && !driveLinkService.hasLinks(ChatMessageHydrator.SOURCE_TYPE, messageId)) {
      throw new EmptyChatMessageException();
    }
    return current.stream().filter(id -> !keep.contains(id)).toList();
  }

  /**
   * 뺀 첨부의 연결만 지우고, 드라이브(휴지통 포함)도 다른 「보이는 첨부」 정션도 쓰지 않는 file 에만 만료를 다시 건다(WP-1680 — 정션 판정은 {@link
   * ChatMessageAttachmentRepository#rearmExpiry}). file 행·원본은 지우지 않는다 — 만료 스윕이 회수하고, 그사이 드라이브로 옮겨지는
   * 경합은 스윕 보존 정책(DriveReferencedFileRetentionPolicy)이 받친다.
   */
  private void removeAttachments(long messageId, List<Long> removed) {
    if (removed.isEmpty()) return;
    List<Long> unbound = attachmentRepo.unbind(messageId, removed);
    attachmentRepo.rearmExpiry(
        driveFileUsage.withoutReferenced(unbound), OffsetDateTime.now().plusHours(tempExpiryHours));
  }

  /** 본인만 soft-delete. */
  @Transactional
  public void delete(long callerId, long messageId) {
    // soft-delete 전 threadId 를 조회해 둔다 (이벤트 fan-out 에 필요).
    long threadId = visibleThreadOf(callerId, messageId);
    long authorId =
        messageRepo
            .findAuthorId(messageId)
            .orElseThrow(() -> new ChatMessageNotFoundException(messageId));
    if (authorId != callerId) throw new ChatMessageAuthorMismatchException(messageId, callerId);
    // 작성자여도 지금 쓰기 권한이 있어야 한다(WP-475).
    threadAccess.ensureCanPost(threadId, callerId);
    // 이미 삭제된 메시지면 아무것도 하지 않는다(멱등 — 삭제 시각·이벤트를 다시 만들지 않음).
    if (messageRepo.softDelete(messageId) == 0) return;
    publisher.publishEvent(new ChatMessageDeletedEvent(threadId, messageId));
  }

  /** cursor 모드(최신순 위로 스크롤) 기본 크기 — 화면이 쓰는 현행 값. */
  private static final int DEFAULT_PAGE = 50;

  /** after·afterMine 모드 기본 크기(스펙 §3.3). */
  private static final int DEFAULT_AFTER_PAGE = 30;

  private static final int MAX_PAGE = 100;

  /**
   * 메시지 목록. cursor(최신순 이전 페이지)·after(그 뒤 오름차순)·afterMine(내 마지막 글 직전 5개 + 그 뒤) 셋 중 하나만 쓴다 — 둘 이상이면
   * IllegalArgumentException(400). 읽기는 스레드 조회(getOrCreate)와 같은 권한 — 비멤버도 과거 메시지를 스크롤해 볼 수 있어야
   * 한다(WP-213). readOnly 트랜잭션 — 읽기 권한 확인(chat_thread_member 등)·조회(chat_message)가 모두 RLS 보호 테이블이라,
   * 트랜잭션이 없으면 GUC 미주입 autocommit 연결로 fail-closed(빈 결과/멤버 아님)된다. doBegin 이 readOnly 트랜잭션에도 GUC 를
   * 주입한다.
   */
  @Transactional(readOnly = true)
  public ChatMessagePage list(
      long callerId, long threadId, String cursor, Long after, boolean afterMine, Integer limit) {
    boolean hasCursor = cursor != null && !cursor.isEmpty();
    int modes = (hasCursor ? 1 : 0) + (after != null ? 1 : 0) + (afterMine ? 1 : 0);
    if (modes > 1) {
      throw new IllegalArgumentException("cursor·after·afterMine 은 하나만 줄 수 있습니다");
    }
    threadAccess.ensureCanRead(threadId, callerId);
    boolean ascending = after != null || afterMine;
    int requested = limit == null ? (ascending ? DEFAULT_AFTER_PAGE : DEFAULT_PAGE) : limit;
    int size = Math.max(1, Math.min(requested, MAX_PAGE));
    ChatMessageRepository.MentionResolver resolver = userMentionHydrator::asMentionResponses;
    ChatMessagePage page =
        after != null
            ? messageRepo.findAfter(threadId, after, size, resolver)
            : afterMine
                ? messageRepo.findAroundOwnLast(threadId, callerId, size, resolver)
                : messageRepo.findPage(threadId, cursor, size, resolver);
    return messageHydrator.hydrate(page, callerId);
  }

  @Transactional
  public void markRead(long callerId, long threadId, long uptoMessageId) {
    // 대화에 참여하지 않은 열람자는 읽음 위치를 저장할 멤버 row 가 없다 — 오류 대신 조용히 무시(WP-213).
    if (!memberRepo.isMember(threadId, callerId)) return;
    memberRepo.markRead(threadId, callerId, uptoMessageId);
    publisher.publishEvent(new ChatThreadReadEvent(threadId, callerId, uptoMessageId));
  }

  /**
   * 타이핑 알림 — DB 저장 없이 transient 이벤트만 발행. 단, 이벤트 발행 전 쓰기 권한 확인이 RLS 보호 테이블 chat_thread_member 를 읽으므로
   * readOnly 트랜잭션으로 감싸 GUC(app.tenant_id)를 주입한다. 트랜잭션이 없으면 이 멤버십 조회가 fail-closed 되어 매 호출이 NotMember
   * 로 예외 발생한다. onTyping 은 일반 @EventListener(AFTER_COMMIT 아님)라 트랜잭션화해도 이벤트가 유실되지 않는다(트랜잭션 종료 전 동기
   * 발행).
   */
  @Transactional(readOnly = true)
  public void notifyTyping(long callerId, long threadId) {
    // 쓰기 권한만 확인하고 참여시키지는 않는다 — 입력만 하고 보내지 않을 수 있다(WP-213).
    threadAccess.ensureCanPost(threadId, callerId);
    publisher.publishEvent(new ChatThreadTypingEvent(threadId, hydrator.summaryOf(callerId)));
  }

  /**
   * 진행 알림 — DB 저장 없이 transient 이벤트만 발행. ai-agent 가 X-On-Behalf-Of 로 AGENT 자격을 받아 호출한다. notifyTyping
   * 과 동일하게 readOnly 트랜잭션으로 ensureMember(RLS 보호 테이블 읽기)를 감싼다.
   */
  @Transactional(readOnly = true)
  public void notifyProgress(
      long callerId, long threadId, String streamId, String phase, List<AiProgressStep> steps) {
    ensureMember(threadId, callerId);
    String name = hydrator.summaryOf(callerId).name();
    publisher.publishEvent(
        new ChatThreadProgressEvent(threadId, callerId, name, streamId, phase, steps));
  }

  /** 단일 메시지 조회 + 첨부·드라이브 링크 하이드레이션. RLS 트랜잭션 내에서만 호출해야 첨부가 보인다. */
  private ChatMessageResponse findOne(long messageId, long callerId) {
    ChatMessageResponse base =
        messageRepo
            .findById(messageId, userMentionHydrator::asMentionResponses)
            .orElseThrow(() -> new ChatMessageNotFoundException(messageId));
    return messageHydrator.hydrate(base, callerId);
  }

  /**
   * 대화를 읽을 수 있는 사용자가 메시지에 링크된 드라이브 파일 콘텐츠를 조회한다. 읽기 권한 검증 + 메시지-스레드 정합성 확인 후 DriveLinkService 에 위임.
   * messaging 의 MessageService.driveLinkContent 미러.
   */
  @Transactional(readOnly = true)
  public com.workplace.file.service.FileUploadService.FileContentResult driveLinkContent(
      long callerId, long threadId, long messageId, long driveFileId) throws java.io.IOException {
    // 메시지 첨부 다운로드와 같은 읽기 규칙 — 스레드 멤버십만으로는 통과하지 않는다(WP-475).
    threadAccess.ensureCanRead(threadId, callerId);
    if (!messageRepo.belongsToThread(messageId, threadId)) {
      throw new ChatMessageNotFoundException(messageId);
    }
    return driveLinkService.getLinkContent(
        callerId, ChatMessageHydrator.SOURCE_TYPE, messageId, driveFileId);
  }

  /** 메시지에 링크된 드라이브 파일의 core file id(WP-1262 보안 점검) — {@link #driveLinkContent} 와 같은 읽기 가드·소속 확인. */
  @Transactional(readOnly = true)
  public long driveLinkFileId(long callerId, long threadId, long messageId, long driveFileId) {
    threadAccess.ensureCanRead(threadId, callerId);
    if (!messageRepo.belongsToThread(messageId, threadId)) {
      throw new ChatMessageNotFoundException(messageId);
    }
    return driveLinkService.resolveLinkFileId(
        callerId, ChatMessageHydrator.SOURCE_TYPE, messageId, driveFileId);
  }

  private long threadIdOf(long messageId) {
    return messageRepo
        .findThreadId(messageId)
        .orElseThrow(() -> new ChatMessageNotFoundException(messageId));
  }

  /**
   * 메시지의 스레드 id — 볼 수 없는 스레드면 없는 메시지와 같게 404. 작성자 불일치 403 보다 먼저 봐야 볼 수 없는 프로젝트의 메시지 존재가 드러나지
   * 않는다(WP-682, 팀 채팅 WP-591 의 visibleChannelOf 와 같은 규칙).
   */
  private long visibleThreadOf(long callerId, long messageId) {
    long threadId = threadIdOf(messageId);
    if (!threadAccess.canReadThread(threadId, callerId)) {
      throw new ChatMessageNotFoundException(messageId);
    }
    return threadId;
  }

  private void ensureMember(long threadId, long userId) {
    if (!memberRepo.isMember(threadId, userId))
      throw new ChatThreadNotMemberException(threadId, userId);
  }

  /** 메시지 생성 이벤트 빌드. 하이드레이트된 saved 에서 첨부/드라이브링크를 꺼내 이벤트에 동봉 — SSE 수신자가 추가 조회 없이 렌더 가능. */
  private ChatMessageCreatedEvent buildEvent(
      ChatThreadContextResolver.Context context,
      long threadId,
      long messageId,
      UserSummary actor,
      String body,
      List<Long> mentionUserIds,
      ChatMessageResponse saved,
      ChatMessageOrigin origin,
      Long followUpAgentId,
      List<Long> workflowWokenAgentIds,
      Long implicitAgentId,
      boolean actorCanWrite) {
    List<UserSummary> mentions = hydrator.summariesOf(mentionUserIds);
    // 이 글로 이미 깨운 AI 집합(반복 이어 처리 + 워크플로우 답 이동 — WP-1312·WP-2093). 이벤트를 만들기 전에 판정해야 해서
    // dispatcher 가 쓰는 이벤트의 alreadyWokenAgentIds() 와 같은 한 곳(ChatMessageCreatedEvent.alreadyWoken)으로
    // 만든다.
    Set<Long> alreadyWoken =
        ChatMessageCreatedEvent.alreadyWoken(followUpAgentId, workflowWokenAgentIds);
    // WP-1375: 반복 요약은 ai-agent 로 나갈 글(dispatcher 와 같은 판정)일 때만 읽는다 — 나머지 글은 이 값을 쓰지 않아 매 글마다 읽지
    // 않는다. 쓰기 트랜잭션 안에서 읽어 테넌트(RLS)가 맞다(after-commit 비동기 dispatcher 는 트랜잭션이 없다).
    boolean mayWakeAgent =
        actorCanWrite && mayWakeAgent(actor, mentions, alreadyWoken, implicitAgentId);
    var recurrence = mayWakeAgent ? recurrenceSummaries.find(context.issueId()).orElse(null) : null;
    return new ChatMessageCreatedEvent(
        threadId,
        messageId,
        context.issueId(),
        context.projectKey(),
        context.issueKey(),
        context.issueTitle(),
        context.issueStatus(),
        context.issueStatusName(),
        context.issueBody(),
        actor,
        body,
        mentions,
        saved.attachments(),
        // 방송은 받는 사람이 여럿이라 옮겨진 링크를 잠근 모양으로 싣는다(WP-3317).
        driveLinkService.maskForBroadcast(
            ChatMessageHydrator.SOURCE_TYPE, saved.id(), saved.driveLinks()),
        saved.question(),
        origin,
        Instant.now(),
        followUpAgentId,
        recurrence,
        implicitAgentId,
        saved.options(),
        workflowWokenAgentIds,
        actorCanWrite);
  }

  /**
   * 이 글이 ai-agent 로 나갈지(WP-1375) — {@code ChatEventDispatcher} 와 같은 판정({@link
   * ChatAgentWake#actingAgent})이다: 사람이 썼고, 서버가 실행하는(INTERNAL·활성) AI 를 멘션했고 그 AI 가 이 글로 이미 깨운 AI(반복
   * 이어 처리·워크플로우 답 이동)가 아니거나, 멘션으로 고른 AI 가 없을 때 실행 일정 담당 AI(WP-1377)가 있음. 후보가 없으면 조회 없이 거짓 — 대부분의 글은
   * AI 를 멘션하지 않고 일정 담당 AI 도 없어 실행 방식 조회도 하지 않는다. 전역 on/off(AI 이벤트 끔)는 보지 않는다 — 배포 설정이라 운영에서는 늘 켜져
   * 있고, 꺼진 환경에서 이벤트 모양이 달라지지 않게 한다.
   */
  private boolean mayWakeAgent(
      UserSummary actor, List<UserSummary> mentions, Set<Long> alreadyWoken, Long implicitAgentId) {
    return ChatAgentWake.actingAgent(
            agentResolver, TenantContext.get(), actor, mentions, alreadyWoken, implicitAgentId)
        != null;
  }
}
