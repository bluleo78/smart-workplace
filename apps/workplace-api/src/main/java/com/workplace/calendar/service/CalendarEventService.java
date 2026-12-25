package com.workplace.calendar.service;

import com.workplace.calendar.dto.AttendeeResponse;
import com.workplace.calendar.dto.CalendarEventRequest;
import com.workplace.calendar.dto.CalendarEventResponse;
import com.workplace.calendar.dto.CalendarEventSearchResponse;
import com.workplace.calendar.dto.CalendarResponse;
import com.workplace.calendar.dto.EditScope;
import com.workplace.calendar.dto.EventNoteLinkResponse;
import com.workplace.calendar.dto.EventNoteRef;
import com.workplace.calendar.dto.NoteKey;
import com.workplace.calendar.dto.OnlineMeeting;
import com.workplace.calendar.exception.CalendarEventConflictException;
import com.workplace.calendar.exception.CalendarEventNotFoundException;
import com.workplace.calendar.exception.CalendarNotFoundException;
import com.workplace.calendar.exception.EventNotOrganizerException;
import com.workplace.calendar.exception.ExternalCalendarWriteException;
import com.workplace.calendar.exception.ExternalCalendarWriteInTransactionException;
import com.workplace.calendar.exception.ExternalEventAttendeeNotOrganizerException;
import com.workplace.calendar.exception.ExternalEventMoveNotSupportedException;
import com.workplace.calendar.exception.ExternalEventRsvpNotSupportedException;
import com.workplace.calendar.exception.ExternalEventTagNotSupportedException;
import com.workplace.calendar.exception.LocalToExternalMoveNotSupportedException;
import com.workplace.calendar.exception.ReadOnlyCalendarException;
import com.workplace.calendar.exception.RecurringNotSupportedOnExternalCalendarException;
import com.workplace.calendar.outbound.CalendarAttendeeEvents.CalendarAttendeeInvitedEvent;
import com.workplace.calendar.outbound.CalendarAttendeeEvents.CalendarEventNoticeEvent;
import com.workplace.calendar.outbound.CalendarAttendeeEvents.CalendarRsvpChangedEvent;
import com.workplace.calendar.outbound.CalendarChangeNotifier;
import com.workplace.calendar.repository.CalendarEventExceptionRepository;
import com.workplace.calendar.repository.CalendarEventExceptionRepository.MasterOccurrence;
import com.workplace.calendar.repository.CalendarEventNoteRepository;
import com.workplace.calendar.repository.CalendarEventRepository;
import com.workplace.calendar.repository.CalendarEventRepository.CalendarEventSearchRow;
import com.workplace.calendar.repository.CalendarRepository;
import com.workplace.calendar.repository.DeletedMeetingRepository;
import com.workplace.calendar.repository.EventAttendeeRepository;
import com.workplace.calendar.repository.EventAttendeeRepository.AttendeeRow;
import com.workplace.calendar.repository.EventReminderRepository;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.tenant.MembershipGuard;
import com.workplace.mail.dto.EmailAccountResponse;
import com.workplace.mail.dto.MailProvider;
import com.workplace.mail.exception.MailCredentialUnreadableException;
import com.workplace.mail.outbound.GraphCalendarClient.GraphAttendeeWrite;
import com.workplace.mail.outbound.GraphCalendarClient.GraphDateTime;
import com.workplace.mail.outbound.GraphCalendarClient.GraphEmail;
import com.workplace.mail.outbound.GraphCalendarClient.GraphEventWrite;
import com.workplace.mail.outbound.GraphCalendarClient.GraphItemBody;
import com.workplace.mail.outbound.GraphCalendarClient.GraphLocation;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import com.workplace.wiki.service.WikiPageReadAccess;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 개인 일정 CRUD 유스케이스. 읽기: owner 또는 event_attendee 참석자(가시성 역전). 쓰기(수정/삭제): owner 전용(requireOwner 유지).
 */
@Service
@Slf4j
public class CalendarEventService {
  /** 목록 조회 구간 상한(WP-766) — 윤년을 포함한 1년. */
  static final Duration MAX_LIST_RANGE = Duration.ofDays(366);

  private final CalendarEventRepository repo;
  private final EventReminderRepository reminderRepo;
  private final CalendarEventExceptionRepository exceptionRepo;
  private final RecurrenceExpander expander;
  private final EventAttendeeRepository attendeeRepo;
  private final UserRepository userRepo;
  private final MembershipGuard membershipGuard;
  private final ApplicationEventPublisher eventPublisher;
  private final CalendarService calendarService;
  private final CalendarRepository calendarRepo;
  private final EmailAccountRepository emailAccountRepo;
  // 공급자 → 일정 역동기화 전송기 해소(태그 → Outlook 범주 써 넣기와 같은 규칙, WP-716 리뷰).
  private final CalendarTransports transports;
  // 비-@Transactional 오케스트레이터의 모든 DB 접근을 감싸는 트랜잭션 템플릿(GraphCalendarFetcher 패턴).
  private final TransactionTemplate txTemplate;
  // 일정 변경 → resource.changed 발행(WP-61). 반드시 txTemplate 쓰기 람다/@Transactional 안에서 호출.
  private final CalendarChangeNotifier changeNotifier;
  // 일정 응답에 호출자 태그 채우기·반복 분할 시 태그 잇기(WP-714).
  private final CalendarTagService tagService;
  // 일정·회차에 이은 회의록 노트 연결 저장소·카드 변환(WP-1701).
  private final CalendarEventNoteRepository noteRepo;
  private final CalendarEventNoteService noteService;
  // 노트 읽기 판정 포트(WP-1701) — 잇기 전에 호출자가 그 노트를 읽을 수 있는지 본다.
  private final WikiPageReadAccess wikiAccess;
  // 내가 지운 동기화 미팅(iCalUID) 기억 — 크로스소스 정리가 그 미팅의 남의 사본을 되살리지 않게(WP-1734).
  private final DeletedMeetingRepository deletedMeetingRepo;

  /**
   * 명시적 생성자 — TransactionTemplate 을 PlatformTransactionManager 로 구성해야 하므로 @RequiredArgsConstructor
   * 를 쓰지 않는다. 기존 의존성 전부 + 신규(calendarRepo/emailAccountRepo/transports/txTemplate)를 대입한다.
   */
  public CalendarEventService(
      CalendarEventRepository repo,
      EventReminderRepository reminderRepo,
      CalendarEventExceptionRepository exceptionRepo,
      RecurrenceExpander expander,
      EventAttendeeRepository attendeeRepo,
      UserRepository userRepo,
      MembershipGuard membershipGuard,
      ApplicationEventPublisher eventPublisher,
      CalendarService calendarService,
      CalendarRepository calendarRepo,
      EmailAccountRepository emailAccountRepo,
      CalendarTransports transports,
      PlatformTransactionManager txManager,
      CalendarChangeNotifier changeNotifier,
      CalendarTagService tagService,
      CalendarEventNoteRepository noteRepo,
      CalendarEventNoteService noteService,
      WikiPageReadAccess wikiAccess,
      DeletedMeetingRepository deletedMeetingRepo) {
    this.repo = repo;
    this.reminderRepo = reminderRepo;
    this.exceptionRepo = exceptionRepo;
    this.expander = expander;
    this.attendeeRepo = attendeeRepo;
    this.userRepo = userRepo;
    this.membershipGuard = membershipGuard;
    this.eventPublisher = eventPublisher;
    this.calendarService = calendarService;
    this.calendarRepo = calendarRepo;
    this.emailAccountRepo = emailAccountRepo;
    this.transports = transports;
    this.txTemplate = new TransactionTemplate(txManager);
    this.changeNotifier = changeNotifier;
    this.tagService = tagService;
    this.noteRepo = noteRepo;
    this.noteService = noteService;
    this.wikiAccess = wikiAccess;
    this.deletedMeetingRepo = deletedMeetingRepo;
  }

  /**
   * 일정 생성 — 외부 쓰기 캘린더면 Graph 로 write-through(동기) 후 external_id 동반 저장, 그 외 순수 로컬.
   *
   * <p>비-@Transactional 오케스트레이터: resolve(tx) → Graph HTTP(tx 밖) → persist(tx). HTTP 를 tx 안에서 호출하면
   * 커넥션 점유(#232)·RLS GUC 부재(#492). 모든 DB 접근은 txTemplate 안에서만 수행한다. Graph 실패는 persist 진입 전에 던져지므로 로컬
   * 행이 남지 않는다.
   */
  public CalendarEventResponse create(long callerId, CalendarEventRequest req) {
    return create(callerId, req, true);
  }

  /**
   * 일정 생성 — 초대 알림 여부 지정(WP-348). notifyAttendees=false 면 초대 참석자에게 인박스 알림(CALENDAR_INVITED)을 보내지
   * 않는다. 외부 MCP create_event 의 notify 입력이 이 값이다(노출 기준 N: 알림 여부를 입력으로 받는다). 참석자 행·화면 갱신
   * 신호(resource.changed)는 그대로다 — 알림이 아니라 UI 동기화라서다. 외부 쓰기 캘린더라면 공급자(M365)가 보내는 초대 메일은 막지 못한다.
   */
  public CalendarEventResponse create(
      long callerId, CalendarEventRequest req, boolean notifyAttendees) {
    // 캘린더 생략 시 기본 캘린더 설정을 따를지(WP-2169) — 호출자 트랜잭션(앱 안 AI 확인 카드 승인 등)이 열려 있으면 Graph 쓰기가
    // 막히므로(#548, 아래 ② 가드) 외부(Outlook) 기본 캘린더는 쓰지 않고 Works 캘린더로 정한다. txTemplate 진입 전에 잡아야 호출자
    // 트랜잭션만 본다.
    boolean allowExternalDefault = !TransactionSynchronizationManager.isActualTransactionActive();
    // ① resolve — 사전검증(validateCreatable) + 대상 캘린더 분류. 검증도 tx 안에서 수행한다 —
    // requireWritableCalendar 는 RLS 읽기라 txTemplate 밖에서 부르면 GUC 부재로 거짓 404 가 난다(#492).
    WriteTarget target =
        txTemplate.execute(
            s -> {
              validateCreatable(callerId, req, allowExternalDefault);
              WriteTarget t = resolveWriteTarget(callerId, req, allowExternalDefault);
              // 태그를 실은 M365 일정(WP-801) — 범주를 써 넣을 수 없는 달력(내 사서함이 아님)이면 Graph 에 만들기 전에 409(PUT 과 같은
              // 판정)
              if (t.externalWritable()
                  && hasNewTags(req)
                  && !calendarRepo.isOwnMailbox(t.calendarId())) {
                throw new ExternalEventTagNotSupportedException();
              }
              return t;
            });

    // ② 외부 쓰기 → Graph HTTP (tx 밖)
    String externalId = null;
    if (target.externalWritable()) {
      // 가드: 이 지점은 오케스트레이터의 txTemplate '밖'이므로 활성 tx == 호출자(AI·채팅)의 ambient tx 다.
      // 호출자 tx 가 열려 있으면 REQUIRED txTemplate 이 그 tx 에 합류해 아래 Graph HTTP 가 tx 안에서 실행된다
      // (#232 커넥션 점유, "HTTP 는 어떤 tx 안에서도 금지" 위반). 정식 수정(confirm 서비스 @Transactional 범위
      // 축소)은 후속 #548. 그때까지는 Graph HTTP 도달 전에 차단한다.
      if (TransactionSynchronizationManager.isActualTransactionActive()) {
        throw new ExternalCalendarWriteInTransactionException();
      }
      if (req.recurrenceRule() != null && !req.recurrenceRule().isBlank()) {
        throw new RecurringNotSupportedOnExternalCalendarException();
      }
      // target.attendees() 는 resolveWriteTarget(tx 안) 에서 이미 해석됨 — RLS GUC 보장.
      externalId =
          transportFor(target.account().provider())
              .createEvent(
                  callerId,
                  target.account(),
                  target.externalCalendarId(),
                  toGraphWrite(req, target.attendees()));
    }

    // ③ persist — 로컬 저장(+최종 조회). external_id 동반이면 prune 안전. 앱 일정의 태그는 이 tx 안에서 함께 붙는다.
    final String extId = externalId;
    CalendarEventResponse created =
        txTemplate.execute(
            s -> {
              long calendarId = target.calendarId();
              // WP-2821: 요청이 캘린더를 고르지 않았다면(기본·선호 캘린더, WP-2169) 그 캘린더가 ①과 ③ 사이에 삭제됐을 수 있다 — 404 대신
              // 삭제된 선호 캘린더처럼 Works 캘린더로 다시 해석한다. Graph 로 이미 만든 외부 일정은 대상이 바뀌면 안 되므로 로컬 대상일 때만이다.
              if (req.calendarId() == null
                  && !target.externalWritable()
                  && !calendarService.tryLockCalendarForEventWrite(callerId, calendarId)) {
                calendarId =
                    reresolveLocalCreateTarget(callerId, req, allowExternalDefault, calendarId);
              }
              return doCreateLocal(callerId, calendarId, req, extId, notifyAttendees);
            });
    // ④ M365 일정의 태그(WP-801) — Outlook 범주 써 넣기는 Graph 를 거쳐 tx 밖에서 한다.
    if (extId == null || !hasNewTags(req)) return created;
    try {
      return applyOutlookTags(callerId, created.id(), req.tagIds(), null);
    } catch (ExternalCalendarWriteException | MailCredentialUnreadableException e) {
      // 토큰을 읽지 못함(WP-1907 — 전송기가 그대로 내보낸다)도 같다: 일정은 이미 Outlook·앱에 만들어졌다 — 여기서 실패로 돌려주면 폼이 남아 다시
      // 「저장」할 때 같은 일정(과 초대 메일)이 또 만들어진다.
      // 일정은 성공으로 돌려주고 태그만 빠뜨린다(상세 보기 피커로 다시 붙일 수 있다). 404·409 는 사전검증이 이미 걸렀다.
      log.warn("새 M365 일정의 Outlook 범주 써 넣기 실패 — 태그 없이 둔다. eventId={}", created.id(), e);
      return txTemplate.execute(s -> get(callerId, created.id()));
    }
  }

  /**
   * 생략된 캘린더가 삭제돼 다시 해석한다(WP-2821) — 같은 해석(resolveTargetCalendarId)을 한 번 더 하되, 결과가 평범한 로컬 캘린더가 아니면
   * (없거나 외부 동기화 캘린더) 이미 정해진 로컬 저장 경로를 바꾸지 않고 원래의 404 를 낸다. 호출자 트랜잭션
   * 안(allowExternalDefault=false)에서도 예외 없이 된다 — 잠금 실패를 예외로 흘리지 않고 boolean 으로 받았기 때문이다.
   */
  private long reresolveLocalCreateTarget(
      long callerId, CalendarEventRequest req, boolean allowExternalDefault, long deletedId) {
    Long resolved = resolveTargetCalendarId(callerId, req, allowExternalDefault, true);
    if (resolved == null || calendarRepo.isExternal(resolved)) {
      throw new CalendarNotFoundException(deletedId);
    }
    return resolved;
  }

  /** 새 일정 요청에 붙일 태그가 있는가 — 빈 목록은 뗄 것도 없는 새 일정이라 아무것도 하지 않는다. */
  private static boolean hasNewTags(CalendarEventRequest req) {
    return req.tagIds() != null && !req.tagIds().isEmpty();
  }

  /**
   * 일정 저장 요청에 실린 태그를 M365 일정에 써 넣고(Outlook 범주, WP-716 경로) 최신 응답을 돌려준다(WP-801). 반드시 오케스트레이터의 tx 밖에서
   * 부른다 — setEventTags 가 Graph 를 부른다. 사전검증(validateEventTags·validateNewEventTags)을 이미 통과했으므로 여기서
   * 실패하는 건 Graph 오류(502)뿐이고, 그때 일정 변경은 이미 저장돼 있다. 수정은 같은 요청을 다시 보내도 안전해 502 를 그대로 돌려주고, 생성은 다시 보내면
   * 일정이 하나 더 생기므로 create 가 실패를 삼키고 태그 없이 만든 일정을 돌려준다.
   */
  private CalendarEventResponse applyOutlookTags(
      long callerId, long eventId, List<Long> tagIds, List<Long> baseTagIds) {
    tagService.setEventTags(callerId, eventId, tagIds, baseTagIds);
    // 읽기도 tx 안에서 — tx 밖 RLS 읽기는 GUC 가 없어 거짓 404 가 난다(#492).
    return txTemplate.execute(s -> get(callerId, eventId));
  }

  /**
   * 일정 수정 요청에 실린 태그를 앱 일정 eventId(의 시리즈 마스터)에 붙인다(WP-801). tagIds=null 이면 태그를 건드리지 않고, baseTagIds 가
   * 있으면 그 차이만 반영한다(WP-3527). 쓰기 tx 안에서 최종 get() 전에 불러 응답이 새 태그를 싣게 한다.
   */
  private void applyAppTags(long callerId, long eventId, CalendarEventRequest req) {
    if (req.tagIds() != null) {
      tagService.replaceAppTags(callerId, eventId, req.tagIds(), req.baseTagIds());
    }
  }

  /** create 의 로컬 저장 단계 — 기존 create 본문 + external_id 동반 insert 분기. txTemplate 안에서만 호출. */
  private CalendarEventResponse doCreateLocal(
      long callerId,
      long calendarId,
      CalendarEventRequest req,
      String externalId,
      boolean notifyAttendees) {
    // WP-2821: insert 전에 대상 캘린더 행을 KEY SHARE 로 잠가 캘린더 삭제(FOR UPDATE)와 직렬화한다. 삭제가 먼저면 404,
    // 생성이 먼저면 삭제가 기다렸다가 이 일정도 기본 캘린더로 옮긴다. 잠금은 이 tx 커밋까지 유지된다.
    calendarService.lockCalendarForEventWrite(callerId, calendarId);
    long id =
        (externalId == null)
            ? repo.insert(callerId, calendarId, req)
            : repo.insertWithExternalId(callerId, calendarId, req, externalId);
    applyReminder(id, req.reminderMinutes(), req.startsAt(), req.recurrenceRule(), true);

    // 주최자 본인 행: 항상 ORGANIZER/ACCEPTED, invited_by=null.
    attendeeRepo.insert(id, callerId, null, "ORGANIZER", "ACCEPTED");
    // 통지 대상 내부 참석자 — 방금 삽입한 행과 같은 집합이라 삽입 후 재조회하지 않고 여기서 모은다.
    Set<Long> attendeeUserIds = new HashSet<>();
    attendeeUserIds.add(callerId);

    // 초대 참석자 삽입(주최자 중복·null 건너뜀). AGENT 사용자는 ACCEPTED 강제, HUMAN 은 NEEDS_ACTION.
    // 큰 조직을 한 번에 넣어도 사람 수만큼 조회·삽입하지 않게 종류 조회·삽입을 한 번씩 한다(WP-1112).
    Invitees invitees = invitees(callerId, req.attendeeUserIdsOrEmpty());
    Set<Long> added = attendeeRepo.insertAll(id, invitees.rsvp(), callerId, "ATTENDEE");
    attendeeUserIds.addAll(invitees.rsvp().keySet());
    // AGENT 는 인박스 알림 제외 — HUMAN 초대자에게만 발행. 호출자가 알림을 끄면(WP-348) 발행하지 않는다.
    // 요청 목록에 같은 사람이 두 번 있어도 알림은 한 번(WP-540).
    if (notifyAttendees) publishInvited(id, callerId, invitees, added);
    // 생성 → 소유자 + 내부 참석자에게 resource.changed (외부 쓰기 분기의 로컬 저장도 이 메서드를 거친다).
    changeNotifier.eventChanged(
        ResourceChangedEvent.OP_CREATED, id, callerId, attendeeUserIds, callerId);
    // 태그(WP-801) — 앱 일정은 같은 tx 에서 붙인다. M365 일정은 create 가 tx 밖에서 Outlook 범주로 써 넣는다.
    // 새 일정은 붙은 태그가 없어 baseTagIds(WP-3527)를 보지 않는다 — 겹쳐 오면 고른 태그가 빠진다.
    if (externalId == null && req.tagIds() != null) {
      tagService.replaceAppTags(callerId, id, req.tagIds());
    }
    return get(callerId, id);
  }

  /** 일정의 내부 참석자 userId — 외부 이메일 참석자(userId null)는 SSE 대상이 아니다. */
  private List<Long> internalAttendeeIds(long eventId) {
    return attendeeRepo.findByEvent(eventId).stream()
        .map(AttendeeRow::userId)
        .filter(Objects::nonNull)
        .toList();
  }

  /**
   * 일정 변경 발행 — 변경 전 명단({@code before})과 변경 후 명단의 합집합에게 보낸다(제거·삭제된 참석자도 갱신을 받아야 하므로). 삭제 후에는 현재 명단이
   * 비어 before 만 쓰인다. 반드시 쓰기 트랜잭션 안에서 호출.
   */
  private void publishEventChanged(
      String op, long eventId, long ownerId, List<Long> before, long callerId) {
    Set<Long> audience = new HashSet<>(before);
    audience.addAll(internalAttendeeIds(eventId));
    changeNotifier.eventChanged(op, eventId, ownerId, audience, callerId);
  }

  /**
   * 시간·장소 변경을 참석자에게 알린다(WP-712). 시간이 바뀌면 resetRsvp 일 때 응답을 「응답 필요」로 되돌려 새 시간에 다시 답하게 하고, 시간이나 장소가
   * 바뀌면 「일정 변경」 알림을 보낸다. 제목·설명·색만 바뀌면 아무것도 하지 않는다(알림 소음 방지). 쓰기 트랜잭션 안에서 호출 — 알림은 커밋 뒤 나간다.
   */
  private void noticeIfRescheduled(
      long callerId,
      long eventId,
      boolean timeChanged,
      boolean locationChanged,
      boolean resetRsvp) {
    if (!timeChanged && !locationChanged) return;
    if (timeChanged && resetRsvp) attendeeRepo.resetRsvpForReschedule(eventId);
    repo.findById(callerId, eventId)
        .ifPresent(
            after ->
                publishNotice(
                    callerId,
                    eventId,
                    noticeRecipients(eventId, callerId),
                    after.title(),
                    after.startsAt(),
                    false));
  }

  /** 참석자 알림 발행 — 받을 사람이 없으면 발행하지 않는다. 쓰기 트랜잭션 안에서 호출(AFTER_COMMIT 리스너가 받는다). */
  private void publishNotice(
      long callerId,
      Long eventId,
      List<Long> recipients,
      String title,
      OffsetDateTime startsAt,
      boolean canceled) {
    if (recipients.isEmpty()) return;
    eventPublisher.publishEvent(
        new CalendarEventNoticeEvent(eventId, recipients, callerId, canceled, title, startsAt));
  }

  /** 변경·취소를 알릴 참석자 — 내부 사용자 중 주최자·행위자·AI 를 뺀다(AI 는 초대 알림도 받지 않는다). */
  private List<Long> noticeRecipients(long eventId, long callerId) {
    return attendeeRepo.findByEvent(eventId).stream()
        .filter(a -> a.userId() != null && a.userId() != callerId)
        .filter(a -> !"ORGANIZER".equals(a.role()) && !"AGENT".equals(a.kind()))
        .map(AttendeeRow::userId)
        .distinct()
        .toList();
  }

  /**
   * 시간이 바뀌었나(WP-712) — 시작·끝·종일·반복 규칙. 시각은 같은 순간인지로 비교한다(같은 시각을 다른 오프셋으로 보내도 변경이 아니다 — equals 는
   * 오프셋까지 비교해 제목만 고쳐도 시간이 바뀐 것으로 볼 수 있다).
   */
  private static boolean timeChanged(
      OffsetDateTime beforeStart,
      OffsetDateTime beforeEnd,
      boolean beforeAllDay,
      String beforeRule,
      CalendarEventRequest req) {
    return !sameInstant(beforeStart, req.startsAt())
        || !sameInstant(beforeEnd, req.endsAt())
        || beforeAllDay != req.allDay()
        || !Objects.equals(blankToNull(beforeRule), blankToNull(req.recurrenceRule()));
  }

  private static boolean sameInstant(OffsetDateTime a, OffsetDateTime b) {
    return a == null ? b == null : b != null && a.isEqual(b);
  }

  /** 장소가 바뀌었나 — 앞뒤 공백·빈 값은 「장소 없음」과 같게 본다. */
  private static boolean locationChanged(String before, String after) {
    return !Objects.equals(blankToNull(before), blankToNull(after));
  }

  private static String blankToNull(String s) {
    return s == null || s.isBlank() ? null : s.strip();
  }

  /** 취소 알림 내용 — 지우기 전에 모은다(지우면 행·참석자가 사라진다). */
  private record CancelNotice(List<Long> recipients, String title, OffsetDateTime startsAt) {}

