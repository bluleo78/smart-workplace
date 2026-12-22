package com.workplace.messaging.service;

import com.workplace.action.ConfirmActionDispatcher;
import com.workplace.calendar.dto.CalendarEventResponse;
import com.workplace.global.util.AppWebLinks;
import com.workplace.global.validation.ShowAs;
import com.workplace.issue.dto.IssuePriorities;
import com.workplace.issue.dto.IssueResponse;
import com.workplace.messaging.dto.ConfirmProposalRequest;
import com.workplace.messaging.dto.CreateProposalRequest;
import com.workplace.messaging.dto.MessageResponse;
import com.workplace.messaging.dto.ProjectCandidateDto;
import com.workplace.messaging.exception.ChannelNotMemberException;
import com.workplace.messaging.exception.InvalidDelegationProjectException;
import com.workplace.messaging.exception.NoDelegationCandidateException;
import com.workplace.messaging.exception.ProposalAgentOnlyException;
import com.workplace.messaging.exception.ProposalNotDelegatorException;
import com.workplace.messaging.outbound.MessagingDomainEvents.MessageCreatedEvent;
import com.workplace.messaging.repository.ChannelMemberRepository;
import com.workplace.messaging.repository.MessageActionProposalRepository;
import com.workplace.messaging.repository.MessageRepository;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.project.service.PersonalAssigneeGuard;
import com.workplace.user.dto.UserKind;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/** 채팅 L3 위임 제안 오케스트레이션 — 제안 메시지(AGENT 작성)+제안 행 생성, 승인 시 이슈 생성, 거부 처리. */
@Service
@RequiredArgsConstructor
public class MessagingProposalService {

  private final MessageRepository messageRepo;
  private final MessageActionProposalRepository proposalRepo;
  private final ProjectRepository projectRepo;
  private final ProjectMemberRepository projectMemberRepo; // Task 1: 프로젝트 멤버십 검증용(후보 계산)
  private final ChannelMemberRepository memberRepo; // Fix 1: 채널 멤버십 검증용
  private final MessageService messageService; // findOneForProposal enrich 재사용
  private final ApplicationEventPublisher publisher;
  private final ObjectMapper objectMapper;
  private final ConfirmActionDispatcher confirmDispatcher; // 공용 액션 디스패처(이슈·일정 생성 위임)
  private final UserRepository userRepo; // #852: 초대 참석자 id → 카드 표시 이름
  // WP-2639: 개인 작업에는 개인 비서·공용 비서만 담당이 되므로 그 밖의 AI 는 개인 프로젝트를 후보로 보지 않는다.
  private final PersonalAssigneeGuard personalAssigneeGuard;

