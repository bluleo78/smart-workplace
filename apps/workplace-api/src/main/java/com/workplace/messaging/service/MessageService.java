package com.workplace.messaging.service;

import com.workplace.drive.api.DriveFileUsage;
import com.workplace.drive.service.DriveLinkService;
import com.workplace.file.service.FileUploadService;
import com.workplace.global.dto.AiProgressStep;
import com.workplace.global.dto.MentionResponse;
import com.workplace.global.outbound.AiAgentProperties;
import com.workplace.global.service.UserMentionHydrator;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.MentionParser;
import com.workplace.global.util.PersonNames;
import com.workplace.messaging.dto.ChannelMemberResponse;
import com.workplace.messaging.dto.ChannelReadStateResponse;
import com.workplace.messaging.dto.CreateMessageRequest;
import com.workplace.messaging.dto.MessageLinkCard;
import com.workplace.messaging.dto.MessagePage;
import com.workplace.messaging.dto.MessageProposalResponse;
import com.workplace.messaging.dto.MessageResponse;
import com.workplace.messaging.dto.ProposalAttendeeDto;
import com.workplace.messaging.dto.ReactionResponse;
import com.workplace.messaging.dto.UpdateMessageRequest;
import com.workplace.messaging.exception.ChannelArchivedException;
import com.workplace.messaging.exception.ChannelNotMemberException;
import com.workplace.messaging.exception.EmptyMessageException;
import com.workplace.messaging.exception.InactiveMemberException;
import com.workplace.messaging.exception.InvalidKeepFileIdsException;
import com.workplace.messaging.exception.InvalidThreadParentException;
import com.workplace.messaging.exception.MessageAuthorMismatchException;
import com.workplace.messaging.exception.MessageNotFoundException;
import com.workplace.messaging.outbound.MessagingDomainEvents.MessageAiTriggerEvent;
import com.workplace.messaging.outbound.MessagingDomainEvents.MessageCreatedEvent;
import com.workplace.messaging.outbound.MessagingDomainEvents.MessageDeletedEvent;
import com.workplace.messaging.outbound.MessagingDomainEvents.MessagePushCandidateEvent;
import com.workplace.messaging.outbound.MessagingDomainEvents.MessageReadEvent;
import com.workplace.messaging.outbound.MessagingDomainEvents.MessageUpdatedEvent;
import com.workplace.messaging.outbound.MessagingDomainEvents.MessagingChannelProgressEvent;
import com.workplace.messaging.outbound.MessagingDomainEvents.ThreadReadEvent;
import com.workplace.messaging.repository.ChannelMemberRepository;
import com.workplace.messaging.repository.ChannelRepository;
import com.workplace.messaging.repository.LinkPreviewRepository;
import com.workplace.messaging.repository.MessageActionProposalRepository;
import com.workplace.messaging.repository.MessageAttachmentRepository;
import com.workplace.messaging.repository.MessageRepository;
import com.workplace.messaging.repository.MessageRepository.MessageRef;
import com.workplace.messaging.repository.ReactionRepository;
import com.workplace.messaging.repository.ThreadReadStateRepository;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.dto.AgentUsernames;
import com.workplace.user.dto.UserKind;
import com.workplace.user.service.ServerAgentResolver;
import java.io.IOException;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 메시지 작성/조회 + MessageCreatedEvent 발행 (AFTER_COMMIT SSE fan-out). */
@Service
@RequiredArgsConstructor
public class MessageService {

  private final MessageRepository messageRepo;
  private final ChannelMemberRepository memberRepo;
  private final ChannelRepository channelRepo;
  private final ChannelPermissions perms;
  private final ApplicationEventPublisher publisher;
  private final UserMentionHydrator mentionHydrator;
  private final ReactionRepository reactionRepo;
  private final MessageAttachmentService attachmentService;
  private final MessageAttachmentRepository attachmentRepo;
  private final AiAgentProperties aiAgentProps;
  private final MembershipRepository membershipRepo;
  // WP-371: 응답자 후보에서 외부(EXTERNAL) 에이전트를 거르는 단일 규칙(이슈·이슈 채팅 dispatcher 와 공유).
  private final ServerAgentResolver agentResolver;
  private final ThreadReadStateRepository threadReadRepo;
  private final DriveLinkService driveLinkService;
  // L3 위임 제안 enrich 용 의존성
  private final MessageActionProposalRepository proposalRepo;
  private final ObjectMapper objectMapper;
  // 링크 미리보기 카드 batch enrich(WP-874)
  private final LinkPreviewRepository linkPreviewRepo;
  // 수정에서 뺀 첨부 중 드라이브(휴지통 포함)가 쓰는 file 은 만료를 걸지 않는다 — 그 수명은 드라이브가 맡는다(WP-1679, WP-722 와 같은 규칙).
  private final DriveFileUsage driveFileUsage;

  /**
   * 수정에서 뺀 첨부에 다시 거는 만료(시, WP-1679). 업로드 임시 파일과 같은 값(기본 24h) — 메시지 첨부엔 「되돌리기」 경로가 없어 노트·이슈 본문 이미지의
   * 강등(168h)처럼 길게 둘 이유가 없다. lombok.config 가 @Value 를 생성자 인자로 옮긴다.
   */
  @Value("${workplace.storage.attachment.temp-expiry-hours:24}")
  private final int tempExpiryHours;