  /**
   * 지울 일정의 취소 알림 내용(WP-712). 일정 전체를 지우면 그 일정의 제목·시작 시각, 반복의 한 회차(THIS)·이후 회차(THIS_AND_FOLLOWING)를
   * 지우면 그 회차의 원래 시각을 보인다. 한 회차만 따로 고쳐 둔(오버라이드) 회차를 지우면 그 오버라이드의 제목·시각·참석자를 쓴다.
   */
  private CancelNotice cancelNotice(
      long callerId, long id, EditScope scope, OffsetDateTime occurrenceDate) {
    CalendarEventResponse target =
        repo.findById(callerId, id).orElseThrow(() -> new CalendarEventNotFoundException(id));
    boolean wholeEvent =
        occurrenceDate == null || target.recurrenceRule() == null || scope == EditScope.ALL;
    if (!wholeEvent && scope == EditScope.THIS) {
      var override =
          exceptionRepo
              .findOverrideEventId(id, occurrenceDate)
              .flatMap(oid -> repo.findById(callerId, oid));
      if (override.isPresent()) {
        CalendarEventResponse o = override.get();
        return new CancelNotice(noticeRecipients(o.id(), callerId), o.title(), o.startsAt());
      }
    }
    return new CancelNotice(
        noticeRecipients(id, callerId),
        target.title(),
        wholeEvent ? target.startsAt() : occurrenceDate);
  }

  /**
   * 생성 대상 분류 — calendarId resolve + 외부 쓰기 캘린더면 account/externalId/attendees 동반.
   *
   * <p>txTemplate 안에서만 호출. attendees 해석(userRepo.findByIds)도 여기서 수행해 RLS GUC 보장. 외부 쓰기 캘린더가 아니면
   * attendees=null(Graph 불필요).
   *
   * <p>캘린더를 생략하면 사용자의 기본 캘린더 설정을 따른다(WP-2169, {@link CalendarService#resolveCreateCalendarId}) —
   * allowExternalDefault 가 false(호출자 트랜잭션 안)면 외부 기본 캘린더 대신 Works 캘린더.
   */
  private WriteTarget resolveWriteTarget(
      long callerId, CalendarEventRequest req, boolean allowExternalDefault) {
    // 소유/RO(409) 검증은 직전 validateCreatable 에서 이미 수행 — 여기서는 생략된 캘린더 보정만 한다(중복 검증 제거).
    long calendarId = resolveTargetCalendarId(callerId, req, allowExternalDefault, true);
    var ext = calendarRepo.findExternalRef(calendarId).orElse(null);
    if (ext == null || ext.externalAccountId() == null) {
      return new WriteTarget(calendarId, false, null, null, null);
    }
    // 외부 쓰기 캘린더 — 계정 로드(토큰/전송기 식별). 계정 없으면 로컬로 폴백(외부 전송 불가).
    EmailAccountResponse account =
        emailAccountRepo.findByIdAndUser(callerId, ext.externalAccountId()).orElse(null);
    if (account == null) {
      return new WriteTarget(calendarId, false, null, null, null);
    }
    // 외부 쓰기 — 초대 대상(내부 user)을 Graph attendee(이메일)로 해석. tx 안에서 조회(RLS GUC 보장).
    List<GraphAttendeeWrite> attendees =
        resolveGraphAttendees(callerId, req.attendeeUserIdsOrEmpty());
    return new WriteTarget(calendarId, true, account, ext.externalId(), attendees);
  }

  /**
   * 내부 user id 목록 → Graph attendee(이메일) 목록.
   *
   * <p>주최자(callerId) 자신과 AGENT 사용자는 제외 — 주최자는 organizer 필드로, AGENT 는 로컬 전용. 비면 null 반환(
   * {@code @JsonInclude(NON_NULL)} 에 의해 Graph 페이로드에서 생략). txTemplate 안에서만 호출해야 RLS GUC 보장.
   */
  private List<GraphAttendeeWrite> resolveGraphAttendees(long callerId, List<Long> userIds) {
    if (userIds.isEmpty()) return null;
    List<GraphAttendeeWrite> list =
        userRepo.findByIds(userIds).stream()
            .filter(u -> !Long.valueOf(callerId).equals(u.id()))
            .filter(u -> !"AGENT".equals(u.kind()))
            .map(u -> new GraphAttendeeWrite(new GraphEmail(u.name(), u.email()), "required"))
            .toList();
    return list.isEmpty() ? null : list;
  }

  /** 공급자 전송기 조회 — {@link CalendarTransports} 에 위임(미지원이면 IllegalStateException). */
  private CalendarTransport transportFor(MailProvider provider) {
    return transports.forProvider(provider);
  }

  /**
   * 로컬 일정 → Graph 쓰기 페이로드. 종일은 저장값 그대로(half-open), 시각은 UTC dateTime+timeZone.
   *
   * @param attendees Graph 참석자 목록 — create 시 함께 전송, update 시 null(PATCH 는 attendees 변경 미지원).
   */
  private GraphEventWrite toGraphWrite(
      CalendarEventRequest req, List<GraphAttendeeWrite> attendees) {
    return toGraphWrite(req, attendees, req.description());
  }

  /**
   * @param bodyText Graph 로 보낼 본문(null·공백이면 생략). 수정 때 설명이 그대로면 null 을 넘긴다 — 동기화된 M365 설명은 Graph 가
   *     HTML 초대문을 텍스트로 바꾼 사본(길면 "…" 로 잘림)이라 되돌려 보내면 Outlook 의 서식 있는 초대문이 모두에게 사라진다. null
   *     본문은 @JsonInclude(NON_NULL) 로 PATCH 에서 빠진다.
   */
  private GraphEventWrite toGraphWrite(
      CalendarEventRequest req, List<GraphAttendeeWrite> attendees, String bodyText) {
    GraphItemBody body =
        (bodyText == null || bodyText.isBlank()) ? null : new GraphItemBody("text", bodyText);
    GraphLocation location =
        (req.location() == null || req.location().isBlank())
            ? null
            : new GraphLocation(req.location());
    return new GraphEventWrite(
        req.title(),
        body,
        toGraphDateTime(req.startsAt(), req.allDay()),
        toGraphDateTime(req.endsAt(), req.allDay()),
        req.allDay(),
        location,
        attendees,
        // 표시 형식(WP-2928) — 요청에 없으면 null 이라 직렬화에서 빠져 Outlook 값을 유지한다
        req.showAs());
  }

  /**
   * OffsetDateTime → Graph dateTimeTimeZone(UTC).
   *
   * <p><b>시각(allDay=false)</b>: 오프셋 제거한 instant 의 LocalDateTime + timeZone="UTC".
   *
   * <p><b>종일(allDay=true)</b>: Graph 는 종일 start/end 가 자정(00:00:00)이길 요구한다. 그런데 사용자가 만든 종일 일정은 "현지
   * 자정"을 instant 로 저장하므로(KST 종일 "2026-07-10" → 저장값 {@code 2026-07-09T15:00:00Z}) 그대로 보내면 비-자정값이 되어
   * Graph 400 → 502. 핵심: 종일이라는 사실(all_day 플래그)만으로 원래 시각이 현지 자정이었음을 알 수 있고, 저장된 UTC 시각(시·분)은 생성자의
   * 오프셋을 인코딩한다. 따라서 외부 타임존 소스 없이도, 저장 instant 에 +12시간을 더해 가장 가까운 UTC 자정으로 반올림하면 의도한 캘린더 날짜가
   * 복원된다(±12h 안의 일반 오프셋에서 정확; KST +09 는 충분히 안쪽). start·end 모두 동일 규칙으로 반올림하므로 앱의 half-open
   * [start,end) 가 보존된다(1일 종일 → 날짜 D / D+1).
   */
  private static GraphDateTime toGraphDateTime(OffsetDateTime t, boolean allDay) {
    if (allDay) {
      java.time.LocalDate d = t.withOffsetSameInstant(ZoneOffset.UTC).plusHours(12).toLocalDate();
      // LocalDate.toString() 은 항상 zero-padded yyyy-MM-dd. 초 생략 회피 위해 "T00:00:00" 명시.
      return new GraphDateTime(d + "T00:00:00", "UTC");
    }
    return new GraphDateTime(
        t.withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime().toString(), "UTC");
  }

  /** 쓰기 대상 분류 결과 — externalWritable 이면 Graph 역동기화 경로. attendees 는 외부 쓰기 경로에서만 해석됨(로컬은 null). */
  private record WriteTarget(
      long calendarId,
      boolean externalWritable,
      EmailAccountResponse account,
      String externalCalendarId,
      List<GraphAttendeeWrite> attendees) {}

  /**
   * 단건 조회 — owner 또는 참석자면 반환, 그 외 404. repo.findById 의 accessibleBy 술어가 두 가지를 모두 처리하므로 requireOwner
   * 불필요. 전체 참석자 목록 포함(enrich).
   */
  @Transactional(readOnly = true)
  public CalendarEventResponse get(long callerId, long id) {
    return get(callerId, id, null);
  }

  /**
   * 단건 조회 + 그 회차의 연결 노트(WP-1701). 반복 마스터는 occurrenceDate 가 있어야 회차의 노트를 싣고, 없으면 note 는 null. 「이 회차만」
   * 고친 일정 id 는 occurrenceDate 를 무시하고 예외 표의 (마스터, 원래 시작 시각) 로 찾는다.
   */
  @Transactional(readOnly = true)
  public CalendarEventResponse get(long callerId, long id, OffsetDateTime occurrenceDate) {
    CalendarEventResponse e =
        repo.findById(callerId, id).orElseThrow(() -> new CalendarEventNotFoundException(id));
    CalendarEventResponse full =
        tagService.withCallerTags(callerId, List.of(enrichForGet(callerId, e))).get(0);
    NoteKey key = readKey(e, occurrenceDate);
    return key == null ? full : full.withNote(noteService.cardFor(callerId, key));
  }

  /** 일정 한 건(또는 회차)의 연결 노트 카드(WP-1701). 일정을 볼 수 있는(주인·참석자) 사람만 — 아니면 404. 연결이 없으면 note=null. */
  @Transactional(readOnly = true)
  public EventNoteLinkResponse getNote(long callerId, long id, OffsetDateTime occurrenceDate) {
    CalendarEventResponse e =
        repo.findById(callerId, id).orElseThrow(() -> new CalendarEventNotFoundException(id));
    NoteKey key = readKey(e, occurrenceDate);
    return new EventNoteLinkResponse(key == null ? null : noteService.cardFor(callerId, key));
  }

  /**
   * 읽기용 노트 키(WP-1701) — 요청 대상 → 키 표. override 일정은 예외 표 역조회로 (마스터, 원래 시각), 반복 마스터는 회차 날짜가 있어야 (마스터,
   * 회차) 이고 없으면 null(연결 없음), 그 밖(반복 아님·M365 회차 행)은 (id, null) — occurrenceDate 는 무시.
   */
  private NoteKey readKey(CalendarEventResponse e, OffsetDateTime occurrenceDate) {
    var master = exceptionRepo.findMasterOccurrenceByOverride(e.id());
    if (master.isPresent())
      return NoteKey.of(master.get().eventId(), master.get().occurrenceDate());
    if (e.recurrenceRule() != null) {
      return occurrenceDate == null ? null : NoteKey.of(e.id(), occurrenceDate);
    }
    return new NoteKey(e.id(), null);
  }

  /**
   * 일정(회차)에 노트를 잇는다(WP-1701). 한 키에 한 줄 — 이미 있으면 바꾼다. 가드 순서는 일정 수정과 같다(소유자 404 → 주최자 403 → 읽기 전용
   * 409) → 마스터 행 잠금 + 회차 재확인 → 노트 읽기 판정(읽을 수 없으면 없는 노트와 같은 404) → 줄 교체. 잠금이 같은 회차의 동시 잇기를 차례로 세워 나중
   * 것이 남는다. 판정 뒤 노트가 동시에 지워져 외래 키가 깨지면 그것도 같은 404 로 돌려준다(500 금지).
   */
  public EventNoteLinkResponse linkNote(
      long callerId, long id, OffsetDateTime occurrenceDate, long pageId) {
    return txTemplate.execute(
        s -> {
          NoteKey key = noteKeyForWrite(callerId, id, occurrenceDate, true);
          wikiAccess.requireReadable(callerId, pageId);
          // 판정 뒤 노트가 지워져 외래 키가 깨지면 저장소가 WikiPageNotFoundException 으로 바꾼다(WP-1701).
          noteRepo.replace(key, pageId, callerId);
          return new EventNoteLinkResponse(noteService.cardFor(callerId, key));
        });
  }

  /** 노트 연결을 푼다(WP-1701) — 노트는 그대로. 연결이 없어도 조용히 끝난다(멱등). 가드는 잇기와 같다. */
  public void unlinkNote(long callerId, long id, OffsetDateTime occurrenceDate) {
    txTemplate.executeWithoutResult(
        s -> noteRepo.delete(noteKeyForWrite(callerId, id, occurrenceDate, false)));
  }

  /**
   * 쓰기용 노트 키(WP-1701) — 가드(소유자·주최자·읽기 전용) → 마스터 행 {@code FOR UPDATE} → 회차 재확인 → 키. 반드시 쓰기 tx 안에서
   * 부른다(저장소 replace 는 이 잠금을 전제한다). override 일정이면 마스터를 잠그고 (마스터, 원래 시작 시각), 반복 마스터는 회차 날짜가 필요하며(없으면
   * 400) 실제 회차여야 하고, 잇는 경우 취소된 회차면 400. 반복이 아니거나 M365 회차 행은 (id, null).
   */
  private NoteKey noteKeyForWrite(
      long callerId, long id, OffsetDateTime occurrenceDate, boolean forLink) {
    requireOwner(callerId, id);
    requireOrganizer(callerId, id);
    requireWritableEvent(id);
    // override 일정이면 그 마스터만, 아니면 자기 행을 잠근다 — 같은 시리즈의 잇기·자르기가 한 줄로 선다. 노트 줄은 마스터 키로 쓰므로
    // override 행 자체는 잠그지 않는다(WP-1701 그대로). 마스터 찾기·잠금 순서는 lockSeriesFor 한 곳에 둔다(WP-1737).
    lockSeriesFor(id, false);
    CalendarEventResponse cur =
        repo.findById(callerId, id).orElseThrow(() -> new CalendarEventNotFoundException(id));
    // 잠금을 기다리는 사이 바뀌었을 수 있어 읽기용 키 규칙(readKey)으로 다시 역조회한다(WP-1701).
    NoteKey key = readKey(cur, occurrenceDate);
    // 반복 마스터 자신의 회차 키(또는 회차 날짜가 없어 키가 없는 경우)만 회차 검증 대상이다 — override·비반복은 그대로 통과.
    boolean recurringMaster = key == null || (key.eventId() == id && key.occurrenceStart() != null);
    if (recurringMaster) {
      // 회차 날짜가 없거나 규칙에 없는 날짜면 400 — 키가 null 이면 여기서 반드시 던진다.
      requireOccurrenceDateIfRecurring(cur, EditScope.THIS, occurrenceDate);
      if (forLink && exceptionRepo.isCancelled(id, occurrenceDate)) {
        throw new IllegalArgumentException("취소된 회차에는 노트를 이을 수 없습니다");
      }
    }
    return key;
  }

  /**
   * 목록 응답에 회차별 연결 노트를 채운다(WP-1701) — 키를 모아 연결 행 조회 1번 + 노트 판정 1번. 가상 회차는 (마스터, 그 회차 시작 시각), 고친 회차는
   * 예외 표의 (마스터, 원래 시작 시각), 그 밖은 (id, null).
   */
  private List<CalendarEventResponse> withNotes(long callerId, List<CalendarEventResponse> events) {
    if (events.isEmpty()) return events;
    Set<Long> concreteIds = new HashSet<>();
    for (CalendarEventResponse e : events) {
      if (e.masterEventId() == null) concreteIds.add(e.id());
    }
    Map<Long, MasterOccurrence> overrides = exceptionRepo.mastersByOverrides(concreteIds);
    List<NoteKey> keys = new ArrayList<>();
    for (CalendarEventResponse e : events) keys.add(listKey(e, overrides));
    Map<NoteKey, EventNoteRef> cards = noteService.cardsFor(callerId, new HashSet<>(keys));
    List<CalendarEventResponse> out = new ArrayList<>(events.size());
    for (int i = 0; i < events.size(); i++) {
      EventNoteRef card = cards.get(keys.get(i));
      out.add(card == null ? events.get(i) : events.get(i).withNote(card));
    }
    return out;
  }

  /** 목록 항목의 노트 키 — {@link #withNotes} 참고. */
  private static NoteKey listKey(CalendarEventResponse e, Map<Long, MasterOccurrence> overrides) {
    if (e.masterEventId() != null) {
      return NoteKey.of(e.masterEventId(), OffsetDateTime.parse(e.occurrenceDate()));
    }
    MasterOccurrence m = overrides.get(e.id());
    if (m != null) return NoteKey.of(m.eventId(), m.occurrenceDate());
    return new NoteKey(e.id(), null);
  }

  /**
   * 링크 카드용 머리(WP-1236) — 상세({@link #get})와 같은 접근 판정(주최자이거나 참석자)이지만 참석자·태그를 채우지 않는다. 카드는 제목·시각만 보인다.
   */
  @Transactional(readOnly = true)
  public CalendarEventResponse getHeader(long callerId, long id) {
    return repo.findById(callerId, id).orElseThrow(() -> new CalendarEventNotFoundException(id));
  }

  /**
   * owner 의 [from,to) 겹침 목록. 구체(비반복) 일정에 더해, 반복 마스터를 회차 전개해 가상 회차를 생성한다. 예외 행(취소/오버라이드)에 해당하는 회차는
   * 건너뛴다(오버라이드 실체는 별도 구체 일정으로 이미 포함됨). 시작 시각 오름차순 정렬.
   */
  @Transactional(readOnly = true)
  public List<CalendarEventResponse> list(long callerId, OffsetDateTime from, OffsetDateTime to) {
    validateListRange(from, to);
    List<CalendarEventResponse> result = collect(callerId, from, to, null);
    // 배치로 참석자 count/myRsvpStatus 채움 — attendees 는 null(경량). 이어서 호출자 태그를 배치로 채운다(WP-714).
    return withNotes(
        callerId, tagService.withCallerTags(callerId, enrichForList(callerId, result)));
  }

  /**
   * 바쁨 투영 전용 목록(WP-3170) — {@link #list} 와 같은 수집 규칙(접근·끊긴 계정 숨김·반복 전개·취소/고친 회차·중복 제거)으로 userId 의
   * 일정을 모으고 참석 응답(myRsvpStatus)만 채운다. 태그·노트는 채우지 않고 구간 길이 검사도 부르지 않는다(호출부 {@link FreeBusyService} 가
   * 검사한다). 남의 일정 전체 내용이 담기므로 응답을 그대로 밖에 내보내지 말고 구간·kind 로만 투영해 쓴다.
   */
  @Transactional(readOnly = true)
  public List<CalendarEventResponse> listForBusy(
      long userId, OffsetDateTime from, OffsetDateTime to) {
    return enrichForList(userId, collect(userId, from, to, null));
  }

  /**
   * 목록 조회 구간 검사(WP-766) — 뒤집힌 구간은 400, 구간은 {@link #MAX_LIST_RANGE} 까지. 끝없는 반복 일정은 일정마다 회차를 펼치므로 구간이
   * 길수록 응답이 커진다(일정 40건·수년 구간이면 17MB). 웹은 최대 42일(월 보기)·AI 도구는 1년 안팎을 쓰니 윤년을 포함한 1년으로 자른다.
   */
  private static void validateListRange(OffsetDateTime from, OffsetDateTime to) {
    if (from.isAfter(to)) {
      throw new IllegalArgumentException("조회 기간의 시작(from)이 끝(to)보다 늦습니다");
    }
    if (Duration.between(from, to).compareTo(MAX_LIST_RANGE) > 0) {
      throw new IllegalArgumentException("조회 기간은 " + MAX_LIST_RANGE.toDays() + "일 이하여야 합니다");
    }
  }

  /**
   * {@link #list} 와 같은 규칙(접근·끊긴 계정 숨김·반복 전개·취소/고친 회차·중복 제거)으로 모으되 tagId 태그가 붙은 일정만 SQL 에서 골라 읽는다 —
   * 태그 구독 주소(WP-715)가 그 태그의 일정만 펼치게 해, 주인의 모든 일정을 읽어 전개하고 거르는 비용을 없앤다. 「고친 회차는 마스터의 태그를 따른다」는 규칙은
   * 저장소 조건이 맡는다. 참석자·태그는 채우지 않는다(호출부가 필요한 것만 읽는다).
   */
  @Transactional(readOnly = true)
  public List<CalendarEventResponse> listTagged(
      long callerId, OffsetDateTime from, OffsetDateTime to, long tagId) {
    // 노트는 채우지 않는다(WP-1701) — ICS 태그 피드 전용이라 노트 조회가 폴링마다 낭비 쿼리가 된다.
    return collect(callerId, from, to, tagId);
  }

  /** 검색 후보 상한 — 저장소가 「다가오는 것 먼저」 순으로 이만큼만 읽는다. 넘으면 응답에 truncated=true. */
  private static final int SEARCH_CANDIDATE_CAP = 500;

  private static final int SEARCH_DEFAULT_LIMIT = 20;
  private static final int SEARCH_MAX_LIMIT = 50;

  /** 다음 회차를 먼저 찾아보는 가까운 창(일) — 대부분의 반복(매일·매주·매월)은 이 안에 다음 회차가 있어 2년 전개를 피한다. */
  private static final int SEARCH_NEAR_WINDOW_DAYS = 35;

  /** 다음 회차·끝난 시리즈의 마지막 회차를 찾는 최대 범위(년). */
  private static final int SEARCH_HORIZON_YEARS = 2;

  /**
   * 일정 키워드 검색(WP-1357) — 제목·장소·참석자에 q 가 든 일정을 한 시리즈당 한 줄로, 「다가오는 순 → 지난 순」으로 offset 페이지로 돌려준다.
   *
   * <p>후보 상한(500)은 중복 제거 전에 저장소에서 적용한다 — 반복 마스터·아직 안 끝난 일정을 먼저(시작 오름차순), 지난 단일 일정은 최근 것부터 읽으므로 잘려도
   * 사용자가 찾는 가까운 일정은 남는다. 잘렸으면 응답의 truncated 가 true 라 마지막 페이지(nextCursor=null)에서도 결과가 일부임을 알 수 있다.
   *
   * <p>반복 일정은 마스터 한 줄(로컬 「이 회차만」 고친 회차 행과 M365 회차 행 접기는 저장소가 한다). 다음 회차는 취소·옮긴 회차(예외 행의 원래 시작)를 건너뛴
   * 지금 이후 첫 회차다. 옮긴 회차는 건너뛰기만 한다 — 고친 행은 후보에서 빠지고 마스터가 그다음 회차를 보인다(옮긴 시각은 이 목록에 표시하지 않는다). 다음 회차가
   * 없으면 끝난 시리즈로 보고 past=true, 정렬 키는 지금 이전 마지막 회차(없으면 마스터 시작).
   *
   * <p>검색 결과는 요청 시점 기준이라 페이지 사이 경계가 바뀌면 한 건이 겹치거나 빠질 수 있다 — 통합 검색 무한 스크롤 용도로 허용.
   *
   * @param cursor 정수 offset 문자열. 없거나 숫자가 아니거나 음수면 0.
   * @param limit 기본 20, 1~50 으로 자른다.
   */
  @Transactional(readOnly = true)
  public CalendarEventSearchResponse search(long callerId, String q, String cursor, Integer limit) {
    String term = q == null ? "" : q.strip();
    if (term.isEmpty()) {
      return new CalendarEventSearchResponse(List.of(), null, false);
    }
    int pageSize =
        limit == null ? SEARCH_DEFAULT_LIMIT : Math.max(1, Math.min(SEARCH_MAX_LIMIT, limit));
    int offset = parseOffset(cursor);

    OffsetDateTime now = OffsetDateTime.now();
    // 상한+1 건을 읽어 상한에 걸렸는지 안다 — 넘친 한 건은 버린다.
    List<CalendarEventSearchRow> candidates =
        new ArrayList<>(repo.searchCandidates(callerId, term, now, SEARCH_CANDIDATE_CAP + 1));
    boolean truncated = candidates.size() > SEARCH_CANDIDATE_CAP;
    if (truncated) {
      candidates = candidates.subList(0, SEARCH_CANDIDATE_CAP);
    }
    // 같은 iCalUID 동료 사본 정리는 기존 규칙(dedupeCrossSource)을 그대로 재사용 — 제자리 수정되는 복사 목록에서 살아남은 id 만 남긴다.
    List<CalendarEventResponse> events =
        new ArrayList<>(candidates.stream().map(CalendarEventSearchRow::event).toList());
    dedupeCrossSource(callerId, events);
    // 후보 id → 행 — 크로스소스 정리에서 살아남은 사본(events)만 후보 순서대로 항목으로 만든다. 같은 id 가 두 번 와도(조인 중복) 앞 행을 쓴다.
    Map<Long, CalendarEventSearchRow> rowById =
        candidates.stream()
            .collect(Collectors.toMap(r -> r.event().id(), Function.identity(), (a, b) -> a));

    // 반복 마스터의 예외 회차(취소·고친 회차의 원래 시작) — 목록 전개(collect)와 같은 방식으로 한 번에 읽는다.
    Map<Long, Set<Instant>> exceptions =
        exceptionRepo.occurrencesByEvent(
            events.stream()
                .filter(CalendarEventService::isRecurring)
                .map(CalendarEventResponse::id)
                .toList());

    // 다가오는 것(occurrenceStart 오름차순) 먼저, 지난 것(내림차순) 뒤 — 비교자 하나로 정렬한다. 같으면 id 오름차순.
    List<CalendarEventSearchResponse.Item> items = new ArrayList<>(events.size());
    for (CalendarEventResponse e : events) {
      Set<Instant> skip = exceptions.getOrDefault(e.id(), Collections.emptySet());
      items.add(toSearchItem(rowById.get(e.id()), now, skip));
    }
    items.sort(
        Comparator.comparing(CalendarEventSearchResponse.Item::past)
            .thenComparing(
                (a, b) ->
                    a.past()
                        ? b.occurrenceStart().compareTo(a.occurrenceStart())
                        : a.occurrenceStart().compareTo(b.occurrenceStart()))
            .thenComparingLong(CalendarEventSearchResponse.Item::id));

    int from = Math.min(offset, items.size());
    int to = Math.min(from + pageSize, items.size());
    String next = to < items.size() ? String.valueOf(to) : null;
    return new CalendarEventSearchResponse(List.copyOf(items.subList(from, to)), next, truncated);
  }