  /**
   * AI 제안 — 채널에 AGENT 작성 카드 메시지 + 제안 행(PENDING) 생성. 프로젝트는 후보(위임자·AI 둘 다 멤버) 중 AI 가 고른 projectKey,
   * 없으면 첫 후보(updated_at 최신순). 후보 0건이면 NoDelegationCandidateException. AI 가 후보 밖 키를 주면
   * InvalidDelegationProjectException(#840) — 조용히 다른 프로젝트로 바꾸지 않는다.
   *
   * <p>제안 행을 메시지 publish 전에 INSERT 해 AFTER_COMMIT SSE 가 proposal 을 enrich 한 응답을 전파하도록 한다.
   */
  @Transactional
  public MessageResponse propose(long agentId, long channelId, CreateProposalRequest req) {
    // WP-589: 제안 카드는 AI 만 만든다 — 사람이 다른 멤버를 위임자로 「AI 제안」을 띄우지 못하게.
    requireAgent(agentId);
    // Fix 1: 채널 멤버십 가드 — AI 에이전트(agentId)와 위임자(proposedByUserId) 모두 채널 멤버여야 한다.
    // 채널 밖 위임자 스푸핑 및 미가입 에이전트 제안을 차단한다(Spec §3.3).
    if (!memberRepo.isMember(channelId, agentId))
      throw new ChannelNotMemberException(channelId, agentId);
    if (!memberRepo.isMember(channelId, req.proposedByUserId()))
      throw new ChannelNotMemberException(channelId, req.proposedByUserId());
    // WP-726: 스레드 부모는 일반 메시지와 같은 규칙(같은 채널·최상위) — 다른 채널 메시지에 붙으면 그 채널 멤버에게 이 채널의 제안이 보였다.
    if (req.parentMessageId() != null)
      messageService.requireThreadParent(channelId, req.parentMessageId());

    // 일정 제안 — 프로젝트 개념이 없으므로 후보 계산을 건너뛰고 일정 payload 로 분기한다.
    if ("calendar.create_event".equals(req.actionType())) {
      return proposeCalendarEvent(agentId, channelId, req);
    }

    // 후보 계산(위임자·AI 둘 다 멤버인 프로젝트 목록).
    var candidates = candidateProjects(req.proposedByUserId(), agentId);
    // 위임자·AI 공유 프로젝트가 없으면 친화적 400 예외 — 사용자에게 "함께하는 프로젝트 없음" 안내.
    if (candidates.isEmpty()) throw new NoDelegationCandidateException();
    // AI 가 키를 고르지 않았으면(null/blank) 첫 후보(updated_at 최신순)로 폴백한다 — "선택 안 함"의 기본값.
    // #840: 키를 골랐는데 후보 밖이면 400. 과거엔 이것도 첫 후보로 폴백해 AI 가 의도한 것과 다른 프로젝트에
    // 제안이 "성공"했다. 오류 메시지에 후보 키를 실어 AI 가 한 번에 재시도하도록 한다.
    String requestedKey = req.projectKey();
    var chosen =
        (requestedKey == null || requestedKey.isBlank())
            ? candidates.get(0)
            : candidates.stream()
                .filter(c -> c.key().equals(requestedKey))
                .findFirst()
                .orElseThrow(
                    () ->
                        new InvalidDelegationProjectException(
                            requestedKey,
                            candidates.stream().map(ProjectCandidateDto::key).toList()));
    var project =
        projectRepo
            .findByKey(chosen.key())
            .orElseThrow(() -> new IllegalStateException("프로젝트 조회 실패: " + chosen.key()));

    // #848: 카드를 만들기 전에 승인 때와 같은 파라미터로 위임자 권한 사전검증 — 승인할 수 없는 카드(권한 없음·잘못된 값)를
    // 만들지 않고, 실패 사유는 예외 그대로 ai-agent 툴 결과로 돌아가 AI 가 고쳐서 다시 제안한다(#842 와 같은 계약).
    String priority = req.priority() != null ? req.priority() : IssuePriorities.DEFAULT;
    confirmDispatcher.validate(
        req.proposedByUserId(),
        "issue.create",
        issueParams(project.key(), req.title(), req.body(), priority, agentId));

    // 카드 fallback 본문 — 마크다운 미지원 클라이언트·접근성용.
    String fallback = "💡 이슈 생성을 제안했어요: **" + req.title() + "** (프로젝트: " + project.name() + ")";
    // AGENT 작성 메시지 INSERT. parentMessageId 는 스레드 미러(인라인이면 null).
    long messageId =
        messageRepo.insert(channelId, agentId, fallback, List.of(), req.parentMessageId());

    // payload JSON 구성 — 승인 시 이슈 생성에 필요한 메타데이터.
    ObjectNode payload = objectMapper.createObjectNode();
    payload.put("title", req.title());
    if (req.body() != null) payload.put("body", req.body());
    payload.put("priority", priority);
    payload.put("projectId", project.id());
    payload.put("projectKey", project.key());
    payload.put("projectName", project.name());
    // 후보 목록 직렬화 — 카드 노출 및 다음 태스크(confirm override) 검증에 사용.
    ArrayNode arr = payload.putArray("candidates");
    for (var c : candidates) {
      var o = arr.addObject();
      o.put("key", c.key());
      o.put("name", c.name());
    }
    // 제안 행 INSERT(PENDING). proposal enrich fetch 전에 삽입해야 findOneForProposal 이 proposal 을 포함.
    proposalRepo.insert(
        messageId, channelId, req.proposedByUserId(), req.actionType(), payload.toString());

    // proposal enrich 된 응답으로 SSE 전파(AFTER_COMMIT 리스너).
    MessageResponse saved = messageService.findOneForProposal(messageId, agentId);
    publisher.publishEvent(new MessageCreatedEvent(channelId, saved));
    return saved;
  }