  /** 채널 멤버가 메시지 작성. 본문 @멘션 파싱·검증 후 INSERT, AFTER_COMMIT 이벤트 발행. */
  @Transactional
  public MessageResponse create(long callerId, long channelId, CreateMessageRequest req) {
    ensureMember(channelId, callerId);
    // 아카이브된 채널에는 새 메시지를 작성할 수 없다 (409).
    if (channelRepo.isArchived(channelId)) throw new ChannelArchivedException(channelId);
    requireActiveDmRecipient(callerId, channelId);
    // 빈 메시지 거부: 본문도 첨부도 드라이브 링크도 없으면 작성 불가 (400).
    // 제로폭 문자·점자 빈칸 등 보이지 않는 글자만 있는 본문도 비어 있는 것으로 본다(WP-777)
    boolean bodyEmpty = !PersonNames.hasVisibleChar(req.body());
    if (bodyEmpty && req.fileIds().isEmpty() && req.driveFileIds().isEmpty()) {
      throw new EmptyMessageException();
    }
    // 스레드 답글이면 부모 검증: 존재 + 같은 채널 + 최상위(대댓글 금지).
    Long parentId = req.parentMessageId();
    // 자동 팔로우를 위해 parentId != null 일 때 ref 를 블록 밖에서 참조할 수 있도록 미리 선언.
    final MessageRef parentRef;
    if (parentId != null) {
      parentRef = requireThreadParent(channelId, parentId);
    } else {
      parentRef = null;
    }
    // 본문에서 멘션 토큰 추출 → 실제 존재하는 user.id 만 남긴다. body 가 null 일 수 있어 빈 문자열로 방어.
    java.util.List<Long> mentionIds =
        mentionHydrator.filterExistingUserIds(
            MentionParser.parse(req.body() == null ? "" : req.body()));
    // body 는 nullable (첨부만 있는 메시지). jOOQ 가 NULL 로 INSERT.
    long messageId = messageRepo.insert(channelId, callerId, req.body(), mentionIds, parentId);
    // 선업로드된 첨부를 이 메시지에 바인딩 + 영구 승격 (같은 트랜잭션).
    attachmentService.bindToMessage(callerId, messageId, req.fileIds());
    // 드라이브 파일 교차링크 생성 — 발신자 채널 멤버(ensureMember 통과) + 각 파일 ≥VIEWER 권한 검증.
    // 파일 행은 먼저 id 순으로 한꺼번에 잠근다 — 드라이브 일괄 이동과의 교착 방지(WP-3316). 연결 순서는 요청 그대로.
    driveLinkService.lockFilesForLink(req.driveFileIds());
    for (Long driveFileId : req.driveFileIds()) {
      driveLinkService.createLink(callerId, driveFileId, "MESSAGE", messageId);
    }
    // 스레드 답글이면 자동 팔로우: 루트 작성자(읽음 보존)·본인(읽음 처리)·답글 멘션 대상(읽음 보존).
    if (parentId != null && parentRef != null) {
      threadReadRepo.followIfAbsent(parentId, parentRef.authorId());
      threadReadRepo.markRead(parentId, callerId, messageId);
      for (Long mentioned : mentionIds) {
        if (!mentioned.equals(callerId) && !mentioned.equals(parentRef.authorId())) {
          threadReadRepo.followIfAbsent(parentId, mentioned);
        }
      }
    }
    MessageResponse saved = findOne(messageId, callerId);
    // SSE fan-out(기존) + 어텐션 AI 발굴(AFTER_COMMIT 리스너). 커밋 전 직접 호출은 워커 재조회 레이스를 유발하므로
    // 암묵적 관련성 발굴은 MessagingAttentionDispatcher 가 커밋 후에 발사한다(directed 제외 판정 포함).
    publisher.publishEvent(new MessageCreatedEvent(channelId, broadcastView(saved)));
    maybeTriggerAi(callerId, channelId, saved); // AI 응답 트리거 (신규)
    publishPushCandidate(channelId, saved); // DM·멘션 Web Push 후보 (#866)
    return saved;
  }

  /** 방송(SSE)에 실을 메시지 — 드라이브 링크는 받는 사람과 무관한 모양(옮겨진 링크는 잠금)으로 바꾼다(WP-3317). */
  MessageResponse broadcastView(MessageResponse saved) {
    return saved.withDriveLinks(
        driveLinkService.maskForBroadcast("MESSAGE", saved.id(), saved.driveLinks()));
  }

  /**
   * 푸시 후보 이벤트를 발행한다. 메모리에 있는 값(작성자·미리보기·멘션)만 담고 DB 조회는 하지 않는다 — 수신 대상 계산(채널 종류·멤버 조회)은 커밋 후
   * MessagePushDispatcher 가 별도 트랜잭션에서 수행하므로, 그 조회가 실패해도 메시지 작성 트랜잭션에는 영향이 없다(#866).
   *
   * <p>테넌트 미선택(TenantContext.get()==null)이면 발행하지 않는다 — 메시지 작성 자체는 그대로 진행한다.
   *
   * <p>제안 카드 메시지(MessagingProposalService 가 messageRepo.insert 를 직접 호출하는 경로)와 메시지 수정(update())은 이
   * 메서드를 거치지 않으므로 의도적으로 푸시 대상에서 제외된다 — 신규 채팅 메시지만 알림 대상.
   */
  private void publishPushCandidate(long channelId, MessageResponse saved) {
    Long tenantId = TenantContext.get();
    if (tenantId == null) return; // 테넌트 미선택 호출(배치 등) — 메시지 작성 자체는 그대로 진행
    boolean hasAttachments =
        (saved.attachments() != null && !saved.attachments().isEmpty())
            || (saved.driveLinks() != null && !saved.driveLinks().isEmpty());
    // AGENT 멘션은 푸시 대상이 아니다(AI 응답 트리거 경로가 별도로 처리). 종류 정보가 메모리에 있어 여기서 거른다.
    List<Long> mentionedHumans =
        saved.mentions().stream()
            .filter(m -> !"AGENT".equals(m.kind()))
            .map(MentionResponse::id)
            .toList();
    publisher.publishEvent(
        new MessagePushCandidateEvent(
            tenantId,
            channelId,
            saved.id(),
            saved.parentMessageId(),
            saved.authorId(),
            saved.authorName(),
            MessagePushPreview.of(saved.body(), saved.mentions(), hasAttachments),
            mentionedHumans));
  }