  /** RRULE 이 있는 반복 마스터인가. */
  private static boolean isRecurring(CalendarEventResponse e) {
    return hasRecurrence(e.recurrenceRule());
  }

  /** cursor 문자열 → offset. 없거나 숫자가 아니거나 음수면 0(잘못된 커서가 400 이 아니라 첫 페이지로). */
  private static int parseOffset(String cursor) {
    if (cursor == null) {
      return 0;
    }
    try {
      // int 범위를 넘는 큰 수는 Integer.MAX_VALUE 로 눌러 빈 페이지가 되게 한다(첫 페이지로 되돌아가지 않도록).
      return (int) Math.max(0L, Math.min(Integer.MAX_VALUE, Long.parseLong(cursor.strip())));
    } catch (NumberFormatException e) {
      return 0;
    }
  }

  /** 반복 항목의 정렬 기준 회차 시작과 지난 시리즈 여부. */
  private record SearchOccurrence(OffsetDateTime start, boolean past) {}

  /**
   * 후보 한 줄 → 응답 항목. 반복이면 skip(예외 회차)을 건너뛴 다음 회차를 구하고(없으면 past, 정렬 키는 마지막 회차), 단일이면 endsAt 으로 지난 일정을
   * 판정한다.
   */
  private CalendarEventSearchResponse.Item toSearchItem(
      CalendarEventSearchRow row, OffsetDateTime now, Set<Instant> skip) {
    CalendarEventResponse e = row.event();
    OffsetDateTime occurrenceStart = e.startsAt();
    boolean past;
    if (isRecurring(e)) {
      SearchOccurrence occurrence = recurringSearchOccurrence(e, now, skip);
      past = occurrence.past();
      // 전개기는 UTC 로 돌려주므로 마스터 시작의 오프셋으로 맞춘다(같은 시각, 표시 오프셋만 통일).
      occurrenceStart = occurrence.start().withOffsetSameInstant(e.startsAt().getOffset());
    } else {
      past = !e.endsAt().isAfter(now);
    }
    return new CalendarEventSearchResponse.Item(
        e.id(),
        e.title(),
        e.startsAt(),
        e.endsAt(),
        e.allDay(),
        e.location(),
        e.calendarName(),
        e.effectiveColor(),
        e.recurrenceRule(),
        occurrenceStart,
        past,
        row.matchedField(),
        row.matchedText());
  }

  /**
   * 반복 마스터의 (정렬 기준 회차, 지난 시리즈 여부) — 다음 회차가 있으면 그것(past=false), 없으면 지금 이전 마지막 회차(없으면 마스터 시작)에
   * past=true. 손상된 RRULE 한 건이 검색 전체를 죽이지 않도록 격리(list 와 같은 방어)하고 마스터 시작·지난 일정으로 본다.
   */
  private SearchOccurrence recurringSearchOccurrence(
      CalendarEventResponse e, OffsetDateTime now, Set<Instant> skip) {
    try {
      OffsetDateTime next = nextSearchOccurrence(e, now, skip);
      if (next != null) {
        return new SearchOccurrence(next, false);
      }
      OffsetDateTime last = lastSearchOccurrence(e, now, skip);
      return new SearchOccurrence(last != null ? last : e.startsAt(), true);
    } catch (RuntimeException ex) {
      log.warn(
          "검색 반복 마스터 회차 전개 실패 — 지난 일정 취급. eventId={}, rule={}", e.id(), e.recurrenceRule(), ex);
      return new SearchOccurrence(e.startsAt(), true);
    }
  }

  /**
   * 반복 마스터의 다음 회차(예외 회차 제외) — 없으면 null. 지금 진행 중인 회차도 「다가오는」 것으로 센다(단일 일정이 endsAt &gt; now 면 다가오는 것인
   * 것과 같은 기준)라 일정 길이만큼 앞선 시각부터 전개한다. 비용을 줄이려 먼저 가까운 창(35일)에서 찾고, 없을 때만 2년까지 넓힌다.
   */
  private OffsetDateTime nextSearchOccurrence(
      CalendarEventResponse e, OffsetDateTime now, Set<Instant> skip) {
    Duration duration = Duration.between(e.startsAt(), e.endsAt());
    OffsetDateTime nearEnd = now.plusDays(SEARCH_NEAR_WINDOW_DAYS);
    List<OffsetDateTime> near =
        expandSkipping(e.recurrenceRule(), e.startsAt(), now.minus(duration), nearEnd, skip);
    if (!near.isEmpty()) {
      return near.getFirst();
    }
    List<OffsetDateTime> far =
        expandSkipping(
            e.recurrenceRule(), e.startsAt(), nearEnd, now.plusYears(SEARCH_HORIZON_YEARS), skip);
    return far.isEmpty() ? null : far.getFirst();
  }

  /** 끝난 시리즈의 지금 이전 마지막 회차(예외 회차 제외) — 창은 [max(마스터 시작, now−2년), now). 없으면 null. */
  private OffsetDateTime lastSearchOccurrence(
      CalendarEventResponse e, OffsetDateTime now, Set<Instant> skip) {
    OffsetDateTime horizonStart = now.minusYears(SEARCH_HORIZON_YEARS);
    OffsetDateTime from = e.startsAt().isAfter(horizonStart) ? e.startsAt() : horizonStart;
    if (!from.isBefore(now)) {
      return null;
    }
    List<OffsetDateTime> occurrences =
        expandSkipping(e.recurrenceRule(), e.startsAt(), from, now, skip);
    return occurrences.isEmpty() ? null : occurrences.getLast();
  }

  /** RRULE 을 [from, to) 로 전개하되 취소·옮긴 회차(skip, 원래 시작 Instant)를 뺀다 — 목록 전개(collect)와 검색이 함께 쓴다. */
  private List<OffsetDateTime> expandSkipping(
      String rrule,
      OffsetDateTime masterStart,
      OffsetDateTime from,
      OffsetDateTime to,
      Set<Instant> skip) {
    List<OffsetDateTime> result = new ArrayList<>();
    for (OffsetDateTime s : expander.expand(rrule, masterStart, from, to)) {
      if (!skip.contains(s.toInstant())) {
        result.add(s);
      }
    }
    return result;
  }

  /** 목록 수집 본체 — tagId 가 null 이면 전체, 아니면 그 태그가 붙은 구체 행·반복 마스터만. 시작 시각순 정렬 + 크로스소스 중복 제거까지. */
  private List<CalendarEventResponse> collect(
      long callerId, OffsetDateTime from, OffsetDateTime to, Long tagId) {
    List<CalendarEventResponse> result =
        new ArrayList<>(repo.listByRange(callerId, from, to, tagId));

    List<CalendarEventResponse> masters = repo.listRecurringMasters(callerId, to, tagId);
    if (!masters.isEmpty()) {
      // 마스터별 예외 회차 시각(Instant) 집합 — 문자열이 아닌 epoch-millis 로 비교.
      Map<Long, Set<Instant>> exceptions =
          exceptionRepo.occurrencesByEvent(
              masters.stream().map(CalendarEventResponse::id).toList());
      for (CalendarEventResponse m : masters) {
        // 마스터 1개의 손상된 RRULE 이 전체 조회를 죽이지 않도록 격리(로그 후 스킵). DB 레벨 손상 방어.
        try {
          Set<Instant> skip = exceptions.getOrDefault(m.id(), Collections.emptySet());
          Duration duration = Duration.between(m.startsAt(), m.endsAt());
          for (OffsetDateTime s :
              expandSkipping(m.recurrenceRule(), m.startsAt(), from, to, skip)) {
            result.add(toOccurrence(m, s, duration));
          }
        } catch (RuntimeException e) {
          log.warn("반복 마스터 회차 전개 실패 — 건너뜀. eventId={}, rule={}", m.id(), m.recurrenceRule(), e);
        }
      }
    }

    result.sort(Comparator.comparing(CalendarEventResponse::startsAt));
    dedupeCrossSource(callerId, result);
    return result;
  }

  /**
   * 크로스소스 중복 제거 — 같은 실제 미팅(동일 iCalUId)이 "내 소유 캘린더의 동기화 사본"과 "주최자 캘린더 크로스가시성 초대 사본"으로 두 번 나타나는 것을 조회
   * 시점에 제거한다. 승자=내 소유 사본, 제거=비소유(초대) 사본. 내 소유 사본이 없으면 비소유 사본 중 한 장(주최자 사본 우선)만 남긴다(WP-871). iCalUId
   * 가 없는(순수 로컬) 이벤트는 무영향. 내가 지운 동기화 미팅은 내 사본이 있는 것으로 보아 남의 사본을 모두 지운다(WP-1734). 뷰어별 계산이므로 각 사용자에게
   * 올바른 사본이 남는다. events 리스트를 제자리(in-place)에서 수정한다.
   */
  private void dedupeCrossSource(long callerId, List<CalendarEventResponse> events) {
    // 내 소유 캘린더 id 집합(로컬 + 내 외부 컨테이너)
    Set<Long> ownedCalendarIds = new HashSet<>();
    for (CalendarResponse c : calendarRepo.listByOwner(callerId)) {
      ownedCalendarIds.add(c.id());
    }
    // 1차: iCalUId 별로 내 사본 유무와 남의 사본을 한 번에 모은다. 시작시각은 키에 넣지 않는다(WP-200) — 주최자가 시간을 옮기면 내 사본은 다음 동기화
    // 전까지 옛 시각에 남아 키가 어긋나 같은 미팅이 두 번 보였다. 제거 대상은 남의 사본뿐이라 내 반복 회차가 서로 병합될 일은 없다. iCalUId 는 동기화
    // 일정에만 있고 동기화 일정은 회차별 단일 행(반복 마스터 아님)이다.
    Set<String> ownedUids = new HashSet<>();
    Map<String, List<CalendarEventResponse>> othersByUid = new HashMap<>();
    for (CalendarEventResponse e : events) {
      if (e.iCalUid() == null) {
        continue;
      }
      if (ownedCalendarIds.contains(e.calendarId())) {
        ownedUids.add(e.iCalUid());
      } else {
        othersByUid.computeIfAbsent(e.iCalUid(), k -> new ArrayList<>()).add(e);
      }
    }
    // 1.5차(WP-1734): 내가 지운 동기화 미팅도 「내 사본이 있는」 미팅으로 본다. 지우면 내 사본 행이 없어져 아래 3차가 남의 사본을 한 장 보였다 —
    // 주최자로 지운 회차는 동료 계정이 동기화될 때까지(~10분), 참석자로 지운 미팅은 주최자 Outlook 에 남는 한 계속. 남의 사본이 있는 iCalUID 만
    // 한 번에 조회한다(목록당 한 쿼리). 다시 초대받아 내 사본이 동기화되면 그 사본은 내 소유라 아래에서 지워지지 않으므로 기억을 지울 필요가 없다.
    if (!othersByUid.isEmpty()) {
      ownedUids.addAll(deletedMeetingRepo.deletedAmong(callerId, othersByUid.keySet()));
    }
    // 2차: 내 사본이 있는(또는 내가 지운) 미팅은 남의 사본을 모두 지운다 — 남길 사본 후보에서 뺀다.
    othersByUid.keySet().removeAll(ownedUids);
    // 3차(WP-871): 내 사본이 없는 미팅은 남의 사본을 한 장만 남긴다. 동기화는 참석자 메일을 우리 사용자와 짝지어 사본마다 나를 참석자로 붙이므로,
    // Outlook 을 연동한 동료가 n 명이면 같은 미팅이 n 장 보였다(연동 없는 사용자에게 특히). 남길 사본: 주최자 달력의 사본(참석자·응답이 가장 정확하다)
    // → 없으면 id 가 가장 작은 사본. 새로고침해도 같은 사본이 남도록 결정적으로 고른다. 주최자 조회는 사본이 2장 이상인 미팅이 있을 때만 DB 를 읽는다.
    Set<Long> organizerCopyIds =
        attendeeRepo.organizerOwnedEventIds(
            othersByUid.values().stream()
                .filter(copies -> copies.size() > 1)
                .flatMap(List::stream)
                .map(CalendarEventResponse::id)
                .toList());
    Comparator<CalendarEventResponse> preferred =
        Comparator.comparing((CalendarEventResponse e) -> !organizerCopyIds.contains(e.id()))
            .thenComparingLong(CalendarEventResponse::id);
    Map<String, CalendarEventResponse> kept = new HashMap<>();
    othersByUid.forEach((uid, copies) -> kept.put(uid, Collections.min(copies, preferred)));
    // 남의 사본은 그 미팅의 남길 사본만 산다 — 내 사본이 있는 미팅은 kept 에 없어(null) 모두 지워진다.
    events.removeIf(
        e ->
            e.iCalUid() != null
                && !ownedCalendarIds.contains(e.calendarId())
                && kept.get(e.iCalUid()) != e);
  }

  /**
   * 마스터 + 회차 시작시각 → 가상 회차 응답. id 는 마스터 id 를 그대로 쓰고 masterEventId/occurrenceDate 로 회차를 식별한다. 참석자
   * 정보(attendeeCount/myRsvpStatus/attendees)는 enrich 단계에서 채워지므로 기본값(0/null/null) 설정.
   */
  private static CalendarEventResponse toOccurrence(
      CalendarEventResponse m, OffsetDateTime s, Duration duration) {
    return new CalendarEventResponse(
        m.id(),
        m.title(),
        m.description(),
        s,
        s.plus(duration),
        m.allDay(),
        m.location(),
        m.color(),
        m.calendarId(),
        m.calendarName(),
        m.effectiveColor(),
        m.reminderMinutes(),
        m.recurrenceRule(),
        m.id(),
        s.toString(),
        m.createdAt(),
        m.updatedAt(),
        0, // attendeeCount — enrichForList 에서 채워짐
        null, // myRsvpStatus — enrichForList 에서 채워짐
        null, // attendees — list 경량 응답이므로 null
        m.external(), // external — 마스터 값을 따른다(반복 앱 일정은 false, WP-2983)
        null, // myRole — list 에서는 미사용
        m.iCalUid(), // iCalUid — 마스터에서 복사(반복 회차)
        null, // onlineMeeting — 목록 응답에서는 판정하지 않는다(단건 get 에서만)
        m.tags(), // tags — 마스터 것을 따른다(applyTags 가 마스터 키로 다시 채움)
        m.tagsEditable(),
        m.outlookTagScope(),
        null, // note — list/get 가 노트 카드를 따로 채운다(WP-1701)
        m.showAs()); // showAs — 마스터 것을 따른다(WP-2928)
  }

  /**
   * 일정 수정 — 외부 동기화 일정이면 Graph PATCH(필드 수정만) 후 로컬 반영, 그 외 기존 로컬 로직(반복 scope 포함).
   *
   * <p>비-@Transactional 오케스트레이터: resolve(tx) → Graph HTTP(tx 밖) → persist(tx). create 와 동일한 3단계로
   * HTTP 를 어떤 tx 안에서도 호출하지 않는다(#232 커넥션 점유, #492 GUC 부재 회피). Graph 실패는 persist 진입 전에 던져지므로 로컬 행이
   * 변경되지 않는다. 외부 일정은 단일(recurrence_rule=null)이므로 scope 분기는 로컬 경로에서만 의미. 외부 일정에 반복 전환·캘린더 이동은 미지원(둘
   * 다 422 로 명시 차단 — 조용한 무시 아님).
   */
  public CalendarEventResponse update(
      long callerId,
      long id,
      CalendarEventRequest req,
      EditScope scope,
      OffsetDateTime occurrenceDate) {
    return update(callerId, id, req, scope, occurrenceDate, null);
  }

  /**
   * 일정 수정 — expectedUpdatedAt(WP-1920)이 있으면 화면이 본 뒤 바뀐 일정은 409 로 막는다. null 이면 검사하지 않는다(AI·MCP 경로).
   * 외부 일정은 Graph PATCH 전(checkUpdatable)에, 로컬 일정은 FOR UPDATE 잠금 아래(doUpdateLocal)에서 한 번만 본다.
   */
  public CalendarEventResponse update(
      long callerId,
      long id,
      CalendarEventRequest req,
      EditScope scope,
      OffsetDateTime occurrenceDate,
      OffsetDateTime expectedUpdatedAt) {
    // ① resolve — 사전검증과 같은 술어(checkUpdatable: RRULE·색·owner(404)·RO(409)·회차 식별자·이동 대상 캘린더·외부
    // 일정 제약)를 돌리고 외부 쓰기 컨텍스트를 얻는다. 검증은 RLS 읽기를 포함하므로 반드시 tx 안에서 수행한다(#492).
    // 호출자(AI·채팅 confirm)의 바깥 tx 는 txTemplate 에 들어가기 전에 본다 — 안에서는 늘 열려 있다.
    // 바깥 tx 안에서는 Graph 를 부를 수 없어 고아 편집은 로컬 수정, Outlook 캘린더로의 이동은 거절한다(WP-2155).
    boolean ambientTx = TransactionSynchronizationManager.isActualTransactionActive();
    ExternalWriteCtx ctx =
        txTemplate.execute(
            s ->
                checkUpdatable(
                    callerId, id, req, scope, occurrenceDate, expectedUpdatedAt, ambientTx));

    if (ctx.external()) {
      // ② 외부 쓰기 → Graph HTTP (tx 밖). 가드: 호출자 ambient tx(AI·채팅 confirm) 안이면 REQUIRED txTemplate 이 그
      // tx 에
      // 합류해 아래 Graph HTTP 가 tx 안에서 실행된다("HTTP 는 어떤 tx 안에서도 금지" 위반). 정식 수정은 후속 #548 — 그때까지 차단.
      if (TransactionSynchronizationManager.isActualTransactionActive()) {
        throw new ExternalCalendarWriteInTransactionException();
      }
      // 반복 전환·캘린더 이동 차단은 checkUpdatable 이 이미 수행했다(#842 — 사전검증과 공유).
      // update 는 참석자 변경 미지원 — attendees=null 로 Graph PATCH 에서 생략.
      transportFor(ctx.account().provider())
          .updateEvent(
              callerId,
              ctx.account(),
              ctx.externalId(),
              // 설명을 실제로 바꾼 때만 본문을 보낸다(저장된 설명과 같으면 Outlook 본문 보존)
              toGraphWrite(
                  req,
                  null,
                  descriptionChanged(ctx.storedDescription(), req.description())
                      ? req.description()
                      : null));
      // ③ 로컬 반영 — 필드만 갱신(캘린더 이동 없음). 동기화 컨테이너 유지. 최종 get() 도 tx 안.
      CalendarEventResponse updatedExternal =
          txTemplate.execute(
              s -> {
                List<Long> beforeAttendees = internalAttendeeIds(id);
                CalendarEventResponse before =
                    repo.findById(callerId, id)
                        .orElseThrow(() -> new CalendarEventNotFoundException(id));
                repo.update(id, req);
                // 외부 동기화 일정은 항상 단일(반복 미지원, 위에서 차단) — 시작시각 변경 여부만 보면 됨.
                boolean scheduleChanged = !before.startsAt().equals(req.startsAt());
                // 외부 일정은 늘 단일이다 — 요청의 규칙 자리("" 또는 null)는 보지 않는다(WP-3351).
                applyReminder(id, req.reminderMinutes(), req.startsAt(), null, scheduleChanged);
                // 내부 참석자에게 변경 알림(WP-712). 응답은 되돌리지 않는다 — 외부 일정의 응답은 동기화가 원본(Graph)에서 다시 덮어쓴다.
                noticeIfRescheduled(
                    callerId,
                    id,
                    timeChanged(before.startsAt(), before.endsAt(), before.allDay(), null, req),
                    locationChanged(before.location(), req.location()),
                    false);
                publishEventChanged(
                    ResourceChangedEvent.OP_UPDATED,
                    id,
                    repo.findOwnerId(id).orElse(callerId),
                    beforeAttendees,
                    callerId);
                return get(callerId, id);
              });
      // ④ 태그(WP-801) — 일정을 고친 뒤 Outlook 범주로 써 넣는다(tx 밖). 외부 일정은 단일이라 범위와 상관없이 이 일정이다.
      return req.tagIds() == null
          ? updatedExternal
          : applyOutlookTags(callerId, id, req.tagIds(), req.baseTagIds());
    }

    if (ctx.conversion() != null) {
      return convertLocalToExternal(
          callerId, id, req, scope, occurrenceDate, expectedUpdatedAt, ctx.conversion());
    }

    return txTemplate.execute(
        s -> {
          List<Long> beforeAttendees = internalAttendeeIds(id);
          CalendarEventResponse updated =
              doUpdateLocal(callerId, id, req, scope, occurrenceDate, expectedUpdatedAt);
          // THIS/THIS_AND_FOLLOWING 은 새 행(id)이 생길 수 있으나 ids 는 원본 id — 프론트가 ['calendar'] 전체를 무효화한다.
          publishEventChanged(
              ResourceChangedEvent.OP_UPDATED,
              id,
              repo.findOwnerId(id).orElse(callerId),
              beforeAttendees,
              callerId);
          return updated;
        });
  }