  /**
   * 위임자 승인(하위호환) — 기존 이슈 확인 호출부(테스트 포함)가 사용하는 시그니처. projectKey 문자열만 전달한다.
   *
   * <p>내부 구현은 {@link #confirmWithBody(long, long, ConfirmProposalRequest)} 에 위임한다.
   *
   * <p>설계 주의: {@code confirmWithBody} 와 이름이 다른 이유 — {@code confirm(String)} 과 {@code
   * confirm(ConfirmProposalRequest)} 가 동명 오버로드로 공존하면 기존 테스트의 null 리터럴 호출이 모호해져 컴파일 에러가 발생한다. 따라서
   * full-body 메서드는 {@code confirmWithBody} 라는 별도 이름으로 선언하고, String 시그니처를 유지해 기존 테스트를 무수정으로 통과시킨다.
   *
   * @param projectKeyOverride 위임자가 카드 드롭다운으로 선택한 override 키. null 이면 제안 저장값 사용.
   */
  // Task 4 주의: 이 @Transactional 은 실효 없음 — 같은 클래스 내 self-invocation 은 Spring 프록시를 우회하므로
  // 실제 트랜잭션 경계는 confirmWithBody 의 @Transactional 이 제공한다. 문서 목적으로만 남겨둔다.
  @Transactional
  public MessageResponse confirm(long callerId, long proposalId, String projectKeyOverride) {
    return confirmWithBody(
        callerId,
        proposalId,
        new ConfirmProposalRequest(projectKeyOverride, null, null, null, null));
  }