  /**
   * AI 응답 트리거 판단. self-loop 차단(작성자 AGENT 면 무발사). 채널이면 멘션된 AGENT 를 add-only 멤버추가 후 첫 AGENT 를 응답자로,
   * 1:1 DM 이면 상대 AGENT 를, 그룹 DM 이면 멤버인 멘션 AGENT 를 응답자로 선정한다. 응답자가 있으면 MessageAiTriggerEvent 발행 →
   * AFTER_COMMIT 디스패처가 ai-agent 로 forward.
   */
  private void maybeTriggerAi(long callerId, long channelId, MessageResponse saved) {
    // AI 비활성 시 트리거뿐 아니라 AGENT 자동 멤버추가도 하지 않는다(비활성 환경에서 응답 없는 유령 멤버 방지).
    if (!aiAgentProps.enabled()) return;
    if ("AGENT".equals(saved.authorKind())) return; // 에이전트가 보낸 메시지의 응답 루프 차단
    // 응답자 선택과 AI 실행을 같은 워크스페이스로 제한한다(WP-417, WP-2006).
    Long tenantId = TenantContext.get();
    if (tenantId == null) return;
    String kind = channelRepo.findKind(channelId);
    Long respondAsAgentId;
    if ("DM".equals(kind)) {
      java.util.List<ChannelMemberResponse> members = memberRepo.listMembers(channelId);
      if (members.size() == 2) {
        // 1:1 DM: caller 제외 상대가 AGENT 면 멘션 없이도 응답.
        // 상대가 외부(EXTERNAL) 에이전트면 서버가 응답하지 않는다(외부 AI 가 API 키로 직접 응답).
        respondAsAgentId =
            agentResolver.pickActingAgentId(
                members.stream()
                    .filter(m -> m.userId() != callerId && UserKind.isAgent(m.kind()))
                    // WP-638: 남의 개인 비서는 주인 전용 — DM 상대여도 주인 키로 응답하지 않는다.
                    .filter(m -> !AgentUsernames.isOthersPersonalAssistant(m.username(), callerId))
                    .map(ChannelMemberResponse::userId)
                    .toList(),
                tenantId);
      } else {
        // 그룹 DM: 멤버가 고정 — 멘션된 AGENT 가 이미 멤버일 때만.
        java.util.Set<Long> memberIds =
            members.stream()
                .map(ChannelMemberResponse::userId)
                .collect(java.util.stream.Collectors.toSet());
        respondAsAgentId =
            agentResolver.pickActingAgentId(
                saved.mentions().stream()
                    .filter(m -> UserKind.isAgent(m.kind()) && memberIds.contains(m.id()))
                    .filter(m -> !AgentUsernames.isOthersPersonalAssistant(m.username(), callerId))
                    .map(MentionResponse::id)
                    .toList(),
                tenantId);
      }
    } else {
      // 채널: 멘션된 AGENT 를 add-only 멤버추가 후 첫 AGENT 를 응답자로.
      java.util.List<Long> agentMentionIds =
          saved.mentions().stream()
              .filter(m -> "AGENT".equals(m.kind()))
              // WP-638: 남의 개인 비서는 채널에 들이지도, 응답자로 고르지도 않는다(메시지 전송·멘션 표시는 그대로).
              .filter(m -> !AgentUsernames.isOthersPersonalAssistant(m.username(), callerId))
              .map(MentionResponse::id)
              .toList();
      // 멘션된 AGENT 중 현재 테넌트의 활성 멤버만 채널에 추가·트리거 — 교차테넌트 에이전트 멘션은 조용히 무시(메시지 전송은 막지 않음).
      java.util.List<Long> eligibleAgentIds =
          agentMentionIds.stream()
              .filter(aid -> membershipRepo.hasActiveMembership(aid, tenantId))
              .toList();
      for (Long agentId : eligibleAgentIds) memberRepo.add(channelId, agentId, "MEMBER");
      // 외부(EXTERNAL) 에이전트도 채널 멤버로는 추가하되(외부 AI 가 API 로 읽고 답하도록), 서버 응답자는 내부(INTERNAL) 에이전트만 고른다.
      respondAsAgentId = agentResolver.pickActingAgentId(eligibleAgentIds, tenantId);
    }
    if (respondAsAgentId == null) return;
    publisher.publishEvent(
        new MessageAiTriggerEvent(
            tenantId,
            channelId,
            kind,
            saved.id(),
            respondAsAgentId,
            saved.authorId(),
            saved.authorName(),
            saved.authorKind(),
            saved.body(),
            saved.mentions(),
            // mirror: AI 답이 트리거와 같은 자리(스레드/인라인)에 떨어지도록 트리거의 parent 운반.
            saved.parentMessageId(),
            saved.createdAt()));
  }