  /**
   * 로컬 일정을 Outlook 쓰기 캘린더 일정으로 전환한다(WP-2155) — 이동 수정과 고아 일정 자가 치유가 같이 쓴다. Graph 에 먼저 만들고(tx 밖) 성공한
   * 뒤에만 로컬 필드 갱신·캘린더 이동·external_id 연결을 한 tx 로 한다 — Graph 가 실패하면 로컬은 그대로라 같은 요청을 다시 보내도 안전하다. 태그는
   * Graph 연결 뒤 tx 밖에서 Outlook 범주로 써 넣는다(실패해도 일정은 이미 Outlook 에 있어 로그만 남긴다 — 다시 저장하면 중복 생성되므로).
   */
  private CalendarEventResponse convertLocalToExternal(
      long callerId,
      long id,
      CalendarEventRequest req,
      EditScope scope,
      OffsetDateTime occurrenceDate,
      OffsetDateTime expectedUpdatedAt,
      ExternalConversion conv) {
    // 가드: 호출자 ambient tx 안이면 아래 Graph HTTP 가 tx 안에서 실행된다 — 기존 외부 쓰기 경로와 같이 차단한다.
    if (TransactionSynchronizationManager.isActualTransactionActive()) {
      throw new ExternalCalendarWriteInTransactionException();
    }
    CalendarTransport transport = transportFor(conv.account().provider());
    // WP-2928: 요청이 표시 형식을 안 보냈으면(AI/MCP·일반 수정) 로컬 일정의 현재 값을 Outlook 에 만든다 — 안 그러면 Graph 가
    // 기본 busy 로 만들고 다음 동기화가 로컬 값을 그 busy 로 덮는다. 현재 값은 사전검증(tx 안)에서 읽어 conv 에 실어 둔 것이라
    // 여기서 tx 를 다시 열지 않는다.
    CalendarEventRequest graphReq = req.withShowAsIfAbsent(conv.showAs());
    String externalId =
        transport.createEvent(
            callerId, conv.account(), conv.externalCalendarId(), toGraphWrite(graphReq, null));
    // 전환 뒤 Outlook 범주로 붙일 태그와 함께 돌려받는다 — 태그는 잠금 아래에서만 확정된다(WP-3527).
    record Linked(CalendarEventResponse event, List<Long> tagIds) {}
    Linked linked;
    try {
      linked =
          txTemplate.execute(
              s -> {
                // 행을 잠근 뒤 external_id 를 다시 본다(WP-2155) — 사전검증 뒤 같은 일정이 이미 연결됐으면
                // (동시 저장·버전 없는 AI/MCP 재요청) 덮어쓰면 앞서 만든 Outlook 일정이 고아가 된다. 409 로 끝내고
                // 방금 만든 쪽은 아래에서 지운다. 전환 대상은 override 가 아닌 단일 일정이라 자기 행만 잠근다
                // (lockSeriesFor 와 같은 순서). 대상 캘린더는 일정 행보다 먼저 잠근다 — 캘린더 → 일정 행이 삭제와 같은 순서다(WP-2821).
                // 잠그는 캘린더는 아래 doUpdateLocal 이 잠글 것과 같다(요청이 지정한 캘린더) — 그쪽은 이미 쥔 잠금이라 기다리지 않는다.
                // WP-2897: 잠금 순서 advisory → 캘린더 → 일정 행 — CalendarTagRepository.lockAppTags 참고.
                tagService.lockAppTagsBeforeEventLock(callerId, id);
                if (req.calendarId() != null) {
                  calendarService.lockCalendarForEventWrite(callerId, req.calendarId());
                }
                repo.lockForUpdate(id);
                var ref =
                    repo.findExternalRef(id)
                        .orElseThrow(() -> new CalendarEventNotFoundException(id));
                if (ref.eventExternalId() != null) throw new CalendarEventConflictException();
                // 규칙을 안 보낸 전환은 단일 일정일 때만 여기까지 온다(WP-3351). 그사이 반복으로 바뀌었으면 아래에서 그 규칙을 이어받아
                // 반복 일정이 Outlook 의 단일 일정에 연결되므로 409 로 끝낸다.
                if (req.recurrenceRule() == null
                    && repo.findById(callerId, id)
                        .map(e -> hasRecurrence(e.recurrenceRule()))
                        .orElse(false)) {
                  throw new CalendarEventConflictException();
                }
                // Graph 에 만드는 동안 다른 곳에서 더하거나 뺀 태그까지 반영한다(WP-3527) — 사전검증 때 읽은 태그를 쓰면 그 변경이 사라진다.
                List<Long> tagIds =
                    tagService.appTagIdsAfter(callerId, id, req.tagIds(), req.baseTagIds());
                // 공유 캘린더에는 범주를 못 써 그사이 붙은 태그를 옮길 수 없다 — 잃지 않게 409 로 끝낸다(다시 저장하면 사전검증이 가른다).
                if (!tagIds.isEmpty() && !conv.ownMailbox()) {
                  throw new CalendarEventConflictException(
                      "저장하는 사이 이 일정에 태그가 붙었습니다. 공유·위임받은 Outlook 캘린더에는 태그를 붙일 수 없으니, 태그를 떼고 다시 저장해 주세요.");
                }
                List<Long> beforeAttendees = internalAttendeeIds(id);
                // 태그는 연결 뒤 Outlook 범주로 쓰므로 여기서는 뺀다(앱 태그로 붙지 않게).
                doUpdateLocal(
                    callerId, id, req.withoutTags(), scope, occurrenceDate, expectedUpdatedAt);
                repo.linkExternalEvent(id, conv.calendarId(), externalId);
                // 내 앱 태그(APP 연결)는 뗀다(WP-2155) — 연결된 일정의 태그 편집은 OUTLOOK 연결만 보므로 남겨 두면 다시는 뗄 수 없다. 붙어
                // 있어야 할 태그는 위에서 읽은 tagIds 로 아래에서 Outlook 범주로 다시 붙인다.
                tagService.replaceAppTags(callerId, id, List.of());
                publishEventChanged(
                    ResourceChangedEvent.OP_UPDATED,
                    id,
                    repo.findOwnerId(id).orElse(callerId),
                    beforeAttendees,
                    callerId);
                return new Linked(get(callerId, id), tagIds);
              });
    } catch (RuntimeException e) {
      // 연결 tx 가 실패하면(잠금 뒤 버전 충돌·동시 삭제·이미 연결됨·동기화가 먼저 들인 같은 id) 방금 만든 Outlook 일정은 어디에도 이어지지 않아
      // 다음 동기화에서 중복으로 들어오고 다시 시도할 때마다 늘어난다(WP-2155). 지우기는 최선을 다할 뿐 — 실패해도 원래 오류를 돌려준다.
      try {
        transport.deleteEvent(callerId, conv.account(), externalId);
      } catch (RuntimeException deleteFailure) {
        log.warn(
            "전환 실패 뒤 Outlook 일정 되돌리기 실패 — 중복이 남을 수 있다. eventId={} externalId={}",
            id,
            externalId,
            deleteFailure);
      }
      throw e;
    }
    // 태그(WP-2155) — 범주는 내 사서함 달력에만 써 넣을 수 있고(공유 캘린더에 태그가 있으면 위에서 409), 써 넣을 태그가 있을 때만 부른다.
    if (linked.tagIds().isEmpty()) return linked.event();
    try {
      // 방금 연결돼 붙은 태그가 없으므로 더하기만 한다(base = 빈 목록, WP-3527) — 전체 교체면 연결 직후 다른 곳에서 붙인 태그를 뗀다.
      return applyOutlookTags(callerId, id, linked.tagIds(), List.of());
    } catch (RuntimeException e) {
      // 일정은 이미 Outlook 에 만들어져 연결됐다 — 어떤 태그 오류든(쓰기 실패·자격 증명·계정 판정 409 등) 저장 실패로 돌려주면 사용자가 다시
      // 저장하게 되므로 로그만 남기고 전환된 일정을 돌려준다(WP-2155).
      log.warn("전환된 M365 일정의 Outlook 범주 써 넣기 실패 — 태그 없이 둔다. eventId={}", id, e);
      return txTemplate.execute(s -> get(callerId, id));
    }
  }

  /**
   * update 의 로컬 경로 — 기존 update 본문(반복 scope 분기 포함). txTemplate 안에서만 호출.
   *
   * <p>requireOwner/requireWritableEvent 는 resolve 단계의 checkUpdatable 에서 이미 통과했으므로 재검증하지 않는다. 회차
   * 식별자만은 원본 행을 잠근 뒤 다시 본다 — 같은 회차를 동시에 나누면 둘 다 사전검증을 통과해 꼬리 시리즈가 두 벌 생겼다(WP-761).
   */
  private CalendarEventResponse doUpdateLocal(
      long callerId,
      long id,
      CalendarEventRequest req,
      EditScope scope,
      OffsetDateTime occurrenceDate,
      OffsetDateTime expectedUpdatedAt) {
    // WP-2897: 잠금 순서 advisory → 캘린더 → 일정 행 — CalendarTagRepository.lockAppTags 참고.
    // 잠금 전에는 범위 분기를 알 수 없어 THIS_AND_FOLLOWING 에서도 미리 잡는다(내 일정·내 태그 단위 락이라 해가 없다).
    if (req.tagIds() != null) tagService.lockAppTagsBeforeEventLock(callerId, id);
    // WP-2821: 잠금 순서는 캘린더 삭제와 같게 캘린더 → 일정 행이다(삭제는 캘린더 FOR UPDATE 뒤 소속 일정 행을 잠근다). 일정 행을 먼저 잠그고
    // 아래 resolveCalendarId 에서 캘린더를 잠그면 삭제와 서로 역순으로 기다려 교착(40P01)이 난다. 그래서 행 잠금 전에 캘린더를 먼저 잡는다.
    Long preLockedCalendarId = lockCalendarBeforeEventRow(callerId, id, req, scope);
    CalendarEventResponse target =
        lockAndRecheckOccurrence(
                callerId,
                id,
                scope,
                occurrenceDate,
                isMovingShiftRequest(scope, occurrenceDate, req))
            .target();
    requirePreLockedCalendar(req, scope, target, preLockedCalendarId);
    // 잠근 대상 행을 기준으로 「규칙 안 보냄」·「반복 끄기」를 푼다(WP-3351) — 이 아래 effective 의 null 은 「반복 없음」이다.
    CalendarEventRequest effective = withResolvedRecurrence(req, target, scope, occurrenceDate);
    // 로컬 일정의 버전 비교는 여기 한 곳뿐이다 — 잠금 아래에서 보므로 거의 동시에 들어온 두 저장 중 뒤의 것은 앞 저장이 올린
    // updatedAt 을 읽고 막힌다(WP-1920).
    requireVersion(callerId, target, occurrenceDate, expectedUpdatedAt);

    // 단일 일정 또는 ALL → 마스터 행 전체 교체(RRULE 포함). 기존 예외는 유지(v1b 한계).
    if (target.recurrenceRule() == null || scope == EditScope.ALL) {
      if (req.calendarId() != null) {
        long resolved = resolveCalendarId(callerId, req.calendarId());
        repo.moveSingleEventToCalendar(id, resolved);
      }
      // 「전체 일정」은 대상 회차를 옮긴 만큼만 시리즈 전체를 밀어 재기준하지 않는다(WP-1915).
      // 반복 끄기·occurrenceDate 없는 ALL 은 이동량 재조립 대상이 아니다 — 조건이 없으면
      // delta 0 이어도 마스터 기준일로 재조립돼 편집한 회차가 아니라 시리즈 첫 회차로 일정이 끌려간다.
      // 판정은 풀기 전 요청(req)으로 한다 — 푼 뒤에는 「끄기」와 「안 보냄」이 갈리지 않는다(WP-3351).
      boolean shifted = isShiftedAllScope(target, req, scope, occurrenceDate);
      CalendarEventRequest writeReq =
          shifted ? shiftAllScope(target, effective, occurrenceDate) : effective;
      repo.update(id, writeReq);
      // 마스터와 같은 tx 안에서 — 부분 적용을 남기지 않는다(옮기는 대상·이유는 shiftOccurrenceArtifacts javadoc).
      if (shifted) {
        shiftOccurrenceArtifacts(callerId, id, Duration.between(occurrenceDate, req.startsAt()));
      }
      boolean scheduleChanged =
          !target.startsAt().equals(writeReq.startsAt())
              || !Objects.equals(target.recurrenceRule(), writeReq.recurrenceRule());
      applyReminder(
          id,
          writeReq.reminderMinutes(),
          writeReq.startsAt(),
          writeReq.recurrenceRule(),
          scheduleChanged);
      noticeIfRescheduled(
          callerId,
          id,
          timeChanged(
              target.startsAt(),
              target.endsAt(),
              target.allDay(),
              target.recurrenceRule(),
              writeReq),
          locationChanged(target.location(), writeReq.location()),
          true);
      // 태그(WP-801) — 이 일정(고친 회차면 그 시리즈 마스터)에
      applyAppTags(callerId, id, writeReq);
      return get(callerId, id);
    }

    if (scope == EditScope.THIS) {
      return updateThisOccurrence(callerId, id, effective, occurrenceDate);
    }
    return updateFollowing(callerId, target, effective, occurrenceDate);
  }

  /**
   * 외부 쓰기 컨텍스트 — update/delete resolve 산출물. currentCalendarId 는 이동 차단 비교용, storedDescription 은 수정 때
   * 설명 변경 판정용(update 경로에서만 채운다).
   */
  private record ExternalWriteCtx(
      boolean external,
      EmailAccountResponse account,
      String externalId,
      Long currentCalendarId,
      String storedDescription,
      ExternalConversion conversion) {

    /** 외부 일정이 아니거나 연동이 끊긴 로컬 컨텍스트. */
    static ExternalWriteCtx local(Long currentCalendarId) {
      return new ExternalWriteCtx(false, null, null, currentCalendarId, null, null);
    }

    /** 외부 동기화 일정 컨텍스트. */
    static ExternalWriteCtx synced(
        EmailAccountResponse account,
        String externalId,
        Long currentCalendarId,
        String storedDescription) {
      return new ExternalWriteCtx(
          true, account, externalId, currentCalendarId, storedDescription, null);
    }

    /**
     * 로컬 일정을 외부 쓰기 캘린더로 옮기는 전환 컨텍스트(WP-2155). external 은 false 그대로 — 아직 외부 일정이 아니다(Graph 생성은 실행
     * 단계에서 conversion 을 보고 한다).
     */
    static ExternalWriteCtx converting(Long currentCalendarId, ExternalConversion conversion) {
      return new ExternalWriteCtx(false, null, null, currentCalendarId, null, conversion);
    }
  }

  /**
   * 로컬→외부 전환 대상(WP-2155) — 옮겨 갈 외부 쓰기 캘린더와 그 계정·Graph 캘린더 id, 그리고 tx 안에서 정해 둔 내 사서함 여부와 로컬 일정의 현재
   * 표시 형식(WP-2928). 앞의 셋은 resolveConversionTarget 이, 뒤의 둘은 convertingCtx 가 채운다. 옮겨 붙일 태그는 싣지 않는다 —
   * Graph 호출 사이에 바뀔 수 있어 연결 tx 가 다시 읽는다(WP-3527).
   */
  private record ExternalConversion(
      long calendarId,
      EmailAccountResponse account,
      String externalCalendarId,
      boolean ownMailbox,
      String showAs) {

    /** 대상만 정한 상태 — 내 사서함 여부·표시 형식 판정 전. */
    ExternalConversion(long calendarId, EmailAccountResponse account, String externalCalendarId) {
      this(calendarId, account, externalCalendarId, false, null);
    }

    /**
     * 내 사서함 여부·로컬 일정의 현재 표시 형식을 실은 사본(WP-2155·WP-2928). showAs 는 요청이 값을 안 보냈을 때 Outlook 에 만들 값이다.
     */
    ExternalConversion withCurrent(boolean ownMailbox, String showAs) {
      return new ExternalConversion(calendarId, account, externalCalendarId, ownMailbox, showAs);
    }
  }

  /** 설명 변경 여부 — null 과 공백은 같은 「없음」으로 본다(웹 폼이 빈 설명을 null/빈 문자열 어느 쪽으로 보내도 변경으로 오인하지 않게). */
  private static boolean descriptionChanged(String stored, String requested) {
    String a = stored == null || stored.isBlank() ? null : stored;
    String b = requested == null || requested.isBlank() ? null : requested;
    return !java.util.Objects.equals(a, b);
  }

  /**
   * THIS 수정 — 회차를 대체할 독립 일정(RRULE=null, owner=마스터 owner)을 만들고 예외 행에 오버라이드로 연결한다. 이미 오버라이드가 있으면 중복
   * 생성 대신 그 일정을 갱신한다(고아 방지). 리마인더는 create 와 동일 경로로 부여. 신규 생성된 오버라이드에는 마스터의 참석자를 복사한다.
   */
  private CalendarEventResponse updateThisOccurrence(
      long callerId, long masterId, CalendarEventRequest req, OffsetDateTime occurrenceDate) {
    CalendarEventRequest overrideReq = withoutRecurrence(req);
    // 마스터의 calendarId 상속: req 에 지정 없으면 마스터 것, 지정 있으면 resolve 검증 후 사용.
    CalendarEventResponse master =
        repo.findById(callerId, masterId)
            .orElseThrow(() -> new CalendarEventNotFoundException(masterId));
    long calId =
        resolveCalendarId(
            callerId, req.calendarId() != null ? req.calendarId() : master.calendarId());
    // 신규 생성 여부 추적 — 기존 오버라이드 갱신 시에는 참석자를 재복사하지 않는다(이미 보유).
    boolean[] isNew = {false};
    // 기존 오버라이드 재편집 시 시작시각 변경 여부 판단용(리마인더 재계산 필요성 — #705).
    OffsetDateTime[] prevStartsAt = {null};
    // 변경 전 회차 — 기존 오버라이드가 있으면 그 일정, 없으면 마스터의 그 회차(WP-712 알림 판단용).
    CalendarEventResponse[] prevOverride = {null};
    long overrideId =
        exceptionRepo
            .findOverrideEventId(masterId, occurrenceDate)
            .map(
                existing -> {
                  prevOverride[0] =
                      repo.findById(callerId, existing)
                          .orElseThrow(() -> new CalendarEventNotFoundException(existing));
                  prevStartsAt[0] = prevOverride[0].startsAt();
                  repo.moveSingleEventToCalendar(existing, calId);
                  repo.update(existing, overrideReq);
                  return existing;
                })
            .orElseGet(
                () -> {
                  isNew[0] = true;
                  // 표시 형식(WP-2928) — 요청에 없으면 마스터의 것을 이어 받는다(제목만 고친 회차가 busy 로 바뀌지 않게).
                  return repo.insert(
                      callerId, calId, overrideReq.withShowAsIfAbsent(master.showAs()));
                });
    // override 는 항상 단일 일정(recurrenceRule=null) — 신규거나 시작시각이 바뀐 경우만 재계산.
    boolean scheduleChanged = isNew[0] || !Objects.equals(prevStartsAt[0], overrideReq.startsAt());
    applyReminder(
        overrideId,
        req.reminderMinutes(),
        overrideReq.startsAt(),
        overrideReq.recurrenceRule(),
        scheduleChanged);
    exceptionRepo.upsertOverride(masterId, occurrenceDate, overrideId);
    // 신규 오버라이드 행에만 마스터의 참석자(ORGANIZER 포함)를 복제. role/rsvp_status/invited_by 보존.
    if (isNew[0]) {
      copyAttendees(masterId, overrideId);
    }
    // 이 회차만의 변경 알림·응답 초기화(WP-712) — 오버라이드(이 회차)에만 적용하고 시리즈의 다른 회차 응답은 그대로 둔다.
    CalendarEventResponse prev = prevOverride[0];
    boolean timeChanged =
        prev != null
            ? timeChanged(prev.startsAt(), prev.endsAt(), prev.allDay(), null, overrideReq)
            : timeChanged(
                occurrenceDate,
                occurrenceDate.plus(Duration.between(master.startsAt(), master.endsAt())),
                master.allDay(),
                null,
                overrideReq);
    boolean locationChanged =
        locationChanged(prev != null ? prev.location() : master.location(), overrideReq.location());
    noticeIfRescheduled(callerId, overrideId, timeChanged, locationChanged, true);
    // 태그(WP-801) — 태그는 시리즈 단위라 「이 일정만」이어도 시리즈 마스터에 붙는다(회차는 마스터 태그를 따른다).
    applyAppTags(callerId, masterId, req);
    return get(callerId, overrideId);
  }

  /**
   * THIS_AND_FOLLOWING 수정 — 시리즈를 occurrenceDate 직전(UNTIL=occ-1s)에서 자르고, occurrenceDate 부터 시작하는 새
   * 마스터를 req(변경된 RRULE 포함)로 생성한다. 잘린 구간의 예외 행과 그 오버라이드 별도 일정까지 제거해 새 마스터 재전개와의 중복(고아 ghost)을 막는다.
   * 분할된 새 마스터에는 기존 마스터의 참석자(ORGANIZER 포함)를 복제한다. 반환은 새 마스터.
   */
  private CalendarEventResponse updateFollowing(
      long callerId,
      CalendarEventResponse master,
      CalendarEventRequest req,
      OffsetDateTime occurrenceDate) {
    // 변경 판단(WP-712)은 남은 횟수로 고치기 전의 요청으로 한다 — 수정 창은 시리즈 전체 횟수를 그대로 보내므로 고친 뒤와 비교하면 늘 반복이 바뀐 것으로 보인다.
    boolean timeChanged =
        timeChanged(
            occurrenceDate,
            occurrenceDate.plus(Duration.between(master.startsAt(), master.endsAt())),
            master.allDay(),
            master.recurrenceRule(),
            req);
    boolean locationChanged = locationChanged(master.location(), req.location());
    req = withRemainingCount(master, req, occurrenceDate);
    String truncated =
        RecurrenceExpander.withUntil(master.recurrenceRule(), occurrenceDate.minusSeconds(1));
    repo.updateRecurrenceRule(master.id(), truncated);
    // 새 마스터: req.calendarId 지정 시 검증, 없으면 기존 마스터의 캘린더 상속.
    long calId =
        resolveCalendarId(
            callerId, req.calendarId() != null ? req.calendarId() : master.calendarId());
    // 표시 형식(WP-2928) — 요청에 없으면 잘려 나가는 마스터의 것을 새 시리즈가 이어 받는다.
    long newMasterId = repo.insert(callerId, calId, req.withShowAsIfAbsent(master.showAs()));
    applyReminder(newMasterId, req.reminderMinutes(), req.startsAt(), req.recurrenceRule(), true);
    truncateExceptionsFrom(master.id(), occurrenceDate);
    // 기존 마스터의 참석자(ORGANIZER 포함)를 새 마스터에 복제. role/rsvp_status/invited_by 보존.
    copyAttendees(master.id(), newMasterId);
    // 태그도 새 시리즈로 잇는다(WP-714) — 안 그러면 이 회차부터 모든 사람의 태그가 빠진다. 옛 시리즈가 지워져도 복사본은 남는다.
    tagService.copyTags(master.id(), newMasterId);
    // 요청에 실린 내 태그(WP-801)는 새 시리즈에만 — 잘린 앞 회차(옛 시리즈)는 옛 태그를 지킨다. 복사한 다른 사람 태그는 그대로다.
    applyAppTags(callerId, newMasterId, req);
    // 첫 회차부터 고쳤으면 옛 시리즈는 회차가 0개 — 빈 원본이 남지 않게 지운다(WP-663). 참석자는 위에서 이미 복제했다.
    if (noOccurrenceBefore(master, occurrenceDate)) deleteSeries(master.id());
    // 이후 회차(새 시리즈)에만 변경 알림·응답 초기화(WP-712) — 잘린 앞 회차의 응답은 그대로 둔다.
    noticeIfRescheduled(callerId, newMasterId, timeChanged, locationChanged, true);
    return get(callerId, newMasterId);
  }

  /** occurrenceDate 앞에 시리즈 회차가 하나도 없는가 — 첫 회차에서 자르면 원래 시리즈는 빈 껍데기가 된다(WP-663). */
  private boolean noOccurrenceBefore(CalendarEventResponse master, OffsetDateTime occurrenceDate) {
    return expander
        .expand(master.recurrenceRule(), master.startsAt(), master.startsAt(), occurrenceDate)
        .isEmpty();
  }

  /** 마스터와 그 오버라이드 일정까지 삭제 — 오버라이드는 FK 가 master→exception 방향이라 cascade 되지 않아 먼저 수집해 직접 지운다. */
  private void deleteSeries(long masterId) {
    List<Long> overrides = exceptionRepo.overrideEventIds(masterId);
    repo.delete(masterId);
    repo.deleteAllById(overrides);
  }

  /**
   * 횟수(COUNT)로 끝나는 시리즈를 「이후 모든 일정」으로 나눌 때 새 시리즈의 COUNT 를 남은 횟수로 바꾼다(WP-662).
   *
   * <p>수정 창은 원래 시리즈의 COUNT(전체 횟수)를 그대로 보여 주고 보내므로, 요청의 COUNT 는 시리즈 전체 횟수다. 그대로 새 시리즈에 쓰면 처음부터 다시 세어
   * 4회가 6회로 늘었다. 앞에서 지난 회차 수(취소된 회차도 RFC5545 상 횟수에 든다)를 빼고, 남는 회차가 없으면 400 으로 거절한다. 원래 시리즈에 COUNT 가
   * 없거나(무한·UNTIL) 요청에 COUNT 가 없으면 요청 그대로 둔다 — 그때의 COUNT 는 새 시리즈만의 횟수다.
   */
  private CalendarEventRequest withRemainingCount(
      CalendarEventResponse master, CalendarEventRequest req, OffsetDateTime occurrenceDate) {
    Integer total = RecurrenceExpander.countOf(req.recurrenceRule());
    if (total == null || RecurrenceExpander.countOf(master.recurrenceRule()) == null) return req;
    int before =
        expander
            .expand(master.recurrenceRule(), master.startsAt(), master.startsAt(), occurrenceDate)
            .size();
    int remaining = total - before;
    if (remaining < 1) {
      throw new IllegalArgumentException(
          "반복 횟수 "
              + total
              + "회는 이 회차 앞에서 끝납니다 — 이 회차부터 남길 횟수가 있도록 "
              + (before + 1)
              + "회 이상으로 정하세요");
    }
    return req.withRecurrenceRule(RecurrenceExpander.withCount(req.recurrenceRule(), remaining));
  }

  /**
   * occurrenceDate 이후 예외 행 + 그 오버라이드 별도 일정 정리(FOLLOWING 수정/삭제 공용). 예외 행만 지우면 오버라이드 일정이 고아로 남아 새 회차와
   * 중복 표시되므로, 잘려나가는 오버라이드 id 를 먼저 수집해 함께 삭제한다.
   */
  private void truncateExceptionsFrom(long masterId, OffsetDateTime occurrenceDate) {
    List<Long> orphanedOverrides = exceptionRepo.overrideEventIdsFrom(masterId, occurrenceDate);
    exceptionRepo.deleteFromOccurrence(masterId, occurrenceDate);
    repo.deleteAllById(orphanedOverrides);
    // 잘려나가는 회차의 노트 연결도 지운다(WP-1701). 새 시리즈로 옮기지 않는 이유: 이 회차부터 수정하면 새 시리즈의 시작 시각이
    // 바뀔 수 있어 옛 회차 키가 새 시리즈의 어느 회차와도 맞지 않을 수 있다. 맞는지 모를 연결을 잇느니 지운다.
    noteRepo.deleteFrom(masterId, occurrenceDate);
  }