  /**
   * 위임자 승인(편집 override 포함) — 컨트롤러가 직접 호출한다. 사람 권한으로 이슈/일정 생성, 제안 CONFIRMED, 결과 메시지(AGENT 작성) 게시.
   *
   * <p>이슈 생성 시 발행되는 IssueCreated/Assigned 이벤트가 기존 이슈-AI 흐름을 자동 발화한다. body 에 편집
   * override(title·startsAt·endsAt·location) 포함 가능 — Task 5 에서 actionType 분기(일정) 추가.
   *
   * <p>Task 5 주의: 일정 분기 구현 시 이 메서드 {@code confirmWithBody} 를 편집한다({@code confirm} 이 아님).
   *
   * @param body 승인 요청(편집 override 포함). null 이면 모든 필드 null 처리.
   */
  @Transactional
  public MessageResponse confirmWithBody(
      long callerId, long proposalId, ConfirmProposalRequest body) {
    // body 에서 이슈용 projectKey override 추출. null body 또는 null projectKey 이면 제안 저장값 사용.
    String projectKeyOverride = body == null ? null : body.projectKey();
    var row =
        proposalRepo
            .findById(proposalId)
            .orElseThrow(() -> new IllegalArgumentException("제안 없음: " + proposalId));
    // 위임자 검증 — 위임자(proposedByUserId)만 승인 가능.
    if (row.proposedByUserId() != callerId) throw new ProposalNotDelegatorException();
    // 멱등 가드 — 이미 처리된 제안은 IllegalStateException.
    if (!"PENDING".equals(row.status()))
      throw new IllegalStateException("이미 처리된 제안: " + row.status());

    // payload 파싱 — 이슈/일정 생성 메타데이터.
    JsonNode p;
    try {
      p = objectMapper.readTree(row.payloadJson());
    } catch (Exception e) {
      throw new IllegalStateException("payload 파싱 실패", e);
    }

    // 일정 제안 — 프로젝트 후보 검증 없이 공용 디스패처로 분기.
    if ("calendar.create_event".equals(row.actionType())) {
      return confirmCalendarEvent(callerId, row, p, body);
    }

    // 담당 AGENT id = 제안 카드 메시지 작성자(AI). override 검증(candidateProjects)에 필요하므로 projectKey 결정 전 회수.
    long agentId =
        messageRepo
            .findRef(row.messageId())
            .map(MessageRepository.MessageRef::authorId)
            .orElseThrow(() -> new IllegalStateException("제안 메시지 없음: " + row.messageId()));

    // 유효 projectKey 결정 — override 있으면 그것, 없으면 payload 저장값.
    // 왜: 두 경로 일관 검증 — override 경로뿐 아니라 저장값도 propose→confirm 사이에 스테일될 수 있으므로
    // 둘 다 후보 재계산으로 검증해 도메인 에러(InvalidDelegationProjectException)를 일관되게 발생시킨다.
    String projectKey =
        (projectKeyOverride != null && !projectKeyOverride.isBlank())
            ? projectKeyOverride
            : p.path("projectKey").asString("");
    if (candidateProjects(row.proposedByUserId(), agentId).stream()
        .noneMatch(c -> c.key().equals(projectKey)))
      throw new InvalidDelegationProjectException(projectKey);

    String title = p.path("title").asString("");
    String priority =
        p.hasNonNull("priority") ? p.get("priority").asString("") : IssuePriorities.DEFAULT;
    // 이슈 본문 — payload 저장값 사용(body 파라미터는 일정 override 용, 이슈 본문은 항상 제안 저장값).
    String issueBody = p.hasNonNull("body") ? p.get("body").asString("") : null;

    // #540: 이슈 생성을 공용 ConfirmActionDispatcher(issue.create)로 통일.
    // candidateProjects 검증(위)은 채팅 위임 고유 가드이므로 유지하고, 실행만 디스패처로 위임한다.
    // confirmWithBody 가 @Transactional 이므로 디스패처는 동일 tx 안에서 실행돼 RLS GUC 주입 보장.
    var issue =
        (IssueResponse)
            confirmDispatcher.confirm(
                callerId,
                "issue.create",
                issueParams(projectKey, title, issueBody, priority, agentId));
    String issueKey = issue.projectKey() + "-" + issue.number();

    // Fix 2: 동시 이중-confirm 방어 — updateStatus 는 WHERE status='PENDING' 조건을 갖는다.
    // false(=0행 갱신) 이면 경쟁자가 먼저 CONFIRM 한 것 → 롤백으로 이미 생성된 이슈까지 되돌린다.
    if (!proposalRepo.updateStatus(proposalId, "CONFIRMED", issueKey, callerId)) {
      throw new IllegalStateException("제안이 이미 처리되었습니다: " + proposalId);
    }

    // 결과 메시지 삽입(AGENT 작성, 같은 스레드에 미러).
    Long parentMessageId =
        messageRepo
            .findRef(row.messageId())
            .map(MessageRepository.MessageRef::parentMessageId)
            .orElse(null);
    String url = AppWebLinks.issuePath(issue.projectKey(), issue.number());
    String resultBody =
        "✅ **" + issueKey + "** 「" + title + "」 만들었어요. 제가 맡았습니다 → [이슈 보기](" + url + ")";
    long resultMsgId =
        messageRepo.insert(row.channelId(), agentId, resultBody, List.of(), parentMessageId);

    // 결과 메시지 SSE 전파(AFTER_COMMIT).
    MessageResponse resultMsg = messageService.findOneForProposal(resultMsgId, agentId);
    publisher.publishEvent(new MessageCreatedEvent(row.channelId(), resultMsg));

    // 갱신된 카드(CONFIRMED proposal 포함)를 HTTP 응답으로 반환 — 웹이 채널 쿼리 invalidate.
    return messageService.findOneForProposal(row.messageId(), agentId);
  }