  /**
   * 작성자만 자신의 메시지 수정. 본문 @멘션 재파싱, AFTER_COMMIT SSE 발행. 작성자라도 지금 채널 멤버여야 한다(WP-493 — 내보낸 뒤에도 고치고 응답으로
   * 그 뒤의 답글·리액션을 받았다).
   *
   * <p>{@code keepFileIds} 가 있으면(WP-1679) 목록에 없는 첨부를 뺀다 — 검사 순서는 볼 수 없음 404 → 작성자 아님 403 → 보관 409 →
   * keep 검증 400 이라 앞선 거절에서는 아무것도 지우지 않는다. 수정 이벤트는 늘 수정 뒤 첨부 전체 목록을 싣는다.
   */
  @Transactional
  public MessageResponse update(long callerId, long messageId, UpdateMessageRequest req) {
    // 채널 멤버인지 먼저 본다 — 볼 수 없는 메시지에 「본인 글만」 403 을 주면 메시지 존재가 드러난다(WP-591).
    long channelId = visibleChannelOf(callerId, messageId);
    long authorId =
        messageRepo
            .findAuthorId(messageId)
            .orElseThrow(() -> new MessageNotFoundException(messageId));
    if (authorId != callerId) throw new MessageAuthorMismatchException(messageId, callerId);
    // 보관된 채널은 읽기 전용 — 새 메시지와 같이 수정도 막는다(WP-508).
    if (channelRepo.isArchived(channelId)) throw new ChannelArchivedException(channelId);
    List<Long> keep = req.keepFileIdsDistinct();
    List<Long> removed = List.of();
    String body = req.body();
    if (keep != null) {
      removed = checkKeepFileIds(messageId, keep, body);
      // 보이는 글자가 없는 본문은 NULL 로 둔다 — 첨부만 있는 메시지를 보낼 때와 같은 꼴(응답 본문은 "", WP-717).
      if (!PersonNames.hasVisibleChar(body)) body = null;
    }
    // body 가 null 일 수 있어(첨부만 남긴 수정) 멘션 파싱은 빈 문자열로 방어한다.
    List<Long> mentionIds =
        mentionHydrator.filterExistingUserIds(MentionParser.parse(body == null ? "" : body));
    // 삭제된 메시지는 수정 대상이 아니다 — 없는 메시지와 같게 404(WP-509).
    if (messageRepo.update(messageId, body, mentionIds) == 0) {
      throw new MessageNotFoundException(messageId);
    }
    removeAttachments(messageId, removed);
    MessageResponse saved = findOne(messageId, callerId);
    publisher.publishEvent(
        new MessageUpdatedEvent(
            saved.channelId(),
            messageId,
            saved.body(),
            mentionHydrator.asMentionResponses(mentionIds),
            saved.editedAt(),
            saved.attachments()));
    return saved;
  }

  /**
   * 수정의 keepFileIds 를 검증하고 뺄 첨부 file id 를 돌려준다(WP-1679). 메시지 행을 먼저 잠가 「지금 첨부 읽기 → 비교 → 연결 삭제」를 같은
   * 트랜잭션에서 직렬화한다 — 다른 요청이 먼저 뺀 첨부를 옛 화면 상태로 남기라고 하면 잠금 뒤 다시 읽은 목록에 없어 400 이 난다(조용히 되살리지 않는다).
   *
   * <p>거절: 없거나 삭제된 메시지 404, 지금 붙지 않은 id 400, 본문(보이는 글자)·남길 첨부·드라이브 링크가 모두 비면 400 — 드라이브 링크가 남으면 빈
   * 메시지가 아니다(작성 {@link #create} 의 빈 메시지 판정과 같다).
   */
  private List<Long> checkKeepFileIds(long messageId, List<Long> keep, String body) {
    if (!messageRepo.lockActive(messageId)) throw new MessageNotFoundException(messageId);
    List<Long> current = attachmentRepo.fileIdsOfMessage(messageId);
    if (!new HashSet<>(current).containsAll(keep)) throw new InvalidKeepFileIdsException();
    // 드라이브 링크는 있는지만 본다 — 메시지 전체 조회(findOne) 대신 링크 존재 쿼리 하나로.
    if (!PersonNames.hasVisibleChar(body)
        && keep.isEmpty()
        && !driveLinkService.hasLinks("MESSAGE", messageId)) {
      throw new EmptyMessageException();
    }
    var keepSet = new HashSet<>(keep);
    return current.stream().filter(id -> !keepSet.contains(id)).toList();
  }

  /**
   * 뺀 첨부의 연결만 지우고, 드라이브(휴지통 포함)도 다른 「보이는 첨부」 정션도 쓰지 않는 file 에만 만료를 다시 건다(WP-1679 — 정션 판정은 {@link
   * MessageAttachmentRepository#rearmExpiry}). file 행·원본은 지우지 않는다 — 만료 스윕이 회수하고, 그사이 드라이브로 옮겨지는 경합은
   * 스윕 보존 정책(DriveReferencedFileRetentionPolicy)이 받친다.
   */
  private void removeAttachments(long messageId, List<Long> removed) {
    if (removed.isEmpty()) return;
    List<Long> unbound = attachmentRepo.unbind(messageId, removed);
    attachmentRepo.rearmExpiry(
        driveFileUsage.withoutReferenced(unbound), OffsetDateTime.now().plusHours(tempExpiryHours));
  }

  /** 작성자만 자신의 메시지 soft-delete. 작성자라도 지금 채널 멤버여야 한다(WP-493). AFTER_COMMIT SSE 발행. */
  @Transactional
  public void delete(long callerId, long messageId) {
    // 채널 멤버인지 먼저 본다 — 볼 수 없는 메시지에 「본인 글만」 403 을 주면 메시지 존재가 드러난다(WP-591).
    long channelId = visibleChannelOf(callerId, messageId);
    long authorId =
        messageRepo
            .findAuthorId(messageId)
            .orElseThrow(() -> new MessageNotFoundException(messageId));
    if (authorId != callerId) throw new MessageAuthorMismatchException(messageId, callerId);
    // 보관된 채널은 읽기 전용 — 삭제도 막는다(WP-508).
    if (channelRepo.isArchived(channelId)) throw new ChannelArchivedException(channelId);
    // 이미 삭제된 메시지면 아무것도 하지 않는다(멱등 — 삭제 시각·이벤트를 다시 만들지 않음).
    if (messageRepo.softDelete(messageId) == 0) return;
    // 메시지 삭제 시 연결된 드라이브 ref 정리 (source_id 는 비-FK 이므로 명시적 purge 필요)
    driveLinkService.purgeSource("MESSAGE", messageId);
    publisher.publishEvent(new MessageDeletedEvent(channelId, messageId));
  }