  /**
   * 일정 삭제 — 외부 동기화 일정이면 Graph DELETE(404=이미 없음 성공) 후 로컬 삭제, 그 외 기존 로컬 로직(반복 scope 포함).
   *
   * <p>비-@Transactional 오케스트레이터: resolve(tx) → Graph HTTP(tx 밖) → persist(tx). create/update 와 동일한
   * 3단계로 HTTP 를 어떤 tx 안에서도 호출하지 않는다(#232 커넥션 점유, #492 GUC 부재 회피). delete 는 페이로드(날짜·타임존)를 보내지 않으므로
   * 종일/타임존 관심사가 없다. Graph DELETE 가 502(non-404)로 실패하면 persist 진입 전에 던져져 로컬 행이 남는다. 404 는 transport
   * 가 정상 반환하므로(이미 없음=삭제 목표 상태) 502 로 둔갑하지 않고 로컬 삭제를 진행한다.
   */
  public void delete(long callerId, long id, EditScope scope, OffsetDateTime occurrenceDate) {
    // ① resolve — 삭제 술어(checkDeletable: owner(404)·RO(409)·회차 식별자) + 외부 참조(externalId/account) 로드.
    // 검증은 RLS 읽기라 tx 안에서 수행(#492).
    ExternalWriteCtx ctx =
        txTemplate.execute(s -> checkDeletable(callerId, id, scope, occurrenceDate));

    if (ctx.external()) {
      // ② 외부 삭제 → Graph HTTP(tx 밖). 가드: 호출자 ambient tx(AI·채팅 confirm) 안이면 REQUIRED txTemplate 이 그
      // tx 에
      // 합류해 아래 Graph HTTP 가 tx 안에서 실행된다("HTTP 는 어떤 tx 안에서도 금지" 위반). 정식 수정은 후속 #548 — 그때까지 차단.
      if (TransactionSynchronizationManager.isActualTransactionActive()) {
        throw new ExternalCalendarWriteInTransactionException();
      }
      // 404(이미 없음)는 transport 가 예외 없이 반환 → 로컬 삭제 진행. 502(non-404)는 여기서 던져져 로컬 삭제를 막는다.
      transportFor(ctx.account().provider()).deleteEvent(callerId, ctx.account(), ctx.externalId());
      // ③ 로컬 삭제 — 외부 일정은 단일이라 scope 무관(마스터 행 제거). 동기화 prune 은 external_id 부재로 영향 없음.
      txTemplate.execute(
          s -> {
            // 삭제 시 참석자 행이 cascade 로 사라지므로 삭제 전에 명단·소유자를 확보한다.
            List<Long> beforeAttendees = internalAttendeeIds(id);
            long ownerId = repo.findOwnerId(id).orElse(callerId);
            CancelNotice notice = cancelNotice(callerId, id, EditScope.ALL, null);
            rememberDeletedMeeting(callerId, id);
            repo.delete(id);
            // 내부 참석자에게 「일정 취소」(WP-712) — 행이 사라졌으니 가리킬 일정 없이 제목·원래 시각만 담는다.
            publishNotice(
                callerId, null, notice.recipients(), notice.title(), notice.startsAt(), true);
            // 삭제는 참석자를 늘리지 않으므로(cascade 로 사라질 뿐) 삭제 전 명단만으로 충분 — 재조회하지 않는다.
            changeNotifier.eventChanged(
                ResourceChangedEvent.OP_DELETED, id, ownerId, beforeAttendees, callerId);
            return null;
          });
      return;
    }

    txTemplate.execute(
        s -> {
          List<Long> beforeAttendees = internalAttendeeIds(id);
          long ownerId = repo.findOwnerId(id).orElse(callerId);
          CancelNotice notice = cancelNotice(callerId, id, scope, occurrenceDate);
          doDeleteLocal(callerId, id, scope, occurrenceDate);
          // 참석자에게 「일정 취소」(WP-712) — 회차 취소는 마스터가 남지만 그 회차를 가리킬 일정이 없어 제목·원래 시각만 담는다.
          publishNotice(
              callerId, null, notice.recipients(), notice.title(), notice.startsAt(), true);
          // 회차 취소·시리즈 절단도 이 일정(id)의 참석자를 늘리지 않으므로 삭제 전 명단만으로 충분 — 재조회하지 않는다.
          changeNotifier.eventChanged(
              ResourceChangedEvent.OP_DELETED, id, ownerId, beforeAttendees, callerId);
          return null;
        });
  }

  /**
   * 회차를 취소 예외로 기록하고 그 회차의 노트 연결을 지운다(WP-1701). 불변식: 취소된 회차에는 노트 연결이 없다 — 연결 키는 (마스터, 원래 시작 시각)이라
   * override 로 옮겨졌던 회차도 같은 줄이다. 호출자는 마스터 행을 잠근 상태여야 동시 잇기와 한 줄로 선다.
   */
  private void cancelOccurrence(long masterId, OffsetDateTime occurrenceDate) {
    exceptionRepo.insertCancellation(masterId, occurrenceDate);
    noteRepo.delete(NoteKey.of(masterId, occurrenceDate));
  }

  /**
   * 지운 동기화 미팅 기억(WP-1734) — 행을 지우기 전에 iCalUID·끝 시각을 읽어 남긴다. 내 사본이 사라지면 크로스소스 정리가 같은 미팅의 동료·주최자 사본을
   * 보여 주는데, 주최자로 지운 회차는 동료 계정이 동기화될 때까지, 참석자로 지운 미팅은 주최자 Outlook 에 남는 한 계속 보였다. 동기화 일정은 회차마다
   * iCalUID 가 달라 지운 그 회차만 가린다. iCalUID 가 없으면(공휴일 등) 남길 것이 없다. delete 의 외부 경로 persist tx 안에서만 호출.
   */
  private void rememberDeletedMeeting(long callerId, long id) {
    repo.findById(callerId, id)
        .filter(e -> e.iCalUid() != null)
        .ifPresent(e -> deletedMeetingRepo.remember(callerId, e.iCalUid(), e.endsAt()));
  }

  /**
   * delete 의 로컬 경로 — 기존 delete 본문(반복 scope 분기 포함). txTemplate 안에서만 호출.
   *
   * <p>requireOwner/requireWritableEvent 는 resolve 단계의 checkDeletable 에서 이미 통과했으므로 재검증하지 않는다. 회차
   * 식별자만은 원본 행을 잠근 뒤 다시 본다(WP-761 — 동시에 시리즈가 나뉘면 지울 회차가 이미 없다). 단일 일정이거나 scope=ALL 이면 마스터
   * 삭제(예외·리마인더 cascade). 오버라이드 별도 일정은 cascade 되지 않으므로 직접 제거. THIS=회차 취소, THIS_AND_FOLLOWING=시리즈
   * 잘라내기.
   */
  private void doDeleteLocal(
      long callerId, long id, EditScope scope, OffsetDateTime occurrenceDate) {
    LockedTarget locked = lockAndReread(callerId, id);
    CalendarEventResponse target = locked.target();
    // 사전검증 뒤 반복이 켜지거나 꺼졌을 수 있어 잠근 행으로 다시 본다(WP-3558).
    requireDeletableScope(target, scope, occurrenceDate);

    // override 별도 일정 자신의 id 를 occurrenceDate 없이(=scope 인지 못하고 "독립 삭제"로) 요청받은 경우(#816).
    // override 이벤트 행 자체는 recurrenceRule=null 이라 바로 아래 분기로 빠지면 repo.delete(id) 가 실행되는데,
    // override_event_id 컬럼이 ON DELETE CASCADE 라 그 순간 exception 행 자체가 통째로 사라져 "취소됨" 기록이 남지 않고
    // 마스터가 다음 회차 전개 시 원래 날짜에 그 회차를 다시 만들어낸다. 역조회로 마스터/occurrence 를 찾아 먼저
    // "취소"로 전환한 뒤(THIS 삭제와 동일 패턴) override 행을 지워 부활을 막는다.
    if (occurrenceDate == null) {
      // 역조회는 잠금 단계(lockSeriesFor)에서 한 번만 한다 — 그 단계가 잠근 바로 그 마스터를 쓰므로 같은 조회를 잠금 밖에서 다시 하지 않는다.
      Optional<MasterOccurrence> masterOccurrence = locked.master();
      if (masterOccurrence.isPresent()) {
        // 마스터 행은 lockSeriesFor 가 override 행보다 먼저 이미 잠갔다(WP-1737) — 그래서 취소 전환·노트 삭제가
        // 노트 잇기(noteKeyForWrite, 마스터 잠금)와 한 줄로 서고(WP-1701), 마스터 경유 「이 회차만 수정」과 역순 교착도 없다.
        cancelOccurrence(masterOccurrence.get().eventId(), masterOccurrence.get().occurrenceDate());
        repo.delete(id);
        return;
      }
    }

    if (target.recurrenceRule() == null || scope == EditScope.ALL) {
      deleteSeries(id);
      return;
    }

    if (scope == EditScope.THIS) {
      // 이미 오버라이드가 있던 회차를 취소하면 예외 행은 cancel 로 repoint 되지만 오버라이드 별도 일정은 남는다 → 고아 ghost 방지로 먼저 삭제.
      exceptionRepo.findOverrideEventId(id, occurrenceDate).ifPresent(repo::delete);
      cancelOccurrence(id, occurrenceDate);
      return;
    }
    // 첫 회차부터 지우면 남는 회차가 없다 — 회차 0개짜리 원본을 남기지 않고 시리즈째 지운다(WP-663).
    if (noOccurrenceBefore(target, occurrenceDate)) {
      deleteSeries(id);
      return;
    }
    // THIS_AND_FOLLOWING — UNTIL 로 시리즈를 자르고 잘린 구간의 예외·오버라이드 일정 정리.
    String truncated =
        RecurrenceExpander.withUntil(target.recurrenceRule(), occurrenceDate.minusSeconds(1));
    repo.updateRecurrenceRule(id, truncated);
    truncateExceptionsFrom(id, occurrenceDate);
  }

  /**
   * 참석자 추가. 외부(내가 주최한) 일정이면 Graph 참석자 컬렉션을 갱신 후 로컬 반영. 비주최자의 외부 일정 변경은 거부(409).
   *
   * <p>비-@Transactional: Graph HTTP 는 txTemplate 밖에서 실행(#232/#492 회피).
   */
  public void inviteAttendees(long callerId, long eventId, List<Long> userIds) {
    inviteAttendees(callerId, eventId, userIds, true);
  }

  /**
   * 참석자 추가 — 초대 알림 여부 지정(WP-348). notifyAttendees=false 면 새 참석자에게 인박스 알림을 보내지 않는다(외부 MCP
   * update_event 의 notify 입력). 외부(M365) 동기화 일정이면 공급자가 보내는 초대 메일은 막지 못한다.
   */
  public void inviteAttendees(
      long callerId, long eventId, List<Long> userIds, boolean notifyAttendees) {
    // ① resolve(tx): owner·RO 검증 + 외부참조 + (외부면) 조직자 판정 + Graph 전송 목록 사전 계산.
    InviteCtx ctx = txTemplate.execute(s -> resolveInvite(callerId, eventId, userIds));

    // ② 외부면 Graph HTTP(tx 밖) — 가드 후 전송.
    if (ctx.external()) {
      if (TransactionSynchronizationManager.isActualTransactionActive()) {
        throw new ExternalCalendarWriteInTransactionException();
      }
      transportFor(ctx.account().provider())
          .updateAttendees(callerId, ctx.account(), ctx.externalId(), ctx.attendees());
    }

    // ③ 로컬 반영(tx) — 기존 동작 보존(AGENT 포함 로컬 행 + 알림).
    txTemplate.execute(
        s -> {
          // 반복 일정이면 「이 일정만」 고친 회차(오버라이드)에도 같이 넣는다(WP-536) — 오버라이드는 만들 때 마스터 참석자를 복사한
          // 별도 일정이라, 마스터에만 넣으면 새 참석자가 고친 회차를 보지 못한다. 알림은 일정당 한 번(마스터)만.
          // 사람마다가 아니라 일정(마스터·회차)마다 한 번씩 넣는다(WP-1112).
          Invitees invitees = invitees(callerId, userIds);
          Set<Long> added = attendeeRepo.insertAll(eventId, invitees.rsvp(), callerId, "ATTENDEE");
          for (long overrideId : exceptionRepo.overrideEventIds(eventId)) {
            attendeeRepo.insertAll(overrideId, invitees.rsvp(), callerId, "ATTENDEE");
          }
          // AGENT 는 인박스 알림 제외 — HUMAN 초대자에게만 발행. 호출자가 알림을 끄면(WP-348) 발행하지 않는다.
          // 이미 참석자였던 사람(행이 그대로)에게는 다시 보내지 않는다(WP-540).
          if (notifyAttendees) publishInvited(eventId, callerId, invitees, added);
          publishEventChanged(
              ResourceChangedEvent.OP_UPDATED,
              eventId,
              repo.findOwnerId(eventId).orElse(callerId),
              List.of(),
              callerId);
          return null;
        });
  }

  /** 참석자 제거. 외부(내가 주최한) 일정이면 Graph 참석자 컬렉션 갱신 후 로컬 삭제. 비주최자 외부 변경 거부(409). AGENT 제거는 로컬 전용. */
  public void removeAttendee(long callerId, long eventId, long userId) {
    RemoveCtx ctx = txTemplate.execute(s -> resolveRemove(callerId, eventId, userId));

    if (!ctx.proceed()) return;

    if (ctx.external()) {
      if (TransactionSynchronizationManager.isActualTransactionActive()) {
        throw new ExternalCalendarWriteInTransactionException();
      }
      transportFor(ctx.account().provider())
          .updateAttendees(callerId, ctx.account(), ctx.externalId(), ctx.attendees());
    }

    txTemplate.execute(
        s -> {
          // 제거 대상은 커밋 후 명단에서 빠지므로 삭제 전 명단을 before 로 넘겨 본인도 갱신을 받게 한다.
          List<Long> beforeAttendees = internalAttendeeIds(eventId);
          attendeeRepo.deleteByEventAndUser(eventId, userId);
          // 반복 일정이면 고친 회차(오버라이드)에서도 뺀다(WP-536) — 남기면 빠진 사람이 그 회차를 계속 보고 열 수 있다.
          for (long overrideId : exceptionRepo.overrideEventIds(eventId)) {
            attendeeRepo.deleteByEventAndUser(overrideId, userId);
          }
          publishEventChanged(
              ResourceChangedEvent.OP_UPDATED,
              eventId,
              repo.findOwnerId(eventId).orElse(callerId),
              beforeAttendees,
              callerId);
          return null;
        });
  }

  /**
   * 참석자 추가 resolve — owner·읽기전용·테넌트 구성원 검증 + 외부참조 + (외부면) 조직자 판정 + Graph 전송 목록 계산. 쓰기 없음.
   * inviteAttendees 와 사전검증(validateAttendeesAddable, #856)이 같은 판정을 쓰도록 한 곳에 둔다.
   */
  private InviteCtx resolveInvite(long callerId, long eventId, List<Long> userIds) {
    requireOwner(callerId, eventId);
    requireWritableEvent(eventId);
    requireTenantAttendees(userIds);
    var ref = repo.findExternalRef(eventId).orElse(null);
    boolean external =
        ref != null && ref.externalAccountId() != null && ref.eventExternalId() != null;
    if (!external) {
      return new InviteCtx(false, null, null, null);
    }
    if (!attendeeRepo.isOrganizer(eventId, callerId)) {
      throw new ExternalEventAttendeeNotOrganizerException();
    }
    EmailAccountResponse acc =
        emailAccountRepo.findByIdAndUser(callerId, ref.externalAccountId()).orElse(null);
    if (acc == null) return new InviteCtx(false, null, null, null);
    // 초대 후 전체 Graph attendee 목록(기존 HUMAN/외부 + 신규 HUMAN) 계산.
    List<GraphAttendeeWrite> full = buildGraphAttendees(eventId, userIds, null);
    return new InviteCtx(true, acc, ref.eventExternalId(), full);
  }

  /**
   * 참석자 제거 resolve — owner·읽기전용 검증 + 외부참조 + (외부면) 조직자 판정 + Graph 전송 목록 계산. 쓰기 없음. 주최자 본인 제거는
   * proceed=false(아무것도 안 함). removeAttendee 와 사전검증(validateAttendeeRemovable, #856)이 공유한다.
   */
  private RemoveCtx resolveRemove(long callerId, long eventId, long userId) {
    requireOwner(callerId, eventId);
    requireWritableEvent(eventId);
    if (userId == callerId) {
      return new RemoveCtx(false, false, null, null, null); // 주최자 본인 보호 — 아무것도 안 함
    }
    var ref = repo.findExternalRef(eventId).orElse(null);
    boolean external =
        ref != null && ref.externalAccountId() != null && ref.eventExternalId() != null;
    if (!external) {
      return new RemoveCtx(true, false, null, null, null);
    }
    if (!attendeeRepo.isOrganizer(eventId, callerId)) {
      throw new ExternalEventAttendeeNotOrganizerException();
    }
    // AGENT 는 Graph 에 없음 → HTTP 불필요(로컬만 삭제).
    boolean agent = isAgent(userId);
    EmailAccountResponse acc =
        emailAccountRepo.findByIdAndUser(callerId, ref.externalAccountId()).orElse(null);
    if (acc == null || agent) {
      return new RemoveCtx(true, false, null, null, null);
    }
    List<GraphAttendeeWrite> remaining = buildGraphAttendees(eventId, List.of(), userId);
    return new RemoveCtx(true, true, acc, ref.eventExternalId(), remaining);
  }

  /** invite 컨텍스트 record — resolve(tx) 결과. */
  private record InviteCtx(
      boolean external,
      EmailAccountResponse account,
      String externalId,
      List<GraphAttendeeWrite> attendees) {}

  /** remove 컨텍스트 record — resolve(tx) 결과. */
  private record RemoveCtx(
      boolean proceed,
      boolean external,
      EmailAccountResponse account,
      String externalId,
      List<GraphAttendeeWrite> attendees) {}

  /**
   * 일정의 Graph attendee 목록 계산 — 기존 ATTENDEE 행(HUMAN→user.email, 외부→external_email) + 신규 HUMAN userId
   * - 제외 userId. ORGANIZER·AGENT 는 제외(Graph attendees 는 조직자 미포함, AGENT 는 로컬 전용).
   */
  private List<GraphAttendeeWrite> buildGraphAttendees(
      long eventId, List<Long> addUserIds, Long excludeUserId) {
    List<GraphAttendeeWrite> out = new ArrayList<>();
    List<AttendeeRow> rows = attendeeRepo.findByEvent(eventId);
    // 기존·새 내부 참석자를 한 번에 조회한다 — 큰 조직 초대에서 사람마다 조회하지 않게(WP-1112).
    List<Long> lookup = new ArrayList<>();
    rows.stream().map(AttendeeRow::userId).filter(Objects::nonNull).forEach(lookup::add);
    addUserIds.stream().filter(Objects::nonNull).forEach(lookup::add);
    Map<Long, UserResponse> users =
        userRepo.findByIds(lookup.stream().distinct().toList()).stream()
            .collect(Collectors.toMap(UserResponse::id, u -> u));
    for (var r : rows) {
      if ("ORGANIZER".equals(r.role())) continue;
      if (excludeUserId != null && excludeUserId.equals(r.userId())) continue;
      if (r.userId() != null) {
        if ("AGENT".equals(r.kind())) continue; // AGENT 는 Graph 미전송
        UserResponse u = users.get(r.userId());
        if (u != null) {
          out.add(new GraphAttendeeWrite(new GraphEmail(u.name(), u.email()), "required"));
        }
      } else {
        out.add(new GraphAttendeeWrite(new GraphEmail(r.name(), r.externalEmail()), "required"));
      }
    }
    // 이미 참석자(주최자 포함)이거나 요청에 두 번 있는 사람은 공급자 목록에 다시 싣지 않는다 — 같은 주소가 두 번 가지 않게.
    Set<Long> listed = new HashSet<>();
    rows.stream().map(AttendeeRow::userId).filter(Objects::nonNull).forEach(listed::add);
    for (Long uid : addUserIds) {
      if (uid == null || !listed.add(uid)) continue;
      UserResponse u = users.get(uid);
      if (u != null && !"AGENT".equals(u.kind())) {
        out.add(new GraphAttendeeWrite(new GraphEmail(u.name(), u.email()), "required"));
      }
    }
    return out;
  }

  /**
   * 본인 RSVP 변경. 참석자 행이 없으면 비가시(404). 변경 성공 시 주최자에게 CALENDAR_RSVP_CHANGED 알림 이벤트 발행(self-notify 는
   * NotificationService 에서 스킵). 외부 동기화 일정은 인앱 RSVP 불가(409) — Graph 로 역전송 안 하므로 다음 sync 가 덮어쓴다.
   */
  @Transactional
  public void respondRsvp(long callerId, long eventId, String status) {
    // 외부 동기화 일정은 인앱 RSVP 불가 — Graph 로 역전송 안 하므로 다음 sync 가 덮어쓴다.
    repo.findExternalRef(eventId)
        .filter(ref -> ref.eventExternalId() != null)
        .ifPresent(
            ref -> {
              throw new ExternalEventRsvpNotSupportedException();
            });
    // 바꾸기 전 응답을 먼저 읽는다 — 같은 응답을 다시 누른 경우 주최자 알림·화면 갱신을 내지 않기 위해(WP-2372).
    Optional<String> previous = attendeeRepo.findRsvpStatus(eventId, callerId);
    int updated = attendeeRepo.updateRsvp(eventId, callerId, status);
    // 참석자 아님(존재 불명) → 이벤트 존재 자체를 은닉(404). 읽기전용 이벤트는 참석자 행이 없으므로 여기서 먼저 404 로 차단됨.
    if (updated == 0) throw new CalendarEventNotFoundException(eventId);
    // 참석자 행 존재 확정 후 읽기전용 검사 — 비참석자에게 읽기전용 여부(409)를 노출하지 않도록 순서 보장.
    requireWritableEvent(eventId);
    // 응답이 그대로면(같은 버튼 재클릭) 바뀐 게 없으니 알림·변경 통지를 내지 않는다. responded_at 은 위에서 이미 갱신됨.
    if (previous.filter(status::equals).isPresent()) return;
    // 주최자에게 RSVP 변경 알림 발행(주최자==caller 이면 self-notify — service 에서 skip).
    repo.findOwnerId(eventId)
        .ifPresent(
            ownerId -> {
              eventPublisher.publishEvent(new CalendarRsvpChangedEvent(eventId, ownerId, callerId));
              // RSVP 변경 → 소유자·다른 참석자의 참석자 수/상태 표시 갱신.
              changeNotifier.eventChanged(
                  ResourceChangedEvent.OP_UPDATED,
                  eventId,
                  ownerId,
                  internalAttendeeIds(eventId),
                  callerId);
            });
  }

  /**
   * list() 용 경량 enrich: 마스터 id 집합으로 단일 배치 조회 → count/myStatus 채움. attendees=null(전체 목록 미포함). 가상 회차는
   * masterEventId 키를 사용(마스터와 동일 참석자 공유).
   */
  private List<CalendarEventResponse> enrichForList(
      long callerId, List<CalendarEventResponse> events) {
    if (events.isEmpty()) return events;
    // 가상 회차는 masterEventId 를 키로 사용(마스터 참석자 집합 공유)
    Set<Long> masterIds =
        events.stream()
            .map(e -> e.masterEventId() != null ? e.masterEventId() : e.id())
            .collect(Collectors.toSet());
    Map<Long, List<AttendeeRow>> byEvent =
        attendeeRepo.findByEvents(masterIds).stream()
            .collect(Collectors.groupingBy(AttendeeRow::eventId));
    return events.stream()
        .map(
            e -> {
              long key = e.masterEventId() != null ? e.masterEventId() : e.id();
              var rows = byEvent.getOrDefault(key, List.of());
              int count = rows.size();
              // 내 RSVP 상태 — 외부 참석자 행(userId=null) NPE 방지
              String mine =
                  rows.stream()
                      .filter(r -> r.userId() != null && r.userId() == callerId)
                      .map(AttendeeRow::rsvpStatus)
                      .findFirst()
                      .orElse(null);
              return withAttendeeInfo(e, count, mine, null, null, null);
            })
        .toList();
  }