  /**
   * 일정 제안 승인 — payload + 편집 override 로 params 를 만들어 ConfirmActionDispatcher 에 위임(사람
   * 권한·calendar:write). 생성된 일정 id 로 result_issue_key="event:{id}" 기록 + 결과 메시지(일정 보기 링크) 게시.
   */
  private MessageResponse confirmCalendarEvent(
      long callerId,
      MessageActionProposalRepository.ProposalRow row,
      JsonNode payload,
      ConfirmProposalRequest body) {
    // payload → params(ObjectNode). 편집 override(있으면)로 덮어쓴다.
    ObjectNode params = calendarParams(payload);
    if (body != null) {
      if (body.title() != null && !body.title().isBlank()) params.put("title", body.title());
      if (body.startsAt() != null) params.put("startsAt", body.startsAt().toString());
      if (body.endsAt() != null) params.put("endsAt", body.endsAt().toString());
      if (body.location() != null) params.put("location", body.location());
    }

    // 공용 디스패처 — 권한검사(calendar:write) + 매핑·검증 + CalendarEventService.create.
    Object result = confirmDispatcher.confirm(callerId, "calendar.create_event", params);
    var event = (CalendarEventResponse) result;

    // 동시 이중-confirm 방어 — updateStatus 는 WHERE status='PENDING' 조건을 갖는다.
    // 0행 갱신이면 경쟁자가 먼저 처리 → 롤백으로 이미 생성된 일정까지 되돌린다.
    if (!proposalRepo.updateStatus(row.id(), "CONFIRMED", "event:" + event.id(), callerId)) {
      throw new IllegalStateException("제안이 이미 처리되었습니다: " + row.id());
    }
    // 고쳐 승인했으면 고친 값을 제안에도 되쓴다 — 승인 뒤 카드 요약은 제안 payload 를 읽어, 되쓰지 않으면 처음 제안한 기간·제목·장소가
    // 남아 채널의 다른 사람이 실제 일정과 다른 값을 보았다(WP-1204).
    ObjectNode edited = editedCalendarPayload(payload, body);
    if (edited != null) proposalRepo.updatePayload(row.id(), edited.toString());

    // 결과 메시지(AGENT 작성, 같은 스레드에 미러).
    long agentId =
        messageRepo
            .findRef(row.messageId())
            .map(MessageRepository.MessageRef::authorId)
            .orElseThrow(() -> new IllegalStateException("제안 메시지 없음: " + row.messageId()));
    Long parentMessageId =
        messageRepo
            .findRef(row.messageId())
            .map(MessageRepository.MessageRef::parentMessageId)
            .orElse(null);
    String resultBody =
        "✅ 「"
            + params.path("title").asString("")
            + "」 일정 만들었어요 → [일정 보기](/calendar?event="
            + event.id()
            + ")";
    long resultMsgId =
        messageRepo.insert(row.channelId(), agentId, resultBody, List.of(), parentMessageId);
    MessageResponse resultMsg = messageService.findOneForProposal(resultMsgId, agentId);
    publisher.publishEvent(new MessageCreatedEvent(row.channelId(), resultMsg));

    // 갱신된 카드(CONFIRMED proposal 포함)를 HTTP 응답으로 반환.
    return messageService.findOneForProposal(row.messageId(), agentId);
  }

  /**
   * 승인 때 고친 값(제목·시작·종료·장소)을 반영한 제안 payload — 일정 생성 params 와 같은 규칙으로 덮어쓴다(빈 제목은 무시). 고친 값이 없으면 null.
   * 충돌·참석자 등 나머지 카드 필드는 그대로 둔다.
   */
  private ObjectNode editedCalendarPayload(JsonNode payload, ConfirmProposalRequest body) {
    if (body == null) return null;
    ObjectNode out = (ObjectNode) payload.deepCopy();
    DateTimeFormatter isoFmt = DateTimeFormatter.ISO_OFFSET_DATE_TIME;
    if (body.title() != null && !body.title().isBlank()) out.put("title", body.title());
    if (body.startsAt() != null) out.put("startsAt", isoFmt.format(body.startsAt()));
    if (body.endsAt() != null) out.put("endsAt", isoFmt.format(body.endsAt()));
    if (body.location() != null) out.put("location", body.location());
    return out.equals(payload) ? null : out;
  }