  /** 스레드 패널 열기 시 호출 — 해당 스레드를 최신 답글까지 읽음 처리. 비멤버=404(WP-591). */
  @Transactional
  public void markThreadRead(long callerId, long rootId) {
    MessageRef ref =
        messageRepo.findRef(rootId).orElseThrow(() -> new MessageNotFoundException(rootId));
    ensureMessageVisible(ref.channelId(), callerId, rootId);
    long maxReply = messageRepo.maxReplyId(rootId);
    // 지울 미읽음이 있었는지는 watermark 를 올리기 전에 읽는다(WP-3658).
    boolean hadUnread =
        threadReadRepo.countUnreadForRoots(List.of(rootId), callerId).getOrDefault(rootId, 0) > 0;
    // 답글이 0개여도 팔로우 행은 보장(watermark=0). 이후 새 답글이 미읽음으로 잡힌다.
    threadReadRepo.markRead(rootId, callerId, maxReply);
    // 미읽음이 실제로 사라졌을 때만 알린다 — 패널을 다시 열 때마다 신호를 보내지 않는다.
    if (hadUnread) {
      publisher.publishEvent(new ThreadReadEvent(ref.channelId(), rootId, callerId));
    }
  }

  /**
   * 채널 멤버가 uptoMessageId 까지 읽음 표시. watermark 가 앞으로 갔고, 그 구간에 남이 쓴 메시지가 있을 때만 AFTER_COMMIT SSE 발행.
   */
  @Transactional
  public void markRead(long callerId, long channelId, long uptoMessageId) {
    ensureMember(channelId, callerId);
    // 읽음 위치는 이 채널에 있는 최신 메시지까지만 — 범위 밖 큰 id 로 미래를 읽음 처리하면 이후 새 메시지 미읽음이 0 으로
    // 고정됐다(WP-514). 메시지가 없으면 올릴 위치가 없다.
    long upto = Math.min(uptoMessageId, messageRepo.maxIdInChannel(channelId));
    if (upto <= 0) return;
    // 위치가 실제로 앞으로 갔을 때만 알린다 — 같은·앞 위치의 다시 읽음(스크롤·탭 복귀)마다 전 멤버에게 SSE 를 뿌리지 않게(WP-1176).
    // 이전 위치를 미리 읽어, 새로 덮은 구간에 남이 쓴 메시지가 있을 때만 이벤트를 낸다(WP-2796). 본인 메시지만 덮는 읽음(보내기 직후 자동
    // 읽음 포함)은 배지·표시가 바뀌지 않아 반향되면 프론트가 같은 목록을 두 번 다시 받는다. watermark 는 올려야 한다 — 캐치업「안 읽은」은
    // 본인 작성분도 세므로. prev 는 update 전에 읽는다(같은 트랜잭션 안 read-then-update).
    long prev = memberRepo.findLastReadMessageId(channelId, callerId);
    memberRepo
        .markRead(channelId, callerId, upto)
        .ifPresent(
            readAt -> {
              if (messageRepo.countByOthersInRange(channelId, callerId, prev, upto) > 0) {
                publisher.publishEvent(
                    new MessageReadEvent(channelId, callerId, upto, readAt.toInstant()));
              }
            });
  }

  /**
   * DM 읽음 표시(WP-1176) — 이 대화의 다른 사람 멤버가 어디까지·언제 읽었는지. 멤버만 본다(비멤버 403). 채널(kind=CHANNEL)은 읽음 표시를 하지
   * 않아 빈 목록이다 — 인원이 많은 공개 채널에서 누가 읽었는지 드러내지 않는다.
   */
  @Transactional(readOnly = true)
  public List<ChannelReadStateResponse> readStates(long callerId, long channelId) {
    ensureMember(channelId, callerId);
    if (!"DM".equals(channelRepo.findKind(channelId))) return List.of();
    return memberRepo.findReadStates(channelId, callerId);
  }

  /**
   * 읽을 수 있는 사람만 히스토리 조회(멤버, 보관된 공개 채널은 누구나 — WP-621). 리액션 집계 + 제안 batch enrich 포함. RLS GUC 주입
   * 위해 @Transactional 필요(없으면 빈 결과).
   */
  @Transactional(readOnly = true)
  public MessagePage list(long callerId, long channelId, String cursor, int limit) {
    ensureReadable(channelId, callerId);
    MessagePage page =
        enrichReactions(
            messageRepo.findPage(channelId, cursor, limit, mentionHydrator::asMentionResponses),
            callerId);
    // 스레드 미읽음은 멤버만 — 나간 뒤 보관된 공개 채널을 읽는 사람(WP-621)은 읽음 처리를 할 수 없어 예전 구독의 미읽음 표시가 영영 남는다.
    if (memberRepo.isMember(channelId, callerId)) page = enrichThreadUnread(page, callerId);
    return enrichProposals(page);
  }