  /**
   * get() 용 전체 enrich: 마스터(또는 구체) id 로 단건 조회 → 전체 참석자 목록 포함. 가상 회차는 masterEventId 키 사용.
   *
   * <p>외부 참석자 행(userId=null)을 처리하기 위해 userId 비교 시 null 체크 필수. external 플래그는 여기서 계산하지 않고 저장소 행
   * 변환(toResponse)이 external_id 로 정한 값을 그대로 둔다(목록·상세 같은 값, WP-2983). myRole = 호출자의
   * 역할(ORGANIZER/ATTENDEE), 참석자가 아니면 null.
   */
  private CalendarEventResponse enrichForGet(long callerId, CalendarEventResponse e) {
    long key = e.masterEventId() != null ? e.masterEventId() : e.id();
    var rows = attendeeRepo.findByEvent(key);
    // 내 RSVP 상태 — 외부 참석자 행(userId=null) NPE 방지
    String mine =
        rows.stream()
            .filter(r -> r.userId() != null && r.userId() == callerId)
            .map(AttendeeRow::rsvpStatus)
            .findFirst()
            .orElse(null);
    // 내 역할(ORGANIZER/ATTENDEE) — 참석자 아니면 null
    String myRole =
        rows.stream()
            .filter(r -> r.userId() != null && r.userId() == callerId)
            .map(AttendeeRow::role)
            .findFirst()
            .orElse(null);
    // 전체 참석자 목록 DTO 변환 — 외부 참석자는 externalEmail 채움, userId null
    var dtos =
        rows.stream()
            .map(
                r ->
                    new AttendeeResponse(
                        r.userId(),
                        r.username(),
                        r.name(),
                        r.kind(),
                        r.role(),
                        r.rsvpStatus(),
                        r.invitedByUserId(),
                        r.externalEmail()))
            .toList();
    // external 은 저장소 행 변환이 external_id 로 채운 값을 그대로 쓴다(목록·상세 같은 값, WP-2983). 여기서는 참가 주소만 읽는다.
    var extRef = repo.findExternalRef(key);
    // 온라인 회의 판정(WP-710) — 저장된 참가 주소 → 설명 → 장소 순. 가상 회차 GET 은 마스터를 돌려주므로 마스터 행 기준이다.
    OnlineMeeting onlineMeeting =
        OnlineMeetingResolver.resolve(
            extRef.map(CalendarEventRepository.ExternalEventRef::onlineMeetingUrl).orElse(null),
            e.description(),
            e.location());
    return withAttendeeInfo(e, rows.size(), mine, dtos, myRole, onlineMeeting);
  }

  /**
   * CalendarEventResponse 레코드를 복사하며 참석자 4필드(attendeeCount/myRsvpStatus/attendees/myRole)와
   * onlineMeeting 교체. Java record 는 with-copy 미지원이므로 명시적 생성. external 은 저장소 행 변환이 정한 값을 그대로
   * 둔다(WP-2983) — 여기서 덮어쓰지 않게 인자로 받지 않는다. myRole 은 list() 경로에서 null 로 전달.
   */
  private static CalendarEventResponse withAttendeeInfo(
      CalendarEventResponse e,
      int count,
      String myRsvpStatus,
      List<AttendeeResponse> attendees,
      String myRole,
      OnlineMeeting onlineMeeting) {
    return new CalendarEventResponse(
        e.id(),
        e.title(),
        e.description(),
        e.startsAt(),
        e.endsAt(),
        e.allDay(),
        e.location(),
        e.color(),
        e.calendarId(),
        e.calendarName(),
        e.effectiveColor(),
        e.reminderMinutes(),
        e.recurrenceRule(),
        e.masterEventId(),
        e.occurrenceDate(),
        e.createdAt(),
        e.updatedAt(),
        count,
        myRsvpStatus,
        attendees,
        e.external(),
        myRole,
        e.iCalUid(),
        onlineMeeting,
        e.tags(),
        e.tagsEditable(),
        e.outlookTagScope(),
        e.note(),
        e.showAs());
  }

  /**
   * 참석자 복사 — fromEventId 의 모든 참석자 행(ORGANIZER 포함)을 toEventId 에 그대로 복제한다. role, rsvp_status,
   * invited_by 를 보존하여 오버라이드/분할 이후에도 참석자 구성이 유지되도록 한다. 외부 참석자(userId=null)는 insertExternal 로 복사.
   */
  private void copyAttendees(long fromEventId, long toEventId) {
    for (AttendeeRow a : attendeeRepo.findByEvent(fromEventId)) {
      if (a.userId() != null) {
        attendeeRepo.insert(toEventId, a.userId(), a.invitedByUserId(), a.role(), a.rsvpStatus());
      } else {
        attendeeRepo.insertExternal(
            toEventId, a.externalEmail(), a.name(), a.role(), a.rsvpStatus());
      }
    }
  }

  /**
   * 일정 생성 사전검증(#842) — 확인카드 승인 전에 "승인 후에야 드러날 실패"를 미리 드러내기 위한 dry-run. 실행 경로(create)와 동일한 술어를 공유하며
   * 어떤 쓰기도 하지 않는다.
   *
   * <p>주의: calendarId 가 null 이면 실행 경로는 기본 캘린더 설정(WP-2169)을 따르고, 쓸 수 없으면 Works 캘린더를 없을 때
   * <b>INSERT</b> 한다. 사전검증은 쓰기가 금지되므로 같은 해석을 INSERT 없이 하고, Works 캘린더가 아직 없으면 캘린더 검증을 건너뛴다(기본 캘린더는
   * 항상 본인 소유·쓰기가능이라 검증 가치도 없다).
   *
   * @throws IllegalArgumentException 잘못된 RRULE 또는 허용되지 않은 색
   * @throws com.workplace.calendar.exception.CalendarNotFoundException 미존재/비소유 캘린더
   * @throws ReadOnlyCalendarException 읽기전용(외부 동기화) 캘린더
   * @throws ExternalCalendarWriteInTransactionException 지정한 캘린더가 Outlook 쓰기 캘린더(WP-3603)
   */
  @Transactional(readOnly = true)
  public void validateCreatable(long callerId, CalendarEventRequest req) {
    // 외부에서 부르는 사전검증은 확인 카드 전용이다 — 카드 승인은 호출자 트랜잭션 안이라 외부 기본 캘린더를 쓰지 않으므로 같게 맞춘다(WP-2169).
    validateCreatable(callerId, req, false);
    // 캘린더를 Outlook 으로 지정하면 승인 시 Graph 를 부를 수 없어 늘 실패한다(WP-3603). 생략하면 위 해석이 Works 캘린더를 고른다.
    if (req.calendarId() != null
        && resolveConversionTarget(callerId, req.calendarId()).isPresent()) {
      throw new ExternalCalendarWriteInTransactionException();
    }
  }

  /**
   * 생성 대상 캘린더 id — 요청에 캘린더가 있으면 그대로, 생략됐으면 기본 캘린더 설정으로 해석한다(WP-2169).
   *
   * <p>반복 일정은 외부(M365) 캘린더에 만들 수 없다(create ②에서 거절) — epic WP-2168 결정대로 기본 캘린더가 외부여도 Works 캘린더로 만든다.
   * 태그를 실은 일정도 같다 — 기본 캘린더가 범주를 써 넣을 수 없는 외부 캘린더(내 사서함이 아닌 위임·공유, WP-801)면 create 가 409 로 거절하므로
   * Works 캘린더로 만든다. allowInsert=false 면 Works 캘린더가 없을 때 null 을 돌려준다(쓰기 금지 사전검증용).
   */
  private Long resolveTargetCalendarId(
      long callerId, CalendarEventRequest req, boolean allowExternalDefault, boolean allowInsert) {
    if (req.calendarId() != null) return req.calendarId();
    boolean allowExternal = allowExternalDefault && !hasRecurrence(req.recurrenceRule());
    Long calendarId = calendarService.resolveCreateCalendarId(callerId, allowExternal, allowInsert);
    // 내 사서함 달력이 아니면(로컬 캘린더 포함) 외부를 빼고 다시 해석한다 — 로컬 기본은 그대로 돌아오고, 위임·공유 Outlook 기본만 Works 로 바뀐다.
    if (allowExternal
        && calendarId != null
        && hasNewTags(req)
        && !calendarRepo.isOwnMailbox(calendarId)) {
      return calendarService.resolveCreateCalendarId(callerId, false, allowInsert);
    }
    return calendarId;
  }

  /**
   * 일정 생성 사전검증 — 생략된 캘린더를 기본 캘린더 설정으로 해석할 때 외부 캘린더 허용 여부를 지정한다(WP-2169). create 가 자기 판정(호출자 트랜잭션
   * 여부)으로 부르고, 해석은 INSERT 없이 한다(Works 캘린더가 아직 없으면 null → 캘린더 검증 건너뜀).
   */
  private void validateCreatable(
      long callerId, CalendarEventRequest req, boolean allowExternalDefault) {
    validateRecurrence(req.recurrenceRule(), req.startsAt());
    validateColorOverride(req.color());
    Long calendarId = resolveTargetCalendarId(callerId, req, allowExternalDefault, false);
    if (calendarId != null) {
      calendarService.requireWritableCalendar(callerId, calendarId);
    }
    requireTenantAttendees(req.attendeeUserIdsOrEmpty());
    // 태그(WP-801) — 일정을 만들기(·Graph 쓰기) 전에 남의 태그를 거절한다
    if (req.tagIds() != null) tagService.validateNewEventTags(callerId, req.tagIds());
  }

  /**
   * 참석자 추가 사전검증(#856) — inviteAttendees 의 resolve 단계와 같은 술어(owner·읽기전용·테넌트 구성원)를 쓰기 없이 수행한다.
   *
   * <p>확인 카드 승인은 트랜잭션 안에서 실행돼 외부(M365) 동기화 일정의 참석자 변경은 승인 시점에 409 로 실패한다. 카드를 만들기 전에 같은 사유로 거절해
   * 사용자가 실패할 카드를 승인하지 않게 한다.
   *
   * @throws CalendarEventNotFoundException 미존재 또는 비-owner(존재 은닉)
   * @throws ReadOnlyCalendarException 읽기전용 캘린더 소속 일정
   * @throws IllegalArgumentException 구성원이 아닌 사용자, 또는 초대할 사람이 없음
   * @throws ExternalCalendarWriteInTransactionException 외부 동기화 일정(확인 카드 경로 미지원, #548)
   */
  @Transactional(readOnly = true)
  public void validateAttendeesAddable(long callerId, long eventId, List<Long> userIds) {
    InviteCtx ctx = resolveInvite(callerId, eventId, userIds);
    if (userIds.stream().filter(Objects::nonNull).allMatch(uid -> uid == callerId)) {
      throw new IllegalArgumentException("초대할 참석자가 없습니다(주최자 본인은 이미 참석자입니다).");
    }
    // 이미 참석 중인 사람은 실행해도 행이 늘지 않고 초대 알림만 다시 간다 — 효과 없는 카드를 막는다.
    Set<Long> current =
        attendeeRepo.findByEvent(eventId).stream()
            .map(AttendeeRow::userId)
            .collect(Collectors.toSet());
    List<Long> already =
        userIds.stream().filter(Objects::nonNull).filter(current::contains).distinct().toList();
    if (!already.isEmpty()) {
      throw new IllegalArgumentException("이미 이 일정의 참석자입니다: userId=" + already);
    }
    if (ctx.external()) throw new ExternalCalendarWriteInTransactionException();
  }

  /**
   * 참석자 제거 사전검증(#856) — removeAttendee 의 resolve 단계 술어(owner·읽기전용)에 더해, 실행이 조용히 아무것도 하지 않는 입력(주최자
   * 본인·참석자가 아닌 사람)을 사유와 함께 거절한다. 아무 효과 없는 카드를 승인하게 두지 않기 위해서다.
   *
   * @throws CalendarEventNotFoundException 미존재 또는 비-owner(존재 은닉)
   * @throws ReadOnlyCalendarException 읽기전용 캘린더 소속 일정
   * @throws IllegalArgumentException 주최자 본인 또는 이 일정의 참석자가 아님
   * @throws ExternalCalendarWriteInTransactionException 외부 동기화 일정(확인 카드 경로 미지원, #548)
   */
  @Transactional(readOnly = true)
  public void validateAttendeeRemovable(long callerId, long eventId, long userId) {
    RemoveCtx ctx = resolveRemove(callerId, eventId, userId);
    if (!ctx.proceed()) {
      throw new IllegalArgumentException("주최자 본인은 참석자에서 제거할 수 없습니다.");
    }
    if (!attendeeRepo.existsForUser(eventId, userId)) {
      throw new IllegalArgumentException("이 일정의 참석자가 아닙니다: userId=" + userId);
    }
    if (ctx.external()) throw new ExternalCalendarWriteInTransactionException();
  }

  /**
   * 초대 참석자가 모두 현재 워크스페이스의 활성 구성원인지 검사한다(#852). user 는 전역 테이블이라 id 만 받으면 다른 테넌트 사용자도 초대할 수 있었다 — AI
   * 제안처럼 id 를 외부에서 받는 경로가 생기면서 쓰기 전에 막아야 한다. 생성 사전검증(validateCreatable)과 참석자 추가(inviteAttendees)가
   * 공유한다.
   *
   * @throws IllegalArgumentException 구성원이 아닌 id 가 섞여 있음(400) — 어떤 id 인지 문구에 담아 AI 가 교정할 수 있게 한다.
   */
  private void requireTenantAttendees(List<Long> userIds) {
    List<Long> ids = userIds.stream().filter(Objects::nonNull).distinct().toList();
    if (ids.isEmpty()) return;
    List<Long> outsiders = membershipGuard.foreignUserIds(ids);
    if (!outsiders.isEmpty()) {
      throw new IllegalArgumentException(
          "참석자로 초대할 수 없는 사용자입니다(이 워크스페이스의 활성 구성원이 아님): userId=" + outsiders);
    }
  }

  /**
   * 일정 수정 사전검증(#842) — update 실행 경로와 동일한 술어(checkUpdatable)를 쓰기 없이 수행한다.
   *
   * <p>회차 식별자 검사는 doUpdateLocal 과 동일한 조건 — 대상이 반복 일정일 때 THIS·THIS_AND_FOLLOWING 에는 필수다. scope=ALL 은
   * occurrenceDate 없이도 오지만(시리즈 전체 삭제) 주면 실제 회차여야 한다 — 실행(잠금 뒤 lockAndRecheckOccurrence 재검증)에서 거절되는
   * 것을 여기서 먼저 잡는다(WP-1915 반려 3). RRULE 도 「전체 일정」 끌어 옮기기면 이동 뒤 조합으로 검증한다(WP-1915 반려 2).
   *
   * @throws IllegalArgumentException 잘못된 RRULE/색, THIS·THIS_AND_FOLLOWING 인데 occurrenceDate 누락, ALL
   *     + 실제가 아닌 회차
   * @throws CalendarEventNotFoundException 미존재 또는 비-owner(존재 은닉)
   * @throws ReadOnlyCalendarException 읽기전용 캘린더 소속 일정, 또는 읽기전용 캘린더로 이동
   * @throws CalendarNotFoundException 이동 대상 캘린더 미존재·비소유
   * @throws RecurringNotSupportedOnExternalCalendarException 외부 동기화 일정의 반복 전환
   * @throws ExternalEventMoveNotSupportedException 외부 동기화 일정의 다른 캘린더 이동
   * @throws ExternalCalendarWriteInTransactionException 외부 동기화 일정(확인 카드 경로 미지원, WP-3603)
   */
  @Transactional(readOnly = true)
  public void validateUpdatable(
      long callerId,
      long id,
      CalendarEventRequest req,
      EditScope scope,
      OffsetDateTime occurrenceDate) {
    // 사전검증은 확인 카드 경로(바깥 tx 안 실행)만 부른다 — 실행과 같게 고아 일정 편집은 전환 없이 로컬로 판정한다(WP-2155). 후속 #548 이
    // confirm 실행을 바깥 tx 밖으로 빼면 여기도 false 로 바꾸고, 카드용 validate*(참석자 추가·제거 포함)의 외부 일정 거절도 함께 지워야 실행과
    // 판정이 맞는다.
    ExternalWriteCtx ctx = checkUpdatable(callerId, id, req, scope, occurrenceDate, null, true);
    // 외부 일정 수정은 승인 시 Graph 를 부를 수 없어 늘 실패한다 — 카드를 만들기 전에 거른다(WP-3603).
    if (ctx.external()) throw new ExternalCalendarWriteInTransactionException();
  }

  /**
   * 일정 수정 술어 단일 정의(#842) — validateUpdatable(사전검증)과 update(실행)가 공유한다. 쓰기 없이 판정하고, 실행에 필요한 외부 쓰기
   * 컨텍스트를 반환한다.
   *
   * <p>이동 대상 캘린더도 여기서 검사한다: 로컬 일정은 실행 경로(resolveCalendarId)와 같은 requireWritableCalendar, 외부 동기화 일정은
   * 반복 전환·다른 캘린더 이동 불가(422). 이전에는 이 판정이 실행 도중에만 있어 읽기전용 캘린더로 옮기는 제안이 승인 후에야 409 로 실패했다.
   */
  private ExternalWriteCtx checkUpdatable(
      long callerId,
      long id,
      CalendarEventRequest req,
      EditScope scope,
      OffsetDateTime occurrenceDate,
      OffsetDateTime expectedUpdatedAt,
      boolean ambientTx) {
    // #852: 수정은 참석자를 바꾸지 않는다(로컬·외부 모두). 받아서 무시하면 "수정했는데 참석자 반영 안 됨"이 조용히 생기므로 거절하고
    // 참석자 API 로 안내한다. 웹 편집 폼은 수정 시 attendeeUserIds 를 보내지 않는다.
    if (!req.attendeeUserIdsOrEmpty().isEmpty()) {
      throw new IllegalArgumentException("일정 수정으로는 참석자를 바꿀 수 없습니다. 참석자 추가·제거 API 를 사용하세요.");
    }
    // RRULE 검증을 대상 행을 읽은 뒤로 미루는 것은 「전체 일정」 끌어 옮기기일 수 있을 때뿐이다 — 그때만 이동 뒤 조합(새 시작 +
    // 옮긴 UNTIL)으로 검증할 수 있고(WP-1915 반려 2), 나머지는 지금처럼 앞에서 req.startsAt 기준으로 본다. 뒤로 밀면 잘못된 규칙이
    // 미존재·권한 오류(404·409)보다 늦게 나와 오류 우선순위가 바뀐다.
    boolean maybeShift = isShiftRequest(scope, occurrenceDate, req);
    if (!maybeShift) {
      validateRecurrence(req.recurrenceRule(), req.startsAt());
    }
    validateColorOverride(req.color());
    requireOwner(callerId, id);
    requireOrganizer(callerId, id);
    requireWritableEvent(id);
    // 대상 행은 한 번만 읽어 회차 식별자 판정·이동 뒤 규칙 검증·외부 컨텍스트 해석에 함께 쓴다.
    CalendarEventResponse cur =
        repo.findById(callerId, id).orElseThrow(() -> new CalendarEventNotFoundException(id));
    // 취소 회차 거절은 실제로 옮길 때만 한다 — 이동량 0 인 scope=ALL 수정(제목·규칙만)은 취소된 회차도 기준이 될 수 있다(WP-1927 리뷰 후속).
    requireOccurrenceDateIfRecurring(
        cur, scope, occurrenceDate, isMovingShiftRequest(scope, occurrenceDate, req));
    // 안 보낸 규칙은 대상 행의 것을 이어 쓴다(WP-3351) — 실행(doUpdateLocal)과 같은 함수로 풀어야 사전검증과 결과가 어긋나지 않는다.
    CalendarEventRequest effective = withResolvedRecurrence(req, cur, scope, occurrenceDate);
    // 이동 뒤 조합(새 시작 + 옮긴 규칙)으로 검증한다 — 이동 전 req.startsAt 기준이면 UNTIL 이 겹쳐 맞는 이동도 400 으로 막혔다
    // (WP-1915 반려 2). 규칙 후보의 전개 견적 검증(WP-1927)도 seriesShift 안에서 먼저 걸려, 옮길 수 없는 반복 규칙의 이동은
    // 쓰기가 일어나기 전에 여기서 400 이 나온다. 이동 요청이어도 대상이 반복 행이 아니면(단일 일정) 요청 그대로 본다.
    if (isShiftedAllScope(cur, req, scope, occurrenceDate)) {
      SeriesShift shift =
          seriesShift(
              cur.startsAt(),
              effective.recurrenceRule(),
              Duration.between(occurrenceDate, req.startsAt()));
      validateRecurrence(shift.recurrenceRule(), shift.start());
    } else if (maybeShift || req.recurrenceRule() == null) {
      // 이어받은 규칙도 보낸 규칙과 같은 검증을 받는다(WP-3351) — 못 옮기는 규칙이면 쓰기 전에 400.
      validateRecurrence(effective.recurrenceRule(), effective.startsAt());
    }
    // 태그(WP-801) — 일정(·Graph)을 쓰기 전에 PUT /events/{id}/tags 와 같은 판정(쓸 수 없는 M365 일정 409, 남의 태그 404)
    if (req.tagIds() != null) {
      tagService.validateEventTags(callerId, id, req.tagIds(), req.baseTagIds());
    }
    ExternalWriteCtx ctx = resolveExternalCtx(callerId, cur);
    if (ctx.external()) {
      // 버전 확인(WP-1920) — 외부 일정만 Graph PATCH 를 보내기 전에 여기서 본다. 로컬 일정은 잠금 아래 doUpdateLocal 에서 보므로
      // 사전 읽기를 하지 않는다.
      requireVersion(callerId, cur, occurrenceDate, expectedUpdatedAt);
      // 외부 일정은 단일 — 반복 전환 차단(#546).
      if (hasRecurrence(effective.recurrenceRule())) {
        throw new RecurringNotSupportedOnExternalCalendarException();
      }
      // 동기화 일정의 다른 캘린더 이동 차단(#502 범위 밖 — Graph move 별도 API). 조용히 무시하지 않고 422 로 명시.
      if (req.calendarId() != null && !req.calendarId().equals(ctx.currentCalendarId())) {
        throw new ExternalEventMoveNotSupportedException();
      }
    } else {
      // 로컬 일정의 이동 대상 — 모든 로컬 수정 경로(단일·ALL·THIS·THIS_AND_FOLLOWING)가 resolveCalendarId 로 같은 검사를 한다.
      if (req.calendarId() != null) {
        calendarService.requireWritableCalendar(callerId, req.calendarId());
      }
      // 대상은 요청 캘린더, 없으면 현재 캘린더다(WP-2155) — 이미 Outlook 쓰기 캘린더에 있는 로컬 일정(고아)도 전환 대상이 된다.
      long targetId = req.calendarId() != null ? req.calendarId() : cur.calendarId();
      // 로컬 캘린더면 findExternalRef 한 번(가벼운 조회)으로 비어 돌아와 기존 로컬 경로를 그대로 탄다.
      // 이미 Outlook id 가 있는 일정(계정이 끊겨 로컬처럼 보이는 동기화 일정)은 전환 대상이 아니다(WP-2155) — 전환하면 잠금 아래 재확인이
      // 409 를 내며 방금 만든 Outlook 일정을 지우는 헛걸음만 하고, 그전까지 되던 로컬 이동도 막힌다.
      ExternalConversion conv =
          resolveConversionTarget(callerId, targetId)
              .filter(
                  c -> repo.findExternalRef(id).map(r -> r.eventExternalId() == null).orElse(true))
              .orElse(null);
      if (conv != null) {
        boolean move = !Long.valueOf(targetId).equals(cur.calendarId());
        // 반복은 수정한 뒤의 상태로 본다(WP-2155). 규칙을 푼 요청(effective)의 null 은 「반복 없음」이다
        // (안 보낸 규칙은 이미 채웠다, WP-3351) — 단일 일정·「전체 일정」(ALL) 수정이면 그 규칙만 본다.
        // 그래도 반복으로 보는 것: 한 회차만 고치는 수정(THIS·THIS_AND_FOLLOWING),
        // 「이 일정만」 고친 회차(override 행, RRULE 없음), 예외 행(취소·override)이 남은 마스터.
        // 로컬 ALL 수정은 기존 예외를 지우지 않아(v1b 한계) 마스터만 Outlook 에 만들면 그 회차들이 로컬에 갈라져 남는다.
        boolean wholeSeries = occurrenceDate == null || scope == EditScope.ALL;
        boolean recurring =
            hasRecurrence(effective.recurrenceRule())
                || (isRecurring(cur) && !wholeSeries)
                || exceptionRepo.findMasterOccurrenceByOverride(id).isPresent()
                || exceptionRepo.hasExceptions(id);
        // 참석자 조회는 반복이 아닐 때만 필요하다 — 반복이면 어차피 막히거나(이동) 로컬로 남는다(고아).
        boolean attendees = !recurring && hasNonOrganizerAttendees(id);
        if (move) {
          // 이동은 초대가 새거나 반복이 깨지므로 422 로 명시한다.
          if (recurring) throw LocalToExternalMoveNotSupportedException.recurring();
          if (attendees) throw LocalToExternalMoveNotSupportedException.withAttendees();
          // 바깥 tx(AI·채팅 confirm) 안에서는 Graph 를 부를 수 없다 — 로컬로만 옮기면
          // 「Outlook 캘린더에 있는 것처럼 보이지만 Outlook 에는 없는」 일정이 다시 생기므로
          // 분명한 오류로 거절한다(WP-2155). 미리보기(validateUpdatable)도 같은 판정이라 승인 전에 막힌다.
          if (ambientTx) throw new ExternalCalendarWriteInTransactionException();
        }
        // 고아 일정(이동 아님)에 참석자·반복이 있거나 바깥 tx 안이면 전환하지 않고 로컬 수정으로 둔다 — 그전까지 되던 편집을 막지 않는다.
        // 다음 일반 편집 때 전환된다(WP-2155).
        if (!recurring && !attendees && !ambientTx) {
          return convertingCtx(
              callerId, ctx, cur, conv, effective, occurrenceDate, expectedUpdatedAt, move);
        }
      }
    }
    return ctx;
  }