  /**
   * 일정 생성 제안 — 프로젝트 후보 없이 일정 payload(title·시간·장소·conflicts)로 카드 메시지 + 제안 행(PENDING)을 만든다. 충돌 정보는
   * ai-agent 가 listEvents 로 결정적으로 계산해 req.conflicts() 로 전달한다(여기서 재계산하지 않음).
   */
  private MessageResponse proposeCalendarEvent(
      long agentId, long channelId, CreateProposalRequest req) {
    // payload JSON — 승인 시 일정 생성에 필요한 필드. 이슈 전용 필드(projectKey 등)는 넣지 않는다.
    // ISO_OFFSET_DATE_TIME 로 직렬화해 초 단위를 포함한 전체 형식("T10:00:00+09:00")을 보존한다.
    DateTimeFormatter isoFmt = DateTimeFormatter.ISO_OFFSET_DATE_TIME;
    ObjectNode payload = objectMapper.createObjectNode();
    payload.put("title", req.title());
    if (req.startsAt() != null) payload.put("startsAt", isoFmt.format(req.startsAt()));
    if (req.endsAt() != null) payload.put("endsAt", isoFmt.format(req.endsAt()));
    payload.put("allDay", req.allDay() != null && req.allDay());
    if (req.location() != null) payload.put("location", req.location());
    if (req.reminderMinutes() != null) payload.put("reminderMinutes", req.reminderMinutes());
    if (req.recurrenceRule() != null) payload.put("recurrenceRule", req.recurrenceRule());
    // WP-2928: 표시 형식 — 승인 시 CalendarEventRequest.showAs 로 그대로 전달된다(없으면 기본 busy).
    // 기본값(busy)은 싣지 않는다 — 롤링 배포 중 showAs 를 모르는 옛 파드가 승인하면 모르는 필드로 거절하므로, 효과가 같은 기본값은 빼 둔다.
    // 모든 API 파드가 WP-2928 이후 버전이 되면 이 생략은 없애도 된다. null 검사는 payload 에 null 을 싣지 않으려는 것이다.
    if (req.showAs() != null && !ShowAs.DEFAULT.equals(req.showAs())) {
      payload.put("showAs", req.showAs());
    }
    // 충돌 목록 직렬화(카드 노출용). ai-agent 가 보낸 그대로 운반.
    if (req.conflicts() != null && !req.conflicts().isEmpty()) {
      ArrayNode arr = payload.putArray("conflicts");
      for (var c : req.conflicts()) {
        var o = arr.addObject();
        // 참석자 바쁨 항목은 id 가 없다 — 키를 싣지 않는다(읽을 때 hasNonNull 로 null 처리).
        if (c.id() != null) o.put("id", c.id());
        o.put("title", c.title());
        o.put("startsAt", c.startsAt());
        o.put("endsAt", c.endsAt());
      }
    }

    // #852: 초대 참석자 — 승인 시 CalendarEventRequest.attendeeUserIds 로 그대로 전달된다. 위임자(=승인 후 주최자)는 생성 시
    // 주최자로 자동 포함되고 초대 목록에선 건너뛰므로 여기서 빼 둔다 — 남겨 두면 카드에만 "초대"로 보이고 결과와 어긋난다.
    List<Long> attendeeIds =
        req.attendeeUserIds() == null
            ? List.of()
            : req.attendeeUserIds().stream()
                .filter(id -> id != null && !id.equals(req.proposedByUserId()))
                .distinct()
                .toList();
    if (!attendeeIds.isEmpty()) {
      payload.set("attendeeUserIds", objectMapper.valueToTree(attendeeIds));
    }

    // #848: 승인 때와 같은 파라미터(payload − 카드 표시 필드, 편집 override 없음)로 위임자 권한 사전검증 — 실패하면 카드를 만들지 않는다.
    // #852: 참석자가 이 워크스페이스 구성원인지도 여기서 걸러진다(validateCreatable).
    confirmDispatcher.validate(
        req.proposedByUserId(), "calendar.create_event", calendarParams(payload));

    // #852: 카드 표시용 참석자 이름 — 검증을 통과한 id 만 해석한다. 승인 파라미터에는 들어가지 않는다(calendarParams 가 제거).
    if (!attendeeIds.isEmpty()) {
      ArrayNode arr = payload.putArray("attendees");
      for (UserResponse u : userRepo.findByIds(attendeeIds)) {
        arr.addObject().put("userId", u.id()).put("name", u.name());
      }
    }

    // 카드 fallback 본문 — 마크다운 미지원 클라이언트·접근성용.
    String fallback = "💡 일정 생성을 제안했어요: **" + req.title() + "**";
    long messageId =
        messageRepo.insert(channelId, agentId, fallback, List.of(), req.parentMessageId());

    proposalRepo.insert(
        messageId, channelId, req.proposedByUserId(), req.actionType(), payload.toString());

    MessageResponse saved = messageService.findOneForProposal(messageId, agentId);
    publisher.publishEvent(new MessageCreatedEvent(channelId, saved));
    return saved;
  }

  /** 이슈 생성 디스패치 파라미터 — 제안 시 사전검증과 승인 시 실행이 같은 값을 쓰도록 한 곳에서 만든다(#848). 담당자는 제안한 AI. */
  private ObjectNode issueParams(
      String projectKey, String title, String body, String priority, long agentId) {
    ObjectNode params = objectMapper.createObjectNode();
    params.put("projectKey", projectKey);
    params.put("title", title);
    if (body != null) params.put("body", body);
    params.put("priority", priority);
    params.set("assigneeIds", objectMapper.valueToTree(List.of(agentId)));
    return params;
  }