  /**
   * 스레드 부모 검증 — 존재 + 같은 채널 + 최상위(대댓글 금지) + 삭제되지 않음. 아니면 InvalidThreadParentException(400). 일반 메시지와
   * AI 제안(WP-726)이 같은 규칙을 쓴다 — 제안이 다른 채널 메시지의 답글로 붙으면 그 채널 멤버에게 비공개 채널의 제안 카드가 보였다.
   */
  public MessageRef requireThreadParent(long channelId, long parentId) {
    MessageRef ref =
        messageRepo.findRef(parentId).orElseThrow(() -> new InvalidThreadParentException(parentId));
    if (ref.channelId() != channelId || ref.parentMessageId() != null)
      throw new InvalidThreadParentException(parentId);
    // 삭제된 메시지에는 새 답글을 달 수 없다(WP-792) — 수정(404)·리액션(400)처럼 막는다. 삭제 전에 달린 답글은 스레드에서 그대로 읽힌다.
    if (messageRepo.isDeleted(parentId)) throw new InvalidThreadParentException(parentId);
    return ref;
  }

  /**
   * 읽을 수 있는 사람만 특정 부모 메시지의 답글 조회(그 밖의 비멤버=404, WP-591·621). RLS GUC 주입 위해 @Transactional 필요(없으면 빈
   * 결과).
   */
  @Transactional(readOnly = true)
  public MessagePage listThread(long callerId, long parentMessageId, String cursor, int limit) {
    MessageRef ref =
        messageRepo
            .findRef(parentMessageId)
            .orElseThrow(() -> new MessageNotFoundException(parentMessageId));
    if (!perms.canRead(ref.channelId(), callerId))
      throw new MessageNotFoundException(parentMessageId);
    // 부모와 같은 채널의 답글만 — 예전 결함으로 다른 채널 메시지가 답글로 붙어 있어도 내보내지 않는다(WP-726).
    MessagePage page =
        messageRepo.findThreadPage(
            parentMessageId, ref.channelId(), cursor, limit, mentionHydrator::asMentionResponses);
    return enrichProposals(enrichReactions(page, callerId));
  }

  /**
   * 채팅 앱 링크 카드(WP-1236) — 메시지 링크(/chat/channels|dms/{c}?message={id})를 보는 사람이 그 메시지를 읽을 수 있을 때만
   * 미리보기·대화 이름·보낸 사람·보낸 시각을 준다. 없는 메시지·읽을 수 없는 채널(비멤버)·삭제된 메시지는 모두 같은 404 — 카드 요청으로 메시지 id 가 있는지,
   * 비공개 채널·DM 에 글이 있는지 알 수 없게 한다(WP-591 과 같은 규칙). 읽기 판정은 스레드 조회(listThread)와 같은 canRead.
   */
  @Transactional(readOnly = true)
  public MessageLinkCard linkCard(long callerId, long messageId) {
    MessageRef ref =
        messageRepo.findRef(messageId).orElseThrow(() -> new MessageNotFoundException(messageId));
    if (!perms.canRead(ref.channelId(), callerId)) throw new MessageNotFoundException(messageId);
    MessageResponse m =
        messageRepo
            .findById(messageId, mentionHydrator::asMentionResponses)
            .orElseThrow(() -> new MessageNotFoundException(messageId));
    // 삭제된 메시지는 목록에서 「(삭제됨)」으로 남지만 카드로는 내보내지 않는다 — 지운 글이 링크로 다시 퍼지지 않게.
    if (m.deleted()) throw new MessageNotFoundException(messageId);
    // 첨부 유무는 푸시 미리보기(publishPushCandidate)와 같이 업로드 첨부 또는 드라이브 링크로 본다 — 본문 없는 첨부 메시지의 문구가 같아진다.
    List<Long> ids = List.of(messageId);
    boolean hasAttachments =
        !attachmentRepo.findByMessageIds(ids).getOrDefault(messageId, List.of()).isEmpty()
            // 잠긴 링크도 첨부로 센다 — 카드에는 있고 없음만 쓴다.
            || driveLinkService.hasLinks("MESSAGE", messageId);
    String preview = MessagePushPreview.of(m.body(), m.mentions(), hasAttachments);
    // 본문도 첨부도 없는 경우(예: 제안 카드만 남은 메시지)는 빈 제목 대신 종류만 알린다.
    if (preview.isEmpty()) preview = "메시지";
    boolean dm = "DM".equals(channelRepo.findKind(ref.channelId()));
    // DM 은 이름이 없다 — 대화 목록과 같은 규칙으로 보는 사람 기준 상대 이름을 붙인다. DM 을 읽을 수 있음 = 멤버라 상세 조회가 늘 있다.
    String channelName =
        dm
            ? MessagingSummaryService.dmLabel(
                channelRepo
                    .findDmDetail(ref.channelId(), callerId)
                    .map(d -> d.participants())
                    .orElse(List.of()),
                callerId)
            : channelRepo.findName(ref.channelId()).orElse(null);
    return new MessageLinkCard(
        preview, channelName, dm ? "DM" : "CHANNEL", m.authorName(), m.createdAt());
  }

  /** 페이지 내 top-level 메시지에 스레드 미읽음 수/팔로우 여부를 batch hydrate. */
  private MessagePage enrichThreadUnread(MessagePage page, long callerId) {
    java.util.List<Long> rootIds =
        page.items().stream()
            .filter(m -> m.parentMessageId() == null)
            .map(MessageResponse::id)
            .toList();
    if (rootIds.isEmpty()) return page;
    var unread = threadReadRepo.countUnreadForRoots(rootIds, callerId);
    var followed = threadReadRepo.followedRoots(rootIds, callerId);
    java.util.List<MessageResponse> items =
        page.items().stream()
            .map(
                m ->
                    m.parentMessageId() == null
                        ? m.withThreadUnread(
                            unread.getOrDefault(m.id(), 0), followed.contains(m.id()))
                        : m)
            .toList();
    return new MessagePage(items, page.nextCursor(), page.hasMore());
  }