  /**
   * 적격 전환 컨텍스트를 만들며 Graph 호출 전에 확인할 것을 본다(WP-2155) — 낡은 화면의 버전(409)과, 범주를 쓸 수 없는 공유 M365 캘린더에 태그를
   * 싣는 요청(409). 로컬 일정의 버전 확인은 원래 잠금 아래 doUpdateLocal 에서 하지만 전환은 Graph 에 먼저 만들기 때문에 여기서도 본다.
   */
  private ExternalWriteCtx convertingCtx(
      long callerId,
      ExternalWriteCtx localCtx,
      CalendarEventResponse cur,
      ExternalConversion conv,
      CalendarEventRequest req,
      OffsetDateTime occurrenceDate,
      OffsetDateTime expectedUpdatedAt,
      boolean move) {
    requireVersion(callerId, cur, occurrenceDate, expectedUpdatedAt);
    // 내 사서함 여부는 여기(tx 안)에서 읽어 실어 둔다(WP-2155) — calendar 는 FORCE RLS 라 tx 밖에서 읽으면 GUC 가 없어 행이 안 보이고
    // 거짓 false 가 되어 태그가 조용히 빠졌다(#492 와 같은 함정).
    boolean ownMailbox = calendarRepo.isOwnMailbox(conv.calendarId());
    // 전환 뒤 붙어 있어야 할 태그(WP-2155) — 요청이 태그를 보냈으면 그것(baseTagIds 가 있으면 지금 내 앱 태그에 그 차이를 반영한 것,
    // WP-3527), 안 보냈으면 지금 붙은 내 앱 태그. 전환하면 앱 태그(APP 연결)는 Outlook 범주(OUTLOOK 연결)로 옮겨야 다시 뗄 수 있다.
    // 여기서는 공유 캘린더 판정에만 쓴다 — 실제로 옮길 태그는 연결 tx 가 잠금 아래 다시 읽는다.
    List<Long> tagIds =
        tagService.appTagIdsAfter(callerId, cur.id(), req.tagIds(), req.baseTagIds());
    // 범주를 써 넣을 수 없는 공유 M365 캘린더로 태그를 가져가면 Graph 에 만들기 전에 409 — 생성 경로와 같은 판정이다. 고아 일정(이동 아님)은
    // 참석자·반복처럼 전환하지 않고 로컬 수정으로 둔다 — 막으면 그전까지 되던 편집이 저장마다 409 가 된다(WP-2155).
    if (!tagIds.isEmpty() && !ownMailbox) {
      if (!move) return localCtx;
      throw new ExternalEventTagNotSupportedException();
    }
    return ExternalWriteCtx.converting(
        cur.calendarId(), conv.withCurrent(ownMailbox, cur.showAs()));
  }

  /** RRULE 이 실제로 있는지 — null·공백은 「반복 아님」. */
  private static boolean hasRecurrence(String rrule) {
    return rrule != null && !rrule.isBlank();
  }

  /**
   * 이동 대상 캘린더가 쓸 수 있는 외부(Outlook) 캘린더인지 해석한다(WP-2155). 외부 연결이 있고 읽기전용이 아니며 호출자의 계정이 조회될 때만 값이 있다 —
   * 그 밖(로컬 캘린더·읽기전용·계정 끊김)은 비어 기존 로컬 이동 경로를 그대로 탄다.
   */
  private Optional<ExternalConversion> resolveConversionTarget(long callerId, long calendarId) {
    var ext = calendarRepo.findExternalRef(calendarId).orElse(null);
    if (ext == null || ext.externalAccountId() == null || ext.readOnly()) {
      return Optional.empty();
    }
    return emailAccountRepo
        .findByIdAndUser(callerId, ext.externalAccountId())
        .map(acc -> new ExternalConversion(calendarId, acc, ext.externalId()));
  }

  /** 주최자 외 참석자(내부·외부 이메일 모두)가 한 명이라도 있는지 — 있으면 Outlook 으로 옮길 때 초대가 새어 나간다(WP-2155). */
  private boolean hasNonOrganizerAttendees(long eventId) {
    return attendeeRepo.existsNonOrganizer(eventId);
  }

  /**
   * 버전 비교 대상 행(WP-1920) — 반복 일정에 occurrenceDate 가 있고 그 회차의 override 행(「이 일정만」 고친 회차)이 이미 있으면 그 행의
   * updatedAt, 아니면 요청 id 의 행(cur)과 비교한다. 웹은 이미 고친 회차를 override 행 자기 id 로 가리키므로 보통 이 분기를 타지 않는다. 이
   * 분기는 화면을 연 뒤에 그 회차가 override 로 바뀐 경우(오래된 화면의 요청)나 웹이 아닌 호출자를 위한 것으로, 이때 마스터 기준 값이 통과해 조용히 덮어쓰지
   * 않고 정상적으로 409 가 나게 한다.
   */
  private CalendarEventResponse versionRow(
      long callerId, CalendarEventResponse cur, OffsetDateTime occurrenceDate) {
    if (occurrenceDate == null || cur.recurrenceRule() == null) {
      return cur;
    }
    return exceptionRepo
        .findOverrideEventId(cur.id(), occurrenceDate)
        .flatMap(overrideId -> repo.findById(callerId, overrideId))
        .orElse(cur);
  }

  /**
   * 기대 버전과 대상 행의 updatedAt 이 다르면 409(WP-1920). expected 가 null 이면(AI·MCP) 비교 대상 행(override 조회)도 읽지
   * 않고 바로 통과한다. 밀리초로 비교한다 — DB 는 마이크로초이고 클라이언트가 JSON 문자열을 돌려보낼 때 정밀도가 달라져도 거짓 충돌이 나지 않게 하려는 것.
   * updated_at 은 NOT NULL 이라 actual 의 null 은 고려하지 않는다.
   */
  private void requireVersion(
      long callerId,
      CalendarEventResponse cur,
      OffsetDateTime occurrenceDate,
      OffsetDateTime expectedUpdatedAt) {
    if (expectedUpdatedAt == null) {
      return;
    }
    OffsetDateTime actual = versionRow(callerId, cur, occurrenceDate).updatedAt();
    if (expectedUpdatedAt.toInstant().toEpochMilli() != actual.toInstant().toEpochMilli()) {
      throw new CalendarEventConflictException();
    }
  }

  /** 외부 쓰기 컨텍스트 조회 — 연동 계정·외부 id 가 모두 살아 있을 때만 외부 일정으로 본다. 읽기 전용. */
  private ExternalWriteCtx resolveExternalCtx(long callerId, CalendarEventResponse cur) {
    long id = cur.id();
    var ref = repo.findExternalRef(id).orElseThrow(() -> new CalendarEventNotFoundException(id));
    if (ref.externalAccountId() == null || ref.eventExternalId() == null) {
      return ExternalWriteCtx.local(cur.calendarId());
    }
    EmailAccountResponse acc =
        emailAccountRepo.findByIdAndUser(callerId, ref.externalAccountId()).orElse(null);
    return acc == null
        ? ExternalWriteCtx.local(cur.calendarId())
        : ExternalWriteCtx.synced(acc, ref.eventExternalId(), cur.calendarId(), cur.description());
  }

  /**
   * 일정 삭제 사전검증(#842) — delete 실행 경로와 동일한 술어(checkDeletable)를 쓰기 없이 수행하고, 확인 카드로는 지울 수 없는 외부 동기화 일정을
   * 거절한다(WP-3603).
   *
   * @throws CalendarEventNotFoundException 미존재 또는 비-owner(존재 은닉)
   * @throws ReadOnlyCalendarException 읽기전용 캘린더 소속 일정
   * @throws CalendarEventConflictException 고른 삭제 범위가 지금 일정의 반복 여부와 어긋남({@link
   *     #requireSameRecurrence})
   * @throws IllegalArgumentException THIS_AND_FOLLOWING 인데 occurrenceDate 누락, 반복 일정에 없는 회차
   * @throws ExternalCalendarWriteInTransactionException 외부 동기화 일정(확인 카드 경로 미지원, WP-3603)
   */
  @Transactional(readOnly = true)
  public void validateDeletable(
      long callerId, long id, EditScope scope, OffsetDateTime occurrenceDate) {
    if (checkDeletable(callerId, id, scope, occurrenceDate).external()) {
      throw new ExternalCalendarWriteInTransactionException();
    }
  }

  /**
   * 일정 삭제 술어 단일 정의(WP-3603) — validateDeletable(사전검증)과 delete(실행)가 공유한다. 쓰기 없이 판정하고 실행에 필요한 외부 쓰기
   * 컨텍스트를 돌려준다. 외부 일정 거절은 사전검증만 한다 — 화면에서의 삭제(트랜잭션 밖)는 Graph 로 지울 수 있어야 한다. 반드시 트랜잭션 안에서 호출.
   */
  private ExternalWriteCtx checkDeletable(
      long callerId, long id, EditScope scope, OffsetDateTime occurrenceDate) {
    requireOwner(callerId, id);
    requireOrganizer(callerId, id);
    requireWritableEvent(id);
    CalendarEventResponse target =
        repo.findById(callerId, id).orElseThrow(() -> new CalendarEventNotFoundException(id));
    requireDeletableScope(target, scope, occurrenceDate);
    return resolveExternalCtx(callerId, target);
  }

  /**
   * 일정 수정이 나중에 resolveCalendarId 로 잠글 캘린더를, 일정 행을 잠그기 전에 미리 잠근다(WP-2821). 대상은 resolveCalendarId 가
   * 받을 값과 같다 — 요청이 calendarId 를 주면 그 캘린더, 아니면 반복 일정의 THIS·THIS_AND_FOLLOWING 수정에서 시리즈 마스터의 현재
   * 캘린더(override 행이 새로 생기거나 새 마스터가 같은 캘린더에 들어간다). 그 밖의 수정은 캘린더를 다시 정하지 않으므로 잠그지 않는다(외부 캘린더 일정 수정이
   * 거짓 404 가 되지 않게). 잠금 없는 사전 조회로 정하므로, 일정이 없으면 건너뛰어 기존 코드가 늘 하던 404 를 내게 한다. 사전 조회와 행 잠금 사이에 대상이
   * 바뀌면 행 잠금 뒤 {@link #requirePreLockedCalendar} 가 409 로 끝낸다 — 새 캘린더를 행 잠금 뒤에 잠그면 삭제와 역순이 된다.
   *
   * @return 잠근 캘린더 id, 잠그지 않았으면 null
   */
  private Long lockCalendarBeforeEventRow(
      long callerId, long id, CalendarEventRequest req, EditScope scope) {
    Long calendarId = req.calendarId();
    if (calendarId == null) {
      Optional<CalendarEventResponse> current = repo.findById(callerId, id);
      if (current.isEmpty()) return null;
      if (!inheritsCalendar(current.get(), scope)) return null;
      calendarId = current.get().calendarId();
      // 상속한 캘린더는 사용자가 고른 게 아니다 — 그 캘린더 삭제가 먼저 끝났으면 404 대신 마스터가 옮겨 간 현재 캘린더(기본 캘린더)를 다시 읽어
      // 잠근다. 요청이 직접 지정한 캘린더는 아래에서 그대로 404 가 된다.
      if (calendarService.tryLockCalendarForEventWrite(callerId, calendarId)) return calendarId;
      Optional<CalendarEventResponse> reread = repo.findById(callerId, id);
      if (reread.isEmpty()) return null;
      calendarId = reread.get().calendarId();
    }
    calendarService.lockCalendarForEventWrite(callerId, calendarId);
    return calendarId;
  }

  /** 수정이 일정의 현재 캘린더를 이어받아 새 행을 만드는가 — 반복 일정의 THIS·THIS_AND_FOLLOWING(오버라이드·새 마스터). */
  private static boolean inheritsCalendar(CalendarEventResponse event, EditScope scope) {
    return event.recurrenceRule() != null && scope != EditScope.ALL;
  }

  /**
   * 행 잠금 뒤 다시 본 일정이 미리 잠근 캘린더와 같은 캘린더를 쓰는지 확인한다(WP-2821). 사전 조회와 행 잠금 사이에 다른 수정이 일정을 옮기거나 반복으로 바꿨으면
   * resolveCalendarId 가 새 캘린더를 행 잠금 뒤에 잠가 삭제와 교착할 수 있으므로, 그 전에 409(다시 불러와 저장)로 끝낸다.
   */
  private static void requirePreLockedCalendar(
      CalendarEventRequest req, EditScope scope, CalendarEventResponse target, Long locked) {
    if (req.calendarId() != null) return; // 요청이 지정한 캘린더는 이미 그대로 잠갔다
    Long needed = inheritsCalendar(target, scope) ? target.calendarId() : null;
    if (needed != null && !needed.equals(locked)) throw new CalendarEventConflictException();
  }

  /**
   * 원본 행을 잠그고 다시 읽어 회차 식별자를 재검증한 뒤 돌려준다 — 로컬 수정의 쓰기 tx 첫 단계(WP-761). 삭제는 {@link #lockAndReread} 뒤에
   * 반복 어긋남부터 보고 같은 재검증을 한다(WP-3558).
   *
   * <p>사전검증(checkUpdatable/checkDeletable)은 잠금 없이 별도 tx 에서 돌아, 같은 회차를 동시에 나누거나 지우는 요청이 모두 통과했다.
   * 잠금으로 차례를 세우면 늦은 쪽은 앞선 쪽이 잘라 둔 RRULE 을 읽고, 차례로 보냈을 때처럼 「반복 일정에 없는 회차」 400 을 받는다.
   */
  private LockedTarget lockAndRecheckOccurrence(
      long callerId,
      long id,
      EditScope scope,
      OffsetDateTime occurrenceDate,
      boolean shiftRequest) {
    LockedTarget locked = lockAndReread(callerId, id);
    requireOccurrenceDateIfRecurring(locked.target(), scope, occurrenceDate, shiftRequest);
    return locked;
  }

  /**
   * 원본 행을 잠그고 다시 읽는다. 잠금은 {@link #lockSeriesFor} 가 시리즈 순서 규칙(마스터 → override)대로 건다. 잠근 마스터 회차를 함께
   * 돌려줘, 호출자(#816 삭제 갈래)가 같은 역조회를 잠금 밖에서 다시 하지 않게 한다.
   */
  private LockedTarget lockAndReread(long callerId, long id) {
    Optional<MasterOccurrence> master = lockSeriesFor(id, true);
    CalendarEventResponse target =
        repo.findById(callerId, id).orElseThrow(() -> new CalendarEventNotFoundException(id));
    return new LockedTarget(target, master);
  }

  /**
   * 잠그고 다시 읽은 대상 행과, 그 행이 override 일정이면 잠금 단계에서 찾아 잠근 마스터 회차(아니면 empty).
   *
   * @param target 잠금 뒤 다시 읽은 대상 일정
   * @param master id 가 override 일정일 때의 (마스터 id, 원래 회차 시작) — 마스터 행은 이미 {@code FOR UPDATE} 로 잠겨 있다
   */
  private record LockedTarget(CalendarEventResponse target, Optional<MasterOccurrence> master) {}

  /**
   * 일정 id 가 속한 시리즈의 행을 <b>마스터 → override</b> 순으로 {@code FOR UPDATE} 잠그고, 잠근 마스터 회차를 돌려준다(WP-1737).
   *
   * <p>잠금 순서 규칙: 한 시리즈의 행은 어느 경로든 항상 마스터를 먼저, override(고친 회차) 행을 나중에 잠근다. 마스터 경유 「이 회차만 수정」·노트
   * 잇기(noteKeyForWrite)는 마스터를 먼저 잡고 override 행을 나중에 고치므로, override id 로 들어온 수정·삭제가 override 를 먼저
   * 잡으면 서로 역순으로 기다려 교착(40P01)이 났다. 이 규칙을 이 메서드 한 곳에만 두고, 시리즈 행을 잠그는 경로는 모두 여기를 거친다.
   *
   * <p>대가(의도한 것): override id 로 들어온 수정·삭제도 이제 시리즈 마스터에 {@code FOR UPDATE} 를 잡는다 — 같은 시리즈의 마스터 수정·노트
   * 잇기/풀기와 차례로 선다(동시성이 조금 줄지만 교착보다 낫다).
   *
   * <p>id 가 override 가 아니면(일반·마스터·마스터가 이미 지워진 고아 override) 자기 행만 잠근다 — 같은 행을 두 번 잠그지 않는다. 마스터 역조회는
   * 잠글 행을 정하려고 잠그기 전에 한 번 하고, 잠근 뒤 한 번 더 해 같은지 본다 — 잠금을 기다리는 사이 예외 행(override ↔ 회차 매핑)이 바뀌었으면 낡은
   * 매핑으로 다른 날짜의 회차를 취소하지 않도록 409 로 끝낸다(다시 잠그면 이미 쥔 잠금과 순서가 꼬일 수 있어 다시 시도는 사용자에게 맡긴다). 바뀐 행 내용은 호출자가
   * 잠근 뒤 다시 읽어 확인한다.
   *
   * @param id 수정·삭제·노트 대상 일정 id
   * @param lockOverrideRow override 일 때 마스터 다음에 id 행도 잠글지 — 노트 잇기는 마스터 키에만 쓰므로 false(마스터만 잠금), 일정
   *     수정·삭제는 id 행을 고치므로 true. 어느 쪽이든 마스터 → override 순서는 지켜진다
   * @return id 가 override 면 잠근 (마스터 id, 원래 회차 시작), 아니면 empty
   */
  private Optional<MasterOccurrence> lockSeriesFor(long id, boolean lockOverrideRow) {
    Optional<MasterOccurrence> master = exceptionRepo.findMasterOccurrenceByOverride(id);
    if (master.isEmpty()) {
      repo.lockForUpdate(id);
      return master;
    }
    repo.lockForUpdate(master.get().eventId());
    if (lockOverrideRow) {
      repo.lockForUpdate(id);
    }
    // 잠근 뒤 역조회를 다시 한다 — 마스터 잠금을 기다리는 사이 앞선 요청이 이 override 의 회차 매핑을 바꾸거나 없앴으면(취소 전환·시리즈 자르기 등)
    // 잠그기 전에 읽은 매핑은 낡았다. 호출자(#816 삭제 갈래)가 그 매핑으로 회차를 취소하므로 그대로 쓰지 않고 409 로 끝낸다.
    if (!exceptionRepo.findMasterOccurrenceByOverride(id).equals(master)) {
      throw new IllegalStateException("다른 요청과 동시에 일정이 바뀌어 처리하지 못했습니다. 다시 시도해 주세요");
    }
    return master;
  }

  /**
   * 삭제 범위 검증 — 사전검증과 잠금 뒤 삭제가 함께 쓴다. 반복 어긋남(409)을 회차 식별자 검증(400)보다 먼저 본다: 반복이 된 일정의 「이 일정만」은 충돌로
   * 알려야 한다(WP-3558).
   */
  private void requireDeletableScope(
      CalendarEventResponse target, EditScope scope, OffsetDateTime occurrenceDate) {
    requireSameRecurrence(target, scope, occurrenceDate);
    requireOccurrenceDateIfRecurring(target, scope, occurrenceDate);
  }

  /**
   * 삭제 범위를 고른 화면이 본 일정과 지금 일정이 「반복인가」에서 어긋나면 409 로 막는다(WP-3558). 반복이 꺼진 일정의 회차 삭제를 그대로 두면 남은 단일 일정이
   * 통째로 사라진다. 범위 없음·ALL 은 사용자가 전체를 고른 것이라 통과하고, 떼어 낸 회차(override)의 삭제는 회차 날짜 없이 오므로 통과한다. 외부 동기화
   * 일정은 회차마다 따로 저장된 단일 행이라 회차 날짜가 함께 와도 고른 그 회차만 지워지므로 보지 않는다.
   */
  private static void requireSameRecurrence(
      CalendarEventResponse target, EditScope scope, OffsetDateTime occurrenceDate) {
    if (scope == null || scope == EditScope.ALL || target.external()) return;
    boolean recurring = isRecurring(target);
    if (!recurring && occurrenceDate != null) {
      throw new CalendarEventConflictException(
          "지금은 반복 일정이 아니어서 고른 회차만 지울 수 없습니다. 최신 내용을 확인한 뒤 다시 삭제해 주세요.");
    }
    if (recurring && scope == EditScope.THIS && occurrenceDate == null) {
      throw new CalendarEventConflictException(
          "지금은 반복 일정이어서 지울 회차나 범위를 골라야 합니다. 최신 내용을 확인한 뒤 다시 삭제해 주세요.");
    }
  }

  /** 삭제·범위 없는 전체 교체처럼 이동이 아닌 호출이 쓰는 형태 — 이동이 아닐 때만 취소 회차를 그대로 통과시킨다. */
  private void requireOccurrenceDateIfRecurring(
      CalendarEventResponse target, EditScope scope, OffsetDateTime occurrenceDate) {
    requireOccurrenceDateIfRecurring(target, scope, occurrenceDate, false);
  }

  /**
   * 회차 식별자 필요 여부 판정 — doUpdateLocal/doDeleteLocal 의 분기 조건을 그대로 미러링한다. 단일 일정은 마스터 행 전체를 다루므로
   * occurrenceDate 가 필요 없다. scope=ALL 은 occurrenceDate 없이도 쓰므로(시리즈 전체 삭제) 요구하지 않되, 주면 실제 회차여야 한다 —
   * 「전체 일정」 끌어 옮기기가 그 회차로 이동량을 계산한다(WP-1915 반려 3).
   *
   * <p>#816 의 "오버라이드 일정 직접 삭제" 경로도 이 조건에 포섭된다 — 오버라이드 일정은 withoutRecurrence 로 만들어져
   * recurrenceRule=null 이기 때문.
   *
   * @param shiftRequest 「전체 일정」 끌어 옮기기 요청인지 — 옮길 때만 취소 회차 거절을 한다(WP-1927). 삭제·범위 없는 전체 교체는
   *     occurrenceDate 를 기준일로만 쓰므로 취소 회차도 그대로 통과시킨다.
   */
  private void requireOccurrenceDateIfRecurring(
      CalendarEventResponse target,
      EditScope scope,
      OffsetDateTime occurrenceDate,
      boolean shiftRequest) {
    if (target.recurrenceRule() == null) {
      return;
    }
    // scope=ALL 은 occurrenceDate 없이도 온다 — 시리즈 전체 삭제·범위 없는 전체 교체가 그 형태라 필수로 요구하지 않는다.
    // 주면 실제 회차여야 한다 — 여기서 잡지 않으면 실행(lockAndRecheckOccurrence)에서야 400 이 나 확인 카드
    // (validateUpdatable)와 어긋난다(WP-1915 반려 3).
    if (scope == EditScope.ALL && occurrenceDate == null) {
      return;
    }
    requireOccurrenceDate(scope, occurrenceDate);
    // 반복 규칙으로 실제 생기는 회차여야 한다(WP-541) — 아니면 수정은 엉뚱한 날짜에 독립 일정을, 삭제는 아무 회차에도 닿지 않는
    // 예외 행을 만들었다.
    if (!expander.producesOccurrence(
        target.recurrenceRule(), target.startsAt(), occurrenceDate.toInstant())) {
      throw new IllegalArgumentException("반복 일정에 없는 회차입니다. 회차 날짜(occurrenceDate)를 확인해 주세요");
    }
    // 이미 취소된 회차는 「전체 일정」 이동의 기준이 될 수 없다(WP-1927) — 취소를 출발점으로 삼으면 이동량이 그 회차에 다시 붙어
    // 취소 기록이 어긋나고, 시리즈가 사라진 회차를 기준으로 전체가 밀린다. 사전검증과 실행 두 곳이 같은 술어를 쓰므로 확인 카드와
    // 실행의 판정이 어긋나지 않는다(WP-1915 반려 3).
    if (shiftRequest && exceptionRepo.isCancelled(target.id(), occurrenceDate)) {
      throw new IllegalArgumentException("취소된 회차는 옮길 수 없습니다 — 회차 날짜를 확인해 주세요");
    }
  }