  /**
   * 일정 생성 디스패치 파라미터 — 제안 payload 에서 카드 노출용 conflicts·attendees(#852 이름 목록)를 뺀
   * 것(CalendarEventRequest 에 없는 필드). 초대 대상은 attendeeUserIds 로 남는다. 제안 시 사전검증과 승인 시 실행이 공유한다(#848).
   */
  private ObjectNode calendarParams(JsonNode payload) {
    ObjectNode params = (ObjectNode) payload.deepCopy();
    params.remove("conflicts");
    params.remove("attendees");
    return params;
  }

  /**
   * L3 위임 후보 프로젝트 = 위임자가 속한 프로젝트(개인·팀 모두) 중 AI(agentId)도 멤버인 것.
   *
   * <p>개인 프로젝트도 AI 가 명시적으로 멤버로 추가된 경우에만 후보가 된다(개인 자동 포함 없음). AGENT 멤버십은 사용자 명시
   * 액션(ProjectService.addMember)으로만 생성 — 자동추가 절대 없음(#418 정책 통일).
   */
  @Transactional(readOnly = true)
  /** AI 의 위임 후보 조회(API 진입점) — 사람이 남의 위임 후보 프로젝트를 들여다보지 못하게 AI 호출자만 받는다(WP-589). */
  public List<ProjectCandidateDto> candidateProjectsForAgent(long agentId, long delegatorId) {
    requireAgent(agentId);
    return candidateProjects(delegatorId, agentId);
  }

  /** 호출자가 AI(AGENT) 인지 — 아니면 403(WP-589). */
  private void requireAgent(long callerId) {
    boolean agent = userRepo.findById(callerId).map(u -> UserKind.isAgent(u.kind())).orElse(false);
    if (!agent) throw new ProposalAgentOnlyException();
  }

  public List<ProjectCandidateDto> candidateProjects(long delegatorId, long agentId) {
    List<ProjectCandidateDto> out = new ArrayList<>();
    // 개인 비서 주인·공용 비서 여부는 AI 마다 한 번만 읽는다 — 프로젝트마다 읽으면 쿼리가 프로젝트 수의 두 배로 늘어난다.
    var allowedIn = personalAssigneeGuard.allowedIn(agentId);
    // 위임자가 속한 프로젝트(개인·팀 공통)를 순회하며 AI 멤버 여부만 확인.
    for (var p : projectRepo.findAllForUser(delegatorId, false, 0, 500)) {
      // AI 는 조직도 부서 구성원이 아니라 직접 멤버 행만 본다(WP-1057).
      if (!projectMemberRepo.isDirectMember(p.id(), agentId)) continue;
      // WP-2639: 개인 프로젝트는 AI 가 그 주인의 개인 비서·공용 비서일 때만 후보 — 일반 AI 를 후보로 두면 키 없는 제안이 개인 프로젝트를 골라
      // 담당 검증에서 400 이 나고, 팀 프로젝트 후보가 있어도 실패한다.
      if (!allowedIn.test(p)) continue;
      out.add(new ProjectCandidateDto(p.key(), p.name()));
    }
    return out;
  }

  /** 위임자 거부 — 제안 REJECTED, 결과 메시지 없음. 갱신된 카드 메시지 반환. */
  @Transactional
  public MessageResponse reject(long callerId, long proposalId) {
    var row =
        proposalRepo
            .findById(proposalId)
            .orElseThrow(() -> new IllegalArgumentException("제안 없음: " + proposalId));
    // 위임자 검증.
    if (row.proposedByUserId() != callerId) throw new ProposalNotDelegatorException();
    // 멱등 가드.
    if (!"PENDING".equals(row.status()))
      throw new IllegalStateException("이미 처리된 제안: " + row.status());
    // Fix 2(reject): 동시 이중-reject 방어 — updateStatus false 이면 이미 처리됨.
    if (!proposalRepo.updateStatus(proposalId, "REJECTED", null, callerId)) {
      throw new IllegalStateException("제안이 이미 처리되었습니다: " + proposalId);
    }
    // 갱신된 카드(REJECTED proposal 포함) 반환 — 결과 메시지 없음.
    return messageService.findOneForProposal(row.messageId(), callerId);
  }
}