  /**
   * 페이지 내 모든 메시지의 리액션 집계 + 첨부 목록 + 드라이브 링크 + 링크 미리보기를 batch 로 채운다(N+1 회피).
   *
   * <p>삭제된 메시지는 첨부·드라이브 링크·링크 미리보기를 채우지 않는다(소프트 삭제 후에도 첨부 행이 남음, WP-366).
   */
  private MessagePage enrichReactions(MessagePage page, long callerId) {
    java.util.List<Long> ids = page.items().stream().map(MessageResponse::id).toList();
    java.util.List<Long> liveIds =
        page.items().stream().filter(m -> !m.deleted()).map(MessageResponse::id).toList();
    Map<Long, java.util.List<ReactionResponse>> rmap = reactionRepo.summariesFor(ids, callerId);
    var amap = attachmentRepo.findByMessageIds(liveIds);
    var dmap = driveLinkService.listLinksBatch(callerId, "MESSAGE", liveIds);
    var lmap = linkPreviewRepo.findByMessageIds(liveIds);
    java.util.List<MessageResponse> enriched =
        page.items().stream()
            .map(
                m ->
                    m.withReactions(rmap.getOrDefault(m.id(), java.util.List.of()))
                        .withAttachments(amap.getOrDefault(m.id(), java.util.List.of()))
                        .withDriveLinks(dmap.getOrDefault(m.id(), java.util.List.of()))
                        .withLinkPreviews(lmap.getOrDefault(m.id(), java.util.List.of())))
            .toList();
    return new MessagePage(enriched, page.nextCursor(), page.hasMore());
  }

  /** 제안(L3 위임) batch enrich — 메시지 id 들로 proposal 을 한 번에 조회해 매핑(N+1 회피). 제안이 없는 메시지는 그대로 반환. */
  private MessagePage enrichProposals(MessagePage page) {
    if (page.items().isEmpty()) return page;
    java.util.List<Long> ids = page.items().stream().map(MessageResponse::id).toList();
    var byMessageId =
        proposalRepo.findByMessageIds(ids).stream()
            .collect(
                java.util.stream.Collectors.toMap(
                    MessageActionProposalRepository.ProposalRow::messageId,
                    this::toProposalResponse));
    java.util.List<MessageResponse> enriched =
        page.items().stream()
            .map(m -> byMessageId.containsKey(m.id()) ? m.withProposal(byMessageId.get(m.id())) : m)
            .toList();
    return new MessagePage(enriched, page.nextCursor(), page.hasMore());
  }

  /**
   * payload(JSON)에서 title/priority/projectName/projectKey/candidates 추출해 MessageProposalResponse 로
   * 변환. 누락 필드는 null.
   */
  private MessageProposalResponse toProposalResponse(
      MessageActionProposalRepository.ProposalRow r) {
    JsonNode p;
    try {
      p = objectMapper.readTree(r.payloadJson());
    } catch (Exception e) {
      p = objectMapper.createObjectNode();
    }
    // L3 후보 라우팅: payload 에 저장된 projectKey + candidates 배열 복원.
    String projectKey = p.path("projectKey").asString(null);
    java.util.List<com.workplace.messaging.dto.ProjectCandidateDto> cands =
        new java.util.ArrayList<>();
    if (p.has("candidates") && p.get("candidates").isArray()) {
      for (JsonNode c : p.get("candidates")) {
        cands.add(
            new com.workplace.messaging.dto.ProjectCandidateDto(
                c.path("key").asString(null), c.path("name").asString(null)));
      }
    }
    // 일정(calendar.create_event) 전용 필드 — payload 에서 추출(없으면 null).
    java.util.List<com.workplace.messaging.dto.EventConflictDto> conflicts =
        new java.util.ArrayList<>();
    if (p.has("conflicts") && p.get("conflicts").isArray()) {
      for (JsonNode c : p.get("conflicts")) {
        conflicts.add(
            new com.workplace.messaging.dto.EventConflictDto(
                c.hasNonNull("id") ? c.get("id").asLong() : null,
                c.path("title").asString(null),
                c.path("startsAt").asString(null),
                c.path("endsAt").asString(null)));
      }
    }

    // #852: 제안 시점에 해석해 둔 초대 참석자(이름 포함).
    List<ProposalAttendeeDto> attendees = new ArrayList<>();
    for (JsonNode a : p.path("attendees")) {
      attendees.add(
          new ProposalAttendeeDto(a.path("userId").asLong(0L), a.path("name").asString(null)));
    }

    return new MessageProposalResponse(
        r.id(),
        r.proposedByUserId(),
        r.actionType(),
        r.status(),
        p.path("title").asString(null),
        p.path("priority").asString(null),
        p.path("projectName").asString(null),
        r.resultIssueKey(),
        projectKey,
        cands,
        p.path("startsAt").asString(null),
        p.path("endsAt").asString(null),
        p.path("location").asString(null),
        p.has("allDay") ? p.path("allDay").asBoolean(false) : null,
        conflicts.isEmpty() ? null : conflicts,
        attendees.isEmpty() ? null : attendees,
        // 표시 형식 — 카드가 기본(busy)이 아닐 때 승인 전에 보여 주도록 payload 값을 그대로 싣는다(WP-2928).
        p.path("showAs").asString(null));
  }