  /** override 색 검증 — null 은 상속(허용), 값이 있으면 팔레트 키만 허용. */
  private void validateColorOverride(String color) {
    if (color != null && !com.workplace.calendar.CalendarPalette.isValid(color)) {
      throw new IllegalArgumentException("허용되지 않은 색입니다: " + color);
    }
  }

  /**
   * calendarId resolve — null 이면 기본 캘린더, 지정이면 소유 + 쓰기가능 검증 후 그대로.
   *
   * <p>일정 생성/이동 공통 chokepoint. 읽기전용 외부 컨테이너는 owner_id = 동기화 유저이므로 소유 검증만으론 막히지 않는다.
   * requireWritableCalendar 가 추가로 is_read_only 를 확인하여 ReadOnlyCalendarException(409) 을 던진다.
   */
  private long resolveCalendarId(long callerId, Long calendarId) {
    if (calendarId == null) {
      return calendarService.ensureDefault(callerId);
    }
    // WP-2821: 이동·새 마스터 insert 직전에 행을 잠가 캘린더 삭제와 직렬화한다(없으면 404). 호출 경로 모두 쓰기 tx 안이다.
    calendarService.lockCalendarForEventWrite(callerId, calendarId);
    calendarService.requireWritableCalendar(callerId, calendarId);
    return calendarId;
  }

  /** 반복 일정의 THIS/THIS_AND_FOLLOWING 는 회차 식별자(occurrenceDate)가 필수 — 누락 시 400. */
  private static void requireOccurrenceDate(EditScope scope, OffsetDateTime occurrenceDate) {
    if (occurrenceDate == null) {
      throw new IllegalArgumentException("반복 일정의 이 일정만/이후 일정 변경에는 회차 날짜(occurrenceDate)가 필요합니다");
    }
  }

  /** 오버라이드 일정은 단일 일정이어야 하므로 RRULE 을 제거한 요청 복제. calendarId 는 보존. */
  private static CalendarEventRequest withoutRecurrence(CalendarEventRequest req) {
    return new CalendarEventRequest(
        req.title(),
        req.description(),
        req.startsAt(),
        req.endsAt(),
        req.allDay(),
        req.location(),
        req.color(),
        req.reminderMinutes(),
        null,
        null, // 오버라이드 일정은 단일이므로 참석자 인수 제거
        req.calendarId(), // calendarId 보존 — resolve 는 호출측에서 수행
        req.tagIds(),
        req.showAs(),
        req.baseTagIds());
  }

  /**
   * RRULE 쓰기 검증 — 비어있지 않으면 파싱 시도(잘못된 규칙→IllegalArgumentException→400). null/공백은 단일 일정이라 통과. 시작과 함께
   * 넘겨 시작보다 이른 UNTIL 도 거절한다(WP-746).
   */
  private void validateRecurrence(String recurrenceRule, OffsetDateTime startsAt) {
    if (recurrenceRule != null && !recurrenceRule.isBlank()) {
      expander.validate(recurrenceRule, startsAt);
    }
  }

  /** 이어받은 규칙을 얼마나 옮길지 알 수 없는 「전체 일정」 이동의 거절 문구(WP-3351). */
  private static final String MOVE_NEEDS_OCCURRENCE_MESSAGE =
      "반복 일정 전체의 시작을 바꾸려면 옮길 회차의 원래 시작 시각(occurrenceDate)을 함께 보내거나 반복 규칙(recurrenceRule)을 직접 지정해 주세요";

  /**
   * 요청의 반복 규칙을 대상 행 기준으로 푼다(WP-3351). 결과의 null 은 「반복 없음」이다.
   *
   * <ul>
   *   <li>안 보냄(null): 대상이 반복이고 「이 일정만」이 아니면 대상의 규칙을 이어 쓴다. 「이후 모든 일정」은 옮긴 만큼 UNTIL·요일·날짜도 함께 옮긴다 —
   *       그대로 두면 마지막 회차가 UNTIL 밖으로 밀리거나 옮긴 날에 일정이 없다. 「전체 일정」은 호출자가 같은 {@link #seriesShift} 로 옮긴다.
   *       「전체 일정」인데 occurrenceDate 없이 시작이 바뀌면 새 시작이 어느 회차의 것인지 알 수 없어 거절한다.
   *   <li>끄기(빈 문자열): null 로 바꾼다.
   * </ul>
   *
   * @throws IllegalArgumentException 이어받은 규칙이 「이후 모든 일정」의 이동량을 따라갈 수 없음(예: 매월 첫 월요일을 화요일로), 또는 「전체
   *     일정」의 시작을 바꾸면서 occurrenceDate 를 빼 이동량을 알 수 없음
   */
  private CalendarEventRequest withResolvedRecurrence(
      CalendarEventRequest req,
      CalendarEventResponse target,
      EditScope scope,
      OffsetDateTime occurrenceDate) {
    String rule = req.recurrenceRule();
    if (rule != null) {
      return rule.isBlank() ? req.withRecurrenceRule(null) : req;
    }
    if (target.recurrenceRule() == null || scope == EditScope.THIS) {
      return req;
    }
    if (scope == EditScope.ALL
        && occurrenceDate == null
        && !target.startsAt().isEqual(req.startsAt())) {
      throw new IllegalArgumentException(MOVE_NEEDS_OCCURRENCE_MESSAGE);
    }
    CalendarEventRequest inherited = req.withRecurrenceRule(target.recurrenceRule());
    // 옮기지 않은 수정(제목 등)은 맞출 것이 없다 — 시리즈 전개 견적을 돌리지 않는다. 규칙 검증은 checkUpdatable 이 한다.
    if (scope != EditScope.THIS_AND_FOLLOWING || occurrenceDate.isEqual(req.startsAt())) {
      return inherited;
    }
    // 옮기는 회차(이 회차부터 남은 횟수)만 견본다 — 그대로 남는 앞 회차 때문에 옮길 수 있는 이동을 막지 않는다.
    String tail = withRemainingCount(target, inherited, occurrenceDate).recurrenceRule();
    String shifted =
        seriesShift(occurrenceDate, tail, Duration.between(occurrenceDate, req.startsAt()))
            .recurrenceRule();
    // 횟수는 시리즈 전체 값으로 되돌린다 — 남은 횟수로 줄이는 일은 쓰기(updateFollowing)가 한 번만 한다.
    Integer total = RecurrenceExpander.countOf(inherited.recurrenceRule());
    return inherited.withRecurrenceRule(
        total == null ? shifted : RecurrenceExpander.withCount(shifted, total));
  }

  /**
   * 「전체 일정」 + occurrenceDate + 반복을 끄지 않음 — 대상 행을 읽기 전에 알 수 있는 이동 요청의 세 조건(WP-1915 반려 2).
   * checkUpdatable 은 이 조건일 때만 RRULE 검증을 대상 행 읽기 뒤로 미룬다 — 그때만 이동 뒤 조합(새 시작 + 옮긴 UNTIL)으로 검증할 수 있다.
   * 대상이 반복 행인지는 호출자가 본다.
   *
   * <p>반드시 규칙을 풀기 <b>전</b> 요청을 넘긴다(WP-3351) — 규칙 null(안 보냄)은 기존 반복을 이어 옮기는 요청이고, 빈 문자열만 끄기다.
   */
  private static boolean isShiftRequest(
      EditScope scope, OffsetDateTime occurrenceDate, CalendarEventRequest req) {
    return scope == EditScope.ALL
        && occurrenceDate != null
        && (req.recurrenceRule() == null || !req.recurrenceRule().isBlank());
  }

  /**
   * 이동량이 실제로 있는 「전체 일정」 이동 요청 — 취소 회차 거절(WP-1927)은 이 경우에만 한다(WP-1927 리뷰 후속). 이동량 0 인 scope=ALL
   * 수정(제목·규칙만 바꾸는 AI·MCP {@code update_event} 경로)에서는 occurrenceDate 가 기준일일 뿐이라 취소된 회차도 무리없이 기준이 된다
   * — 옮기지도 않는데 거절하면 그 자리의 제목·규칙을 고칠 수 없다.
   *
   * <p>취소 회차 거절 말고 나머지 이동 판정(이동 뒤 규칙 검증·마스터 밀기)은 이동량 0 이어도 {@link #isShiftRequest} 를 그대로 쓴다 — 0 이동도
   * 규칙 후보 견적 검증은 거치기 때문이다.
   */
  private static boolean isMovingShiftRequest(
      EditScope scope, OffsetDateTime occurrenceDate, CalendarEventRequest req) {
    return isShiftRequest(scope, occurrenceDate, req)
        && req.startsAt() != null
        && !Duration.between(occurrenceDate, req.startsAt()).isZero();
  }

  /**
   * 「전체 일정」 이동이 실제로 일어나는 요청인지의 공통 판정 — 대상이 반복 행이고 {@link #isShiftRequest} 일 때만 마스터를 민다. 하나라도 아니면
   * 요청을 그대로 쓴다(범위 없는 전체 교체·반복 해제·occurrenceDate 없는 ALL). req 는 {@link #isShiftRequest} 와 같이 규칙을 풀기
   * 전 요청이다.
   *
   * <p>doUpdateLocal 의 이동 분기와 checkUpdatable 의 이동 뒤 규칙 검증이 같은 기준을 쓰게 하려 한 것이다 — 한쪽만 알면 검증과 실행이 어긋나
   * 죽은 안전망이 된다(WP-1915 반려 2·3).
   */
  private static boolean isShiftedAllScope(
      CalendarEventResponse target,
      CalendarEventRequest req,
      EditScope scope,
      OffsetDateTime occurrenceDate) {
    return target.recurrenceRule() != null && isShiftRequest(scope, occurrenceDate, req);
  }

  /**
   * 「전체 일정」 이동이 마스터에 적용된 뒤의 (시작, RRULE) — 대상 회차를 occurrenceDate 에서 req.startsAt 으로 옮긴 만큼 기준일을
   * 밀고(WP-1915 반려 1), 규칙은 이동량을 따라가는 후보 중 전개 견적 검증에 통과한 것을 쓴다(WP-1927).
   *
   * <p>후보 1 은 UNTIL 만 옮긴 원문 — 요일·날짜 파트가 없는 규칙은 전개가 DTSTART 에 묶여 이동량을 그대로 따른다. 후보 2 는 {@link
   * RecurrenceExpander#shiftRule} 로 BYDAY·BYMONTHDAY 까지 옮긴 규칙(옮길 수 없는 이동이면 없음). 두 후보를 모두 {@link
   * RecurrenceExpander#shiftsBy} 로 견본 뒤 통과한 것을 쓰고, 둘 다 탈락하면 IllegalArgumentException — 회차가 이동량과
   * 어긋나는 규칙을 그대로 쓰면 앞 회차가 사라지고 새 회차가 생긴다.
   *
   * <p>사전검증(checkUpdatable)과 실행(shiftAllScope)이 이 메서드 하나를 공유하므로 확인 카드와 실행의 판정이 어긋나지 않는다 (WP-1915 반려
   * 2·3 의 원칙).
   *
   * @param oldStart 옮길 시리즈의 첫 회차 — 「전체 일정」은 마스터 시작, 「이후 모든 일정」은 나누는 회차(WP-3351)
   * @param oldRule 이동 전 규칙
   * @param delta 끌어 옮긴 회차의 이동량
   */
  private SeriesShift seriesShift(OffsetDateTime oldStart, String oldRule, Duration delta) {
    OffsetDateTime newStart = oldStart.plus(delta);
    // 후보 1 — UNTIL 만 옮긴 원문.
    String candidate1 = RecurrenceExpander.shiftUntil(oldRule, delta);
    // 후보 2 — 요일·날짜 파트까지 옮긴 규칙. 옮길 수 없는 이동(nth 요일 등)이면 후보를 만들지 않고
    // 후보 1 의 견적 검증으로 넘긴다 — 후보 1 이 맞는 이동(예: 같은 요일에 3시간 밀기)은 그대로 통과한다.
    String candidate2 = null;
    try {
      candidate2 = RecurrenceExpander.shiftRule(oldRule, delta, newStart);
    } catch (IllegalArgumentException unshiftable) {
      // 후보 2 없음 — 아래 후보 1 검증이 곧 판정이다.
    }
    if (expander.shiftsBy(oldRule, oldStart, candidate1, newStart, delta)) {
      return new SeriesShift(newStart, candidate1);
    }
    if (candidate2 != null
        && !candidate2.equals(candidate1)
        && expander.shiftsBy(oldRule, oldStart, candidate2, newStart, delta)) {
      return new SeriesShift(newStart, candidate2);
    }
    throw new IllegalArgumentException(RecurrenceExpander.SHIFT_RULE_MESSAGE);
  }

  /** 이동이 마스터에 적용된 뒤의 시작·규칙 한 짝. */
  private record SeriesShift(OffsetDateTime start, String recurrenceRule) {}

  /**
   * 「전체 일정」(scope=ALL) + occurrenceDate — 대상 회차를 occurrenceDate 에서 req.startsAt 으로 옮긴 만큼만 마스터 기준일을
   * 밀어 시리즈 전체를 같은 양만큼 이동시킨다(WP-1915). 마스터를 끌린 날짜로 재기준하면 앞 회차가 사라지고 새 회차가 생긴다.
   *
   * <p>기간은 요청 본문의 길이를 따른다 — 시리즈 길이를 함께 바꿀 수 있어서다.
   *
   * <p>여기서 회차 검사·RRULE 재검증을 하지 않는다(WP-1915 반려 2·3): 회차는 requireOccurrenceDateIfRecurring 가 사전검증과 잠금
   * 뒤 재검증에서 보고, 규칙은 checkUpdatable 이 {@link #seriesShift} 로 만든 이동 뒤 조합으로 본다. 두 곳에서 한 번씩만 검사해야 확인
   * 카드와 실행이 어긋나지 않는다.
   */
  private CalendarEventRequest shiftAllScope(
      CalendarEventResponse master, CalendarEventRequest req, OffsetDateTime occurrenceDate) {
    SeriesShift shift =
        seriesShift(
            master.startsAt(),
            req.recurrenceRule(),
            Duration.between(occurrenceDate, req.startsAt()));
    OffsetDateTime newEnd = shift.start().plus(Duration.between(req.startsAt(), req.endsAt()));
    return new CalendarEventRequest(
        req.title(),
        req.description(),
        shift.start(),
        newEnd,
        req.allDay(),
        req.location(),
        req.color(),
        req.reminderMinutes(),
        shift.recurrenceRule(),
        req.attendeeUserIds(),
        req.calendarId(),
        req.tagIds(),
        req.showAs(),
        req.baseTagIds());
  }

  /**
   * 「전체 일정」 이동 때 시리즈에 딸린 것들을 같은 이동량만큼 함께 옮긴다(WP-1927) — ① 취소·오버라이드 예외 키, ② 회차 노트 연결 키, ③ 오버라이드 별도
   * 일정의 시작·종료(이어서 리마인더 재무장), ④ 그 일정의 참석자 알림·응답 초기화·변경 발행(WP-1927 리뷰 후속 — 마스터 시간 변경과 같게 옮긴 일정마다).
   * 이동하지 않으면 예외 키가 옛날짜에 남아 취소했던 회차가 되살아나고, 오버라이드 일정과 회차 노트가 어느 회차에도 붙지 않으며, 옮긴 일정의 참석자는 바뀐 시각을 알지
   * 못한다.
   *
   * <p>반복이 아닌 일정·이동이 아닌 ALL 편집에서는 부르지 않는다(호출자가 {@link #isShiftedAllScope} 로 가른다). 마스터 {@code
   * repo.update} 와 같은 tx 안에서만 불려 부분 적용을 남기지 않는다.
   *
   * @param callerId 이동을 요청한 사용자 — 옮긴 오버라이드 일정의 알림·응답 초기화·변경 발행에도 같다(오버라이드는 마스터와 같은 주인)
   */
  private void shiftOccurrenceArtifacts(long callerId, long masterId, Duration delta) {
    if (delta == null || delta.isZero()) {
      return;
    }
    // ① 예외 행 키 — 취소는 키만 옮기면 되고, 오버라이드는 ③ 과 함께 옮긴다.
    exceptionRepo.shiftOccurrenceDates(masterId, delta);
    // ② 회차 노트 연결 키 — 회차 없는 단일 일정 연결(occurrence_start null)은 저장소가 건드리지 않는다.
    noteRepo.shiftOccurrenceStarts(masterId, delta);
    // ③ 오버라이드 별도 일정 — 키만 옮기고 시각을 두면 그 회차 자리에 옛 날짜 일정이 하나 더 남는다.
    List<Long> overrides = exceptionRepo.overrideEventIds(masterId);
    if (overrides.isEmpty()) {
      return;
    }
    repo.shiftTimes(overrides, delta);
    // 리마인더는 옮긴 뒤의 시각으로 다시 건다 — 그대로 두면 발화 시각이 옛날짜에 남는다. 오버라이드 일정은 마스터와 같은 주인이므로
    // 마스터 owner 로 읽는다(쓰기 가드는 이미 통과한 상태).
    long owner =
        repo.findOwnerId(masterId).orElseThrow(() -> new CalendarEventNotFoundException(masterId));
    for (long overrideId : overrides) {
      CalendarEventResponse moved =
          repo.findById(owner, overrideId)
              .orElseThrow(() -> new CalendarEventNotFoundException(overrideId));
      // 오버라이드 일정은 항상 단일 일정이라 규칙은 null — 시작 시각 기준으로 리마인더를 다시 무장한다.
      applyReminder(overrideId, moved.reminderMinutes(), moved.startsAt(), null, true);
      // 옮긴 일정의 참석자에게도 마스터 시간 변경과 같이 알린다(WP-1927 리뷰 후속) — 이동량이 0이 아닌 곳에서만 오므로 시간은 항상
      // 바뀌었고(장소는 이동하지 않는다), 알림과 함께 응답을 「응답 필요」로 되돌려 새 시각에 다시 답하게 한다. 변경 발행은 이 일정의
      // 참석자에게도 갱신을 보내기 위한 것이다(변경 전 명단은 이동으로 바뀌지 않는다).
      noticeIfRescheduled(callerId, overrideId, true, false, true);
      publishEventChanged(
          ResourceChangedEvent.OP_UPDATED,
          overrideId,
          owner,
          internalAttendeeIds(overrideId),
          callerId);
    }
  }

  /**
   * 리마인더 반영(#705) — null 이면 제거. 값이 있으면 리드타임이 바뀌었거나 scheduleChanged(시작시각/RRULE 변경)인 경우에만
   * next_fire_at 을 재계산한다 — 그 외(리마인더와 무관한 필드만 수정)에는 기존 스케줄을 그대로 유지해 이미 발화한 리마인더가 재편집만으로 다시 울리는 것을
   * 막는다(중복 발화 방지, 기존 upsert 의 "lead 변경 시에만 재무장" 취지 계승).
   */
  private void applyReminder(
      long eventId,
      Integer reminderMinutes,
      OffsetDateTime startsAt,
      String recurrenceRule,
      boolean scheduleChanged) {
    if (reminderMinutes == null) {
      reminderRepo.deleteByEvent(eventId);
      return;
    }
    var existing = reminderRepo.findByEvent(eventId);
    boolean needsRecompute =
        scheduleChanged || existing.isEmpty() || existing.get().leadMinutes() != reminderMinutes;
    OffsetDateTime nextFireAt =
        needsRecompute
            ? computeInitialNextFireAt(eventId, startsAt, recurrenceRule, reminderMinutes)
            : existing.get().nextFireAt();
    reminderRepo.upsert(eventId, reminderMinutes, nextFireAt);
  }

  /**
   * 리마인더 (재)설정 시 next_fire_at 계산(#705). 단발 일정은 시작시각 그대로 사용(과거여도 즉시 발화 허용 — 기존 동작 유지). 반복 일정은 "아직
   * 시작하지 않은" 가장 이른 미제외(취소/오버라이드 아닌) 회차를 now() 기준으로 찾는다 — 이미 지나간 과거 회차들까지 소급 발화하지 않기 위함(마스터 시작이 미래면
   * 그 첫 회차, 이미 시작된 시리즈면 다음 회차).
   */
  private OffsetDateTime computeInitialNextFireAt(
      long eventId, OffsetDateTime startsAt, String recurrenceRule, int leadMinutes) {
    if (recurrenceRule == null || recurrenceRule.isBlank()) {
      return startsAt.minusMinutes(leadMinutes);
    }
    OffsetDateTime now = OffsetDateTime.now();
    OffsetDateTime anchor = startsAt.isAfter(now) ? startsAt.minusSeconds(1) : now;
    Set<Instant> excluded =
        exceptionRepo.occurrencesByEvent(List.of(eventId)).getOrDefault(eventId, Set.of());
    return expander
        .nextOccurrenceAfter(recurrenceRule, startsAt, anchor, excluded)
        .map(occ -> occ.minusMinutes(leadMinutes))
        .orElse(null);
  }

  /** 읽기전용(외부 동기화) 컨테이너 소속 이벤트는 로컬 변경 불가 — 동기화만 관리. requireOwner 통과 후 호출. */
  private void requireWritableEvent(long eventId) {
    if (repo.isEventCalendarReadOnly(eventId)) {
      throw new ReadOnlyCalendarException(eventId);
    }
  }

  /** owner 검증 — 미존재/비-owner 모두 404(존재 은닉). 쓰기 경로(수정/삭제)에서만 사용. */
  private void requireOwner(long callerId, long id) {
    long ownerId = repo.findOwnerId(id).orElseThrow(() -> new CalendarEventNotFoundException(id));
    if (ownerId != callerId) {
      throw new CalendarEventNotFoundException(id);
    }
  }

  /**
   * 주최자 검증(WP-200) — 다른 사람이 주최한 미팅은 내 캘린더의 동기화 사본(owner=나)이어도 수정·삭제를 막는다. 소유자 검증만으로는 이 사본의 시간 수정이
   * 통과해 주최자 사본과 시작시각이 어긋나며 같은 미팅이 두 번 보였다.
   *
   * <p>막는 경우: 내 역할이 ATTENDEE 이거나, 주최자가 나 아닌 다른 내부 사용자. 주최자가 외부 이메일이고 내 행이 없으면 허용한다 — 동기화는 계정 이메일과
   * 정확히 같은 주소만 나로 매칭하므로, 별칭(UPN·보조 SMTP)으로 온 내 미팅이 외부 주최자로 저장될 수 있다(내 미팅을 못 고치게 막지 않기 위함). 참석자 행이
   * 없는 일정(V89 이전 생성분)도 소유자 검증만으로 허용. requireOwner 뒤에 호출한다.
   */
  private void requireOrganizer(long callerId, long id) {
    if (attendeeRepo.isNonOrganizer(id, callerId)) {
      throw new EventNotOrganizerException();
    }
  }

  /**
   * 초대할 내부 참석자와 RSVP 초기값(WP-1112) — null·주최자 본인·중복을 빼고 요청 순서대로. AGENT 는 ACCEPTED, 그 밖(없는 id 포함)은
   * NEEDS_ACTION. 사람 종류는 한 번에 조회한다.
   */
  private Invitees invitees(long callerId, List<Long> userIds) {
    List<Long> ids =
        userIds.stream()
            .filter(Objects::nonNull)
            .filter(uid -> uid != callerId)
            .distinct()
            .toList();
    Set<Long> agents =
        userRepo.findByIds(ids).stream()
            .filter(u -> "AGENT".equals(u.kind()))
            .map(UserResponse::id)
            .collect(Collectors.toSet());
    Map<Long, String> rsvp = new LinkedHashMap<>();
    for (Long uid : ids) rsvp.put(uid, agents.contains(uid) ? "ACCEPTED" : "NEEDS_ACTION");
    return new Invitees(rsvp, agents);
  }

  /** 초대할 참석자(요청 순서) → RSVP 초기값과, 그중 AGENT. */
  private record Invitees(Map<Long, String> rsvp, Set<Long> agents) {}

  /** 새로 들어간 HUMAN 참석자에게만 초대 알림 이벤트를 낸다 — AGENT 와 이미 참석자였던 사람은 빼고, 요청 순서대로. */
  private void publishInvited(long eventId, long callerId, Invitees invitees, Set<Long> added) {
    for (Long uid : invitees.rsvp().keySet()) {
      if (added.contains(uid) && !invitees.agents().contains(uid)) {
        eventPublisher.publishEvent(new CalendarAttendeeInvitedEvent(eventId, uid, callerId));
      }
    }
  }

  /** 사용자 kind == 'AGENT' 여부 판정 — 초대 참석자 RSVP 초기값 결정에 사용. 존재하지 않는 userId 면 false(비공개 404 유지). */
  private boolean isAgent(long userId) {
    return userRepo.findById(userId).map(UserResponse::kind).map("AGENT"::equals).orElse(false);
  }
}