  /**
   * L3 위임 제안용 단건 조회 — findOne 에 proposal enrich 를 추가로 통과시켜 반환. MessagingProposalService 에서 INSERT
   * proposal 직후 호출하므로 proposal 이 포함된 응답을 보장. 패키지-가시(package-private): 동일 패키지인
   * MessagingProposalService 에서만 사용.
   */
  MessageResponse findOneForProposal(long messageId, long callerId) {
    MessageResponse m = findOne(messageId, callerId);
    // enrichProposals 는 MessagePage 를 받으므로 단건 래핑 후 첫 번째 아이템 반환.
    return enrichProposals(new MessagePage(java.util.List.of(m), null, false)).items().get(0);
  }

  private MessageResponse findOne(long messageId, long callerId) {
    MessageResponse m =
        messageRepo
            .findById(messageId, mentionHydrator::asMentionResponses)
            .orElseThrow(() -> new IllegalStateException("메시지를 찾을 수 없습니다"));
    // 목록과 같은 enrich 를 재사용한다 — 삭제된 메시지 규칙도 함께 따른다(WP-366).
    return enrichReactions(new MessagePage(java.util.List.of(m), null, false), callerId)
        .items()
        .get(0);
  }

  /**
   * 진행 알림 — DB 저장 없이 transient 이벤트만 발행. ai-agent 가 X-On-Behalf-Of 로 AGENT 자격을 받아 호출한다. readOnly
   * 트랜잭션으로 ensureMember(RLS 보호 테이블 읽기)를 감싼다(GUC 재주입).
   */
  @Transactional(readOnly = true)
  public void notifyProgress(
      long callerId, long channelId, String streamId, String phase, List<AiProgressStep> steps) {
    ensureMember(channelId, callerId);
    String name = mentionHydrator.summaryOf(callerId).name();
    publisher.publishEvent(
        new MessagingChannelProgressEvent(channelId, callerId, name, streamId, phase, steps));
  }

  /**
   * 채널 멤버십 검증 후 메시지에 첨부된 드라이브 파일 콘텐츠 반환. 채널 멤버십이 다운로드 인가 기준이다.
   *
   * <p>보안: messageId 가 channelId 에 속하는지 추가 검증 — 순차 ID 를 이용한 크로스채널 정보 유출 차단.
   */
  @Transactional(readOnly = true)
  public FileUploadService.FileContentResult driveLinkContent(
      long callerId, long channelId, long messageId, long driveFileId) throws IOException {
    ensureReadable(channelId, callerId); // 채널을 읽을 수 있음 = 다운로드 인가(WP-621)
    // 메시지가 해당 채널 소속인지 확인 — 다른 채널의 messageId 를 주입한 크로스채널 접근 차단
    if (!messageRepo.belongsToChannel(messageId, channelId))
      throw new MessageNotFoundException(messageId);
    return driveLinkService.getLinkContent(callerId, "MESSAGE", messageId, driveFileId);
  }

  /** 메시지에 링크된 드라이브 파일의 core file id(WP-1262 보안 점검) — {@link #driveLinkContent} 와 같은 읽기 가드·소속 확인. */
  @Transactional(readOnly = true)
  public long driveLinkFileId(long callerId, long channelId, long messageId, long driveFileId) {
    ensureReadable(channelId, callerId);
    if (!messageRepo.belongsToChannel(messageId, channelId))
      throw new MessageNotFoundException(messageId);
    return driveLinkService.resolveLinkFileId(callerId, "MESSAGE", messageId, driveFileId);
  }

  /**
   * 메시지 id 로 들어온 요청의 채널을 돌려준다. 메시지가 없거나 호출자가 그 채널 멤버가 아니면 똑같이 404(WP-591) — 메시지 id 는 전역 일련번호라
   * 403/404 가 갈리면 비멤버가 비공개 채널·DM 에 글이 쌓이는 것을 알 수 있다.
   */
  private long visibleChannelOf(long callerId, long messageId) {
    long channelId =
        messageRepo
            .findChannelId(messageId)
            .orElseThrow(() -> new MessageNotFoundException(messageId));
    ensureMessageVisible(channelId, callerId, messageId);
    return channelId;
  }

  /** 메시지 id 경로의 멤버 검사 — 비멤버는 없는 메시지와 같은 404(WP-591). 채널 id 경로는 {@link #ensureMember} 의 403 을 쓴다. */
  private void ensureMessageVisible(long channelId, long userId, long messageId) {
    if (!memberRepo.isMember(channelId, userId)) throw new MessageNotFoundException(messageId);
  }

  /**
   * WP-723: DM 에서 나 말고 남은 참여자가 모두 이 워크스페이스에서 비활성(정지)이면 보내지 않는다 — 받는 사람이 로그인할 수 없어 읽히지 않는 메시지를 보낸
   * 사람이 모른 채 쌓던 문제. 그룹 DM 에 활성 참여자가 한 명이라도 남으면 그대로 보낸다. 나만 남은 DM(개인 메모·상대가 나감)은 대상이 아니다.
   */
  private void requireActiveDmRecipient(long callerId, long channelId) {
    if (!"DM".equals(channelRepo.findKind(channelId))) return;
    var others =
        memberRepo.listMembers(channelId).stream().filter(m -> m.userId() != callerId).toList();
    if (!others.isEmpty() && others.stream().noneMatch(ChannelMemberResponse::active)) {
      throw new InactiveMemberException("비활성화된 구성원에게는 메시지를 보낼 수 없습니다");
    }
  }

  private void ensureMember(long channelId, long userId) {
    if (!memberRepo.isMember(channelId, userId))
      throw new ChannelNotMemberException(channelId, userId);
  }

  /** 채널 id 경로의 읽기 검사 — 멤버 또는 보관된 공개 채널(WP-621). 그 밖의 비멤버는 {@link #ensureMember} 와 같은 403. */
  private void ensureReadable(long channelId, long userId) {
    if (!perms.canRead(channelId, userId)) throw new ChannelNotMemberException(channelId, userId);
  }
}
