package com.workplace.calendar.service;

import com.workplace.calendar.CalendarPalette;
import com.workplace.calendar.repository.CalendarTagRepository;
import com.workplace.calendar.repository.EventAttendeeRepository;
import com.workplace.calendar.repository.ExternalCalendarRepository;
import com.workplace.calendar.repository.ExternalCalendarRepository.ExternalEventRow;
import com.workplace.global.util.Texts;
import com.workplace.global.validation.ShowAs;
import com.workplace.mail.dto.EmailAccountResponse;
import com.workplace.mail.dto.MailProvider;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSyncException;
import com.workplace.mail.outbound.GraphCalendarClient;
import com.workplace.mail.outbound.GraphCalendarClient.GraphCalendar;
import com.workplace.mail.outbound.GraphCalendarClient.GraphEvent;
import com.workplace.mail.outbound.GraphCalendarClient.GraphEventAttendee;
import com.workplace.mail.service.GraphTokenService;
import com.workplace.mail.util.MailAddresses;
import com.workplace.user.repository.UserRepository;
import java.sql.SQLException;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.Period;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.core.JacksonException;

/**
 * Microsoft Graph API 공급자용 {@link CalendarFetcher} 구현.
 *
 * <p>collect-then-persist 패턴 준수: HTTP 호출(getAccessToken / listCalendars / listCalendarView)은 트랜잭션
 * 밖에서 수행하고, DB 쓰기(upsert / prune / reconcile)는 {@link TransactionTemplate} 으로 짧은 트랜잭션 안에서 실행한다. 이를
 * 통해 HTTP I/O 중 커넥션 점유를 방지한다(#232 패턴).
 */
@Slf4j
@Component
public class GraphCalendarFetcher implements CalendarFetcher {

  /**
   * 동기화 구간: 과거 3개월 ~ 미래 3개월 (슬라이딩 윈도우). 과거를 3개월로 둔 까닭: 지난 휴가·출장 정정까지 반영(WP-2983), 회차당 Graph 조회량은
   * 1개월 때의 약 1.5배.
   */
  private static final Period WINDOW_BACK = Period.ofMonths(3);

  private static final Period WINDOW_FWD = Period.ofMonths(3);

  /**
   * 달력 하나에서 지우기 전 Graph 단건 조회로 확인하는 후보의 상한(WP-2988). 후보가 많아 HTTP 호출이 폭주하는 것을 막고, 넘는 후보는 지우지 않고
   * 남긴다(안전 쪽). 패키지 가시 — 테스트가 상한 경계를 확인한다.
   */
  static final int PRUNE_CONFIRM_LIMIT = 50;

  /**
   * Graph calendarColor 열거 → 팔레트 키 매핑 테이블.
   *
   * <p>CalendarPalette.isValid() 검증 후 사용. Graph 의 9개 색 열거값은 팔레트 8종보다 많아 1:1 매핑이 불가능하고(#825),
   * lightYellow 는 팔레트에 대응 색이 없어 amber 와 공유한다 — 매핑이 없거나(dead key) 같은 계정 내 이미 사용 중인 색과 충돌하면 {@link
   * #resolveColor} 가 미사용 팔레트 키로 대체 배정한다.
   */
  private static final Map<String, String> COLOR_MAP =
      Map.of(
          "lightBlue", "blue",
          "lightGreen", "green",
          "lightOrange", "amber",
          "lightRed", "red",
          "lightYellow", "amber",
          "lightTeal", "teal",
          "lightPink", "pink",
          "lightBrown", "violet",
          "lightGray", "gray");

  /** 라운드로빈 폴백 배정 순서 — {@link CalendarPalette#KEYS} 와 동일 집합, 순서만 고정. */
  private static final List<String> PALETTE_ORDER =
      List.of("blue", "green", "red", "amber", "violet", "pink", "teal", "gray");

  /** 참석자 diff 행 스펙(내부 userId 또는 외부 email). */
  private record Spec(
      Long userId, String externalEmail, String externalName, String role, String rsvp) {}

  private final GraphTokenService tokenService;
  private final GraphCalendarClient graphClient;
  private final ExternalCalendarRepository extRepo;
  private final EventAttendeeRepository attendeeRepo;
  private final UserRepository userRepo;
  // Outlook 범주 → 캘린더 주인의 태그 연결(WP-714).
  private final CalendarTagRepository tagRepo;

  /**
   * 짧은-트랜잭션용 TransactionTemplate — @Primary TenantAwareTransactionManager 로 구성해 트랜잭션 진입 시 RLS
   * GUC(app.tenant_id) 가 주입된다(#444/#492 패턴).
   */
  private final TransactionTemplate txTemplate;

  public GraphCalendarFetcher(
      GraphTokenService tokenService,
      GraphCalendarClient graphClient,
      ExternalCalendarRepository extRepo,
      EventAttendeeRepository attendeeRepo,
      UserRepository userRepo,
      CalendarTagRepository tagRepo,
      PlatformTransactionManager txManager) {
    this.tokenService = tokenService;
    this.graphClient = graphClient;
    this.extRepo = extRepo;
    this.attendeeRepo = attendeeRepo;
    this.userRepo = userRepo;
    this.tagRepo = tagRepo;
    this.txTemplate = new TransactionTemplate(txManager);
  }

  @Override
  public MailProvider provider() {
    return MailProvider.M365_GRAPH;
  }

  /**
   * Graph 캘린더 동기화 — collect-then-persist.
   *
   * <p>1단계(HTTP, tx 밖): 토큰 획득 → 달력 목록 → 달력별 구간 일정 조회 → 메모리 수집. 2단계(DB, tx 안): 달력별 upsert/prune →
   * 사라진 컨테이너 reconcile(deleteExternalCalendar).
   *
   * <p>DB 단계에서 실제로 새로 생기거나 바뀌거나 지워진 일정의 내부 참석자(소유자 제외)를 모은다(WP-1733) — 같은 회의를 자기 화면에서 보는 다른 사용자에게도
   * 갱신 알림을 보내려고. 바뀐 일정은 변경 전·후 명단을 모두 넣어 참석자에서 빠진 사람도 화면이 갱신되게 하고, 지워질 일정·달력은 참석자 행이 cascade 로
   * 사라지므로 삭제 전에 읽는다. 바뀐 것이 없으면 빈 집합이다. 달력 저장이 실패해 롤백된 시도의 명단은 버리고 커밋된 시도의 명단만 합친다(WP-1710).
   *
   * @return upsert 된 총 이벤트 수 + 알릴 내부 참석자
   */
  @Override
  public SyncResult sync(long userId, long accountId, EmailAccountResponse account) {
    // 수집 시작 시각 — Graph 를 읽기 전에 잡는다. 이보다 늦게 앱이 범주를 써 넣은 일정은 이번에 읽은 범주가 낡았으므로 연결을 건너뛴다(WP-716).
    // 써 넣기 표시(CalendarTagService)와 같은 앱 서버 시계를 쓴다.
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    OffsetDateTime from = now.minus(WINDOW_BACK);
    OffsetDateTime to = now.plus(WINDOW_FWD);

    // ── 1단계: HTTP 수집 — 트랜잭션 밖 ────────────────────────────────────────────
    String token = tokenService.getAccessToken(userId, accountId);
    List<GraphCalendar> calendars = graphClient.listCalendars(token);
    // 내 사서함 주소 묶음 — 지우기 전 공유 달력 판정(isOtherMailbox)과 2단계 저장의 내 사서함 판정(isOwnMailbox — 태그 되쓰기 허용)이 같은
    // 값을 쓴다. 단 주소 묶음을 다 만들지 못한 회차(aliasesUnread)에는 저장 판정이 앞 회차에 저장한 표시를 유지해 두 판정이 다를 수 있다.
    // 별칭 owner 를 남의 것으로 오판하지 않게 계정의 별칭까지 모은다(WP-2990 리뷰 후속·WP-2996).
    MyMailbox myMailbox = myMailboxAddresses(token, accountId, calendars);
    Set<String> myAddresses = myMailbox.addresses();

    // 달력별 calendarView 를 먼저 모두 읽는다 — 지우기 전 확인에서 다른 달력에 온 일정을 가려내려고(WP-2990 리뷰 후속).
    List<List<GraphEvent>> views = new ArrayList<>();
    for (GraphCalendar cal : calendars) {
      views.add(graphClient.listCalendarView(token, cal.id(), from, to));
    }

    // 이번 회차 어느 달력이든 calendarView 에 온 일정 id — 지우기 전 확인에서 다른 달력으로 옮겨 간 일정을 가려낸다(WP-2990 리뷰 후속).
    Set<String> viewedIds = viewedEventIds(views);

    // guard: 지울지 확인하지 못해 keep 에만 더할 일정 id 와, 후보 읽기 실패로 prune 을 건너뛸지(WP-2988).
    record CalendarBatch(GraphCalendar calendar, List<GraphEvent> events, PruneGuard guard) {}
    List<CalendarBatch> batches = new ArrayList<>();
    for (int c = 0; c < calendars.size(); c++) {
      GraphCalendar cal = calendars.get(c);
      List<GraphEvent> events = views.get(c);
      PruneConfirmation confirmed =
          confirmPruneCandidates(
              token,
              accountId,
              cal,
              isOtherMailbox(cal, myAddresses),
              events,
              viewedIds,
              from,
              to,
              now);
      List<GraphEvent> all = new ArrayList<>(events);
      all.addAll(confirmed.found());
      batches.add(new CalendarBatch(cal, all, confirmed.guard()));
    }

    // ── 2단계: DB persist — 달력별 짧은 트랜잭션 ──────────────────────────────────
    SyncScope scope = new SyncScope(userId, accountId, account.emailAddress(), now, from, to);
    int totalUpserted = 0;
    Set<Long> seenCalendarIds = new HashSet<>();
    // 계정 안의 캘린더끼리 색이 겹치지 않도록 이번 sync 호출 동안 배정된 색을 추적한다 (#825).
    Set<String> usedColorsForAccount = new HashSet<>();
    // 이번 회차에 저장하지 못한 달력의 Graph id — reconcile 에서 기존 로컬 달력을 지우지 않게 seen 으로 넣는다(WP-1710).
    List<String> failedExternalIds = new ArrayList<>();
    RuntimeException lastCalendarFailure = null;
    // 실제로 바뀐(생성·변경·삭제) 일정의 내부 참석자 — 커밋된 달력 저장의 명단만 합치고, 끝에서 소유자를 뺀다(WP-1733·WP-1710).
    Set<Long> affectedAttendees = new HashSet<>();

    for (CalendarBatch batch : batches) {
      GraphCalendar cal = batch.calendar();
      String color = resolveColor(cal.color(), usedColorsForAccount);
      usedColorsForAccount.add(color);

      PersistResult result;
      try {
        result =
            persistCalendarWithFallback(
                scope, cal, batch.events(), color, myMailbox, batch.guard());
      } catch (RuntimeException e) {
        // 격리해도 달력 단위로 실패(트랜잭션 롤백) — 이 달력만 건너뛰고 다음 달력으로(WP-1710).
        // 참석자 명단은 시도마다 따로 모아 성공한 결과로만 돌려받으므로, 롤백된 시도의 명단은 여기서 합쳐지지 않는다(WP-1733).
        logCalendarFailure(scope, cal.id(), e, true);
        failedExternalIds.add(cal.id());
        lastCalendarFailure = e;
        continue;
      }

      seenCalendarIds.add(result.calendarId());
      totalUpserted += result.upserted();
      // 커밋된 시도의 명단만 합친다(WP-1710·WP-1733).
      affectedAttendees.addAll(result.affectedAttendees());
    }

    // 모든 달력이 실패했으면 성공으로 보이지 않게 던진다(WP-1710) — CalendarSyncService 가 calendarChanged 를 내지 않고
    // 디스패처가 실패로 기록한다. 일부만 실패했으면 로그만 남기고 계속한다.
    if (!calendars.isEmpty() && failedExternalIds.size() == calendars.size()) {
      throw new IllegalStateException(
          "Graph 달력 동기화가 모든 달력에서 실패: accountId=" + accountId, lastCalendarFailure);
    }

    // 컨테이너 reconcile: 공급자에서 사라진 달력(기존 컨테이너에서 이번 동기화에서 미수신) 삭제.
    // 빈 목록 가드: Graph API 가 일시적으로 빈 응답(value:[])을 반환하면 모든 컨테이너를 삭제하게 되므로,
    // 실제로 1개 이상의 달력을 수신한 경우에만 reconcile-delete 를 실행한다.
    if (!calendars.isEmpty()) {
      txTemplate.execute(
          status -> {
            // 실패한 달력은 Graph 에는 있으므로 기존 로컬 달력을 seen 으로 친다(WP-1710) — 안 그러면 일정과 함께 지워진다.
            // 정리 자체는 그대로 돌려, 계속 실패하는 달력이 Outlook 에서 정말 지운 달력의 정리를 막지 않게 한다.
            for (String externalId : failedExternalIds) {
              extRepo.findExternalCalendarId(accountId, externalId).ifPresent(seenCalendarIds::add);
            }
            List<Long> existing = extRepo.listExternalCalendarIds(accountId);
            for (long existingId : existing) {
              if (!seenCalendarIds.contains(existingId)) {
                // 달력이 지워지면 소속 일정·참석자 행이 cascade 로 사라지므로 내부 참석자를 먼저 모은다(WP-1733).
                affectedAttendees.addAll(attendeeRepo.findInternalUserIdsByCalendar(existingId));
                extRepo.deleteExternalCalendar(existingId);
              }
            }
            return null;
          });
    }

    log.debug(
        "Graph 캘린더 동기화 완료: userId={} accountId={} calendars={} events={}",
        userId,
        accountId,
        calendars.size(),
        totalUpserted);
    // 소유자는 동기화 완료 알림을 따로 늘 받으므로 참석자 명단에서 뺀다(동기화 계정 주소가 소유자로 매칭돼 참석자 행에 들어 있다).
    affectedAttendees.remove(userId);
    return new SyncResult(totalUpserted, affectedAttendees);
  }

  /**
   * 지우기 전 확인(WP-2988) — calendarView 에 안 왔지만 지울 후보인 기존 일정을 Graph 단건 조회로 확인한다. calendarView 는 구간 밖으로
   * 옮긴 일정과 서쪽 시간대 경계 종일 일정을 돌려주지 않아, 확인 없이 지우면 Outlook 에 남은 일정이 Works 에서 사라진다.
   *
   * <p>찾은(취소 아닌) 일정은 events 에 더해 새 시각으로 upsert·keep 한다. 404(empty)·취소는 정말 지워진 것이므로 아무것도 안 해 prune 에
   * 맡긴다. 지나가는 오류(5xx·408·네트워크, 401·429 는 멈춤)와 상한({@link #PRUNE_CONFIRM_LIMIT}) 밖 후보는 protectedIds 로
   * keep 에만 더해 지우지 않고, 다시 해도 같은 오류(그 밖의 4xx·응답 파싱 실패)는 옛 동작대로 prune 에 맡긴다(리뷰 후속 — {@link
   * #confirmFailed}). 처음 동기화(로컬 달력 없음)는 후보가 없어 조회하지 않는다. HTTP 는 트랜잭션 밖이고, 후보 읽기만 짧은 트랜잭션으로 한다.
   *
   * <p>공유받은 다른 사서함 달력({@link #isOtherMailbox})은 {@code getEvent} 의 /me/events 소속 확인이 늘 404 라 옮긴 일정도
   * 지워진 것으로 보이므로, 소속 확인 없는 {@code getSharedCalendarEvent} 로 조회한다(WP-2990).
   *
   * <p>단건 조회로 찾았어도 그 일정이 이번 회차 calendarView 에 왔으면(viewedIds — 후보는 이 달력 view 에 없으니 다른 달력에 온 것) 이
   * 달력에서는 지운다 — 공유 달력 A 에서 B 로 옮긴 일정은 Exchange id 가 사서함 전역이라 A 경로로도 읽혀, 남기면 A·B 두 곳에 같은 일정이
   * 보인다(WP-2990 리뷰 후속).
   */
  private PruneConfirmation confirmPruneCandidates(
      String token,
      long accountId,
      GraphCalendar cal,
      boolean otherMailbox,
      List<GraphEvent> events,
      Set<String> viewedIds,
      OffsetDateTime from,
      OffsetDateTime to,
      OffsetDateTime now) {
    // calendarView 에 온 취소 아닌 일정 id — persistCalendar 의 keep 과 같은 집합이다.
    Set<String> viewIds = new HashSet<>();
    // calendarView 가 취소로 돌려준 id — 이미 취소가 확정이라 단건 조회 없이 그대로 prune 한다.
    Set<String> cancelledIds = new HashSet<>();
    for (GraphEvent evt : events) {
      if (evt.isCancelled()) cancelledIds.add(evt.id());
      else viewIds.add(evt.id());
    }
    List<String> candidates;
    try {
      candidates =
          txTemplate.execute(
              status ->
                  extRepo
                      .findExternalCalendarId(accountId, cal.id())
                      .map(
                          calId ->
                              extRepo.findPruneCandidateExternalIds(calId, viewIds, from, to, now))
                      .orElse(List.of()));
    } catch (RuntimeException e) {
      // 후보를 읽지 못하면 지울지 확인할 수 없다 — 이 달력은 prune 을 건너뛰어 기존 행을 지키고, 다른 달력과 sync() 전체는 이어 간다
      // (WP-1710 달력별 격리, WP-2988 리뷰). 저장(upsert)은 그대로 해 본다.
      log.warn(
          "Graph 동기화 지울 후보 읽기 실패, 이 달력은 지우지 않음: accountId={} calendarId={} error={}",
          accountId,
          cal.id(),
          e.getClass().getSimpleName());
      return new PruneConfirmation(List.of(), PruneGuard.SKIP_PRUNE);
    }
    List<GraphEvent> found = new ArrayList<>();
    Set<String> protectedIds = new HashSet<>();
    if (candidates == null || candidates.isEmpty()) {
      return new PruneConfirmation(found, PruneGuard.NONE);
    }

    // 취소로 온 id 는 단건 조회 없이 prune 하므로 먼저 걸러, 상한을 실제 조회 수로 센다.
    List<String> toCheck = new ArrayList<>();
    for (String id : candidates) {
      if (!cancelledIds.contains(id)) toCheck.add(id);
    }

    for (int i = 0; i < toCheck.size(); i++) {
      String externalId = toCheck.get(i);
      if (i >= PRUNE_CONFIRM_LIMIT) {
        // 상한 밖 — 확인하지 못했으니 지우지 않는다.
        protectedIds.add(externalId);
        continue;
      }
      try {
        // 공유받은 다른 사서함 달력이면 소속 확인을 건너뛰는 조회를 쓴다(WP-2990).
        Optional<GraphEvent> looked =
            otherMailbox
                ? graphClient.getSharedCalendarEvent(token, cal.id(), externalId)
                : graphClient.getEvent(token, cal.id(), externalId);
        GraphEvent evt = looked.orElse(null);
        if (evt != null && !evt.isCancelled() && !viewedIds.contains(evt.id())) {
          if (externalId.equals(evt.id())) {
            found.add(evt);
          } else {
            // 요청과 다른 id 가 돌아오면 그 일정을 upsert 하지 않고 안전 쪽으로 남긴다.
            protectedIds.add(externalId);
          }
        }
        // empty(404)·취소·다른 달력으로 옮겨 그쪽 calendarView 에 온 일정: 이 달력에서는 그대로 prune 한다.
      } catch (GraphHttpException e) {
        if (e.status() == 401 || e.status() == 429) {
          // 토큰 만료·호출 제한은 뒤 후보도 같은 결과일 것이므로 멈추고, 남은 후보(지금 것 포함)를 모두 남긴다.
          log.warn(
              "Graph 일정 단건 확인 중단({}), 남은 후보는 지우지 않고 남김: accountId={} calendarId={} remaining={}",
              e.status(),
              accountId,
              cal.id(),
              toCheck.size() - i);
          protectedIds.addAll(toCheck.subList(i, toCheck.size()));
          break;
        }
        confirmFailed(accountId, cal, externalId, e, protectedIds);
      } catch (RuntimeException e) {
        // GraphHttpException 이 아닌 오류(네트워크·응답 파싱 실패 MailSyncException 등 — HTTP 상태 오류는 위 갈래가 잡는다).
        confirmFailed(accountId, cal, externalId, e, protectedIds);
      }
    }
    return new PruneConfirmation(found, new PruneGuard(protectedIds, false));
  }

  /**
   * 단건 확인 실패 처리(WP-2988 리뷰 후속) — 지나가는 오류만 그 일정을 남기고, 다시 해도 같은 오류는 옛 동작(지움)을 따른다.
   *
   * <p>지나가는 오류(5xx·408·네트워크)는 다음 회차에 확인될 수 있으니 이번에는 protectedIds 에 넣어 남긴다. 다시 해도 같은 오류(403
   * ErrorAccessDenied·400 ErrorInvalidIdMalformed 등 4xx, 응답 파싱 실패)까지 남기면 그 일정이 매 회차 보호돼 Outlook 에서
   * 정말 지워도 Works 에 영영 남는다 — 그래서 「확인 못 함」으로 보고 넣지 않아 prune 에 맡긴다. 제목 등 내용은 로그에 남기지 않는다.
   */
  private void confirmFailed(
      long accountId,
      GraphCalendar cal,
      String externalId,
      RuntimeException e,
      Set<String> protectedIds) {
    boolean transientFailure = isTransientConfirmFailure(e);
    log.warn(
        "Graph 일정 단건 확인 실패, {}: accountId={} calendarId={} eventId={} error={}{}",
        transientFailure ? "지우지 않고 남김" : "다시 해도 같은 오류라 옛 동작대로 지움",
        accountId,
        cal.id(),
        externalId,
        e.getClass().getSimpleName(),
        e instanceof GraphHttpException g ? " status=" + g.status() : "");
    if (transientFailure) protectedIds.add(externalId);
  }

  /**
   * 단건 확인 실패가 지나가는 오류인지(WP-2988 리뷰 후속). HTTP 상태 오류는 {@link
   * GraphHttpException#isTransient()}(5xx·408·409·423·425) 만 지나가는 것으로 본다(401·429 는 호출부가 먼저 멈춘다).
   * HTTP 상태가 없는 오류는 네트워크·중단(MailSyncException)만 지나가는 것으로 보고, 응답 파싱 실패(Jackson 해석 오류를 감싼
   * MailSyncException)와 그 밖의 예외(이상한 id 의 URI 오류 등)는 같은 일정에서 매번 같으니 지나가지 않는다.
   */
  static boolean isTransientConfirmFailure(RuntimeException e) {
    if (e instanceof GraphHttpException g) return g.isTransient();
    return e instanceof MailSyncException && !(e.getCause() instanceof JacksonException);
  }

  /** 지우기 전 확인 결과(WP-2988) — found: 단건 조회로 찾아 upsert 할 일정, guard: 지우기를 막을 범위. */
  private record PruneConfirmation(List<GraphEvent> found, PruneGuard guard) {}

  /**
   * 지우기(prune) 보호(WP-2988) — protectedIds: 지울지 확인하지 못해 keep 에만 더할 일정 id, skipPrune: 후보를 읽지 못해 이 달력은
   * 아무것도 지우지 않는다.
   */
  record PruneGuard(Set<String> protectedIds, boolean skipPrune) {
    /** 보호 없음 — 평소대로 지운다. */
    static final PruneGuard NONE = new PruneGuard(Set.of(), false);

    /** 이 달력은 지우지 않는다. */
    static final PruneGuard SKIP_PRUNE = new PruneGuard(Set.of(), true);
  }

  /**
   * 빠른 길: 세이브포인트 없이 한 트랜잭션으로 저장한다(WP-1710). 일정마다 세이브포인트를 두면 64개를 넘는 순간 PostgreSQL 서브트랜잭션 캐시가 넘쳐
   * SubtransSLRU 경합이 생기므로, 실패한 달력만 일정별 격리로 한 번 더 시도한다. 격리 재시도도 실패하면 그 예외를 던진다.
   */
  private PersistResult persistCalendarWithFallback(
      SyncScope scope,
      GraphCalendar cal,
      List<GraphEvent> events,
      String color,
      MyMailbox myMailbox,
      PruneGuard guard) {
    try {
      return persistCalendar(scope, cal, events, color, myMailbox, false, guard);
    } catch (RuntimeException fastFailure) {
      logCalendarFailure(scope, cal.id(), fastFailure, false);
      return persistCalendar(scope, cal, events, color, myMailbox, true, guard);
    }
  }

  /**
   * 달력 저장 실패를 로그로 남긴다 — finalFailure=false 는 빠른 길 실패(info, 격리 재시도 예정), true 는 격리 재시도까지 실패(warn,
   * 건너뜀). 메시지에는 PostgreSQL 의 "Failing row contains (...)" 로 행 데이터가 실릴 수 있어 info/warn 에는
   * 식별자·클래스명·SQLState 만 남기고 전체 예외는 debug 로만 남긴다.
   */
  private void logCalendarFailure(
      SyncScope scope, String calendarId, RuntimeException e, boolean finalFailure) {
    String error = e.getClass().getSimpleName();
    String sqlState = sqlStateOf(e);
    if (finalFailure) {
      log.warn(
          "Graph 달력 동기화 실패, 건너뜀: userId={} accountId={} calendarId={} error={} sqlState={}",
          scope.userId(),
          scope.accountId(),
          calendarId,
          error,
          sqlState);
      log.debug("Graph 달력 동기화 실패 상세: calendarId={}", calendarId, e);
    } else {
      log.info(
          "Graph 달력 빠른 저장 실패, 일정별 격리로 다시 시도: userId={} accountId={} calendarId={} error={} sqlState={}",
          scope.userId(),
          scope.accountId(),
          calendarId,
          error,
          sqlState);
      log.debug("Graph 달력 빠른 저장 실패 상세: calendarId={}", calendarId, e);
    }
  }

  /** 한 번의 sync 호출 동안 바뀌지 않는 값 — 달력 저장 메서드에 넘긴다(WP-1710). */
  record SyncScope(
      long userId,
      long accountId,
      String accountEmail,
      OffsetDateTime now,
      OffsetDateTime from,
      OffsetDateTime to) {}

  /**
   * 달력 하나를 저장한 결과 — 로컬 calendar.id, 저장한 일정 수, 이 시도에서 실제로 바뀌거나 지워진 일정의 내부 참석자(WP-1733). 참석자 명단은
   * 시도(트랜잭션)마다 새로 모으므로, 롤백된 시도의 명단은 결과로 나가지 않는다(WP-1710).
   */
  record PersistResult(long calendarId, int upserted, Set<Long> affectedAttendees) {}

  /** 일정 하나를 저장한 결과 — 로컬 calendar_event.id 와 일정 필드·참석자가 실제로 바뀌었는지(WP-1733). */
  record EventPersist(long eventId, boolean changed) {}

  /**
   * 달력 하나(컨테이너·일정·참석자·범주 태그·prune)를 한 트랜잭션으로 저장한다.
   *
   * <p>isolateEvents=false 는 빠른 길로, 어떤 오류든 트랜잭션 전체가 롤백되고 예외가 그대로 나간다. true 는 실패한 달력의 재시도로, 일정마다
   * 세이브포인트를 두어 실패한 일정만 되돌리고 나머지를 저장한다(WP-1710). 테스트가 어느 길을 탔는지 확인할 수 있게 package-private 이다.
   */
  PersistResult persistCalendar(
      SyncScope scope,
      GraphCalendar cal,
      List<GraphEvent> events,
      String color,
      MyMailbox myMailbox,
      boolean isolateEvents) {
    return persistCalendar(scope, cal, events, color, myMailbox, isolateEvents, PruneGuard.NONE);
  }

  /**
   * 달력 저장 본체. guard 의 protectedIds 는 지울지 확인하지 못한 일정 id(WP-2988) — keep 에만 더해 prune 에서 빠지고 upsert 는
   * 하지 않는다. guard.skipPrune 이면 이 달력은 아무것도 지우지 않는다.
   */
  PersistResult persistCalendar(
      SyncScope scope,
      GraphCalendar cal,
      List<GraphEvent> events,
      String color,
      MyMailbox myMailbox,
      boolean isolateEvents,
      PruneGuard guard) {
    // 내 사서함 달력인가(WP-716) — 편집 권한으로 공유받은 동료 달력(canEdit=true)은 아니다. 범주 ↔ 태그는 내 사서함의 쓸 수 있는 달력만
    // 잇는다: 남의 사서함 범주로 태그를 만들면 지울 수도, 써 넣을 수도 없다.
    boolean ownByAddress = isOwnMailbox(cal, myMailbox.addresses());

    return txTemplate.execute(
        status -> {
          // /me 별칭을 이번 회차에 읽지 못했고 주소로는 내 것이라 못 박지 못하면, 앞 회차에 저장한 값을 유지한다(WP-2996 리뷰 후속).
          // 일시 오류(429·503)로 별칭 보조 달력의 표시가 FALSE 로 덮여 태그 되쓰기가 건너뛰어지는 것을 막는다. 처음 보는 달력은 「아님」.
          boolean ownMailbox =
              ownByAddress
                  || (myMailbox.aliasesUnread()
                      && extRepo.isOwnMailbox(scope.accountId(), cal.id()));
          boolean categoryTags = cal.canEdit() && ownMailbox;
          // canEdit=false(공휴일·생일 등) → is_read_only=true, canEdit=true → is_read_only=false
          long calId =
              extRepo.upsertExternalCalendar(
                  scope.userId(),
                  scope.accountId(),
                  cal.id(),
                  cal.name(),
                  color,
                  !cal.canEdit(),
                  ownMailbox);

          // 변경 전 명단 — 일정별 내부 참석자. 바뀐 일정의 이전 참석자·지워질 일정의 참석자를 여기서 꺼낸다(삭제되면 cascade 로 사라짐)(WP-1733).
          Map<Long, Set<Long>> attendeesBefore =
              attendeeRepo.findInternalUserIdsByEventInCalendar(calId, scope.from(), scope.to());
          // 이 시도(트랜잭션)만의 버퍼 — 시도가 롤백되면 결과로 나가지 않아 함께 버려진다(WP-1710·WP-1733).
          Set<Long> affected = new HashSet<>();
          Set<Long> changedEventIds = new HashSet<>();
          int count = 0;
          Set<String> keep = new HashSet<>();
          // 로컬 일정 id → Outlook 범주 이름(응답에 categories 가 있던 일정만) — 달력 단위로 모아 태그를 한 번에 맞춘다(WP-714).
          Map<Long, List<String>> categoriesByEvent = new HashMap<>();
          for (GraphEvent evt : events) {
            if (evt.isCancelled()) {
              // 취소된 이벤트는 upsert 생략 — keep 에도 미추가하여 prune 대상으로 처리
              continue;
            }
            // 빠른 길은 실패하면 예외를 그대로 던지고, 격리 모드는 실패한 일정만 되돌린 뒤 null 을 돌려준다.
            EventPersist persisted;
            if (isolateEvents) {
              persisted = persistEventIsolated(status, scope, calId, cal, evt);
            } else {
              persisted = persistEvent(scope, calId, cal, evt);
            }
            if (persisted == null) {
              // 세지는 않지만 keep 에는 넣는다 — 빼면 pruneEventsNotIn 이 기존 행을 지우고 cascade 로 사용자가 앱에서 만든
              // 알림·회의록 연결·앱 태그까지 사라진다. 낡은 값이 남더라도 다음 회차가 다시 시도한다.
              // 세이브포인트로 되돌린 일정은 바뀐 것이 없으므로 참석자도 모으지 않는다(WP-1710·WP-1733).
              keep.add(evt.id());
              continue;
            }
            long localEventId = persisted.eventId();
            // 실제로 바뀐 일정만 변경 전 명단을 모으고, 변경 후 명단은 루프 뒤 한 번에 읽는다(WP-1733).
            if (persisted.changed()) {
              changedEventIds.add(localEventId);
              affected.addAll(attendeesBefore.getOrDefault(localEventId, Set.of()));
            }
            // 범주 → 태그는 내 사서함의 쓸 수 있는 달력만(WP-714 리뷰·WP-716 리뷰) — 동료가 공유한 달력(읽기 전용이든 편집 권한이든)·
            // 공휴일·생일 달력의 범주는 남의 사서함 것이라, 내 태그로 만들면 지울 수도 Outlook 에 써 넣을 수도 없는 태그가 쌓인다.
            if (categoryTags && evt.categories() != null) {
              categoriesByEvent.put(localEventId, evt.categories());
            }
            keep.add(evt.id());
            count++;
          }
          // 지울지 확인하지 못한 일정은 keep 에만 더해 지우지 않는다(WP-2988).
          keep.addAll(guard.protectedIds());
          // 이번 수집 뒤에 앱이 범주를 써 넣은 일정은 건너뛴다(WP-716) — 써 넣기 전에 읽은 범주로 새 연결을 되돌리지 않게. 다음 동기화가 맞춘다.
          categoriesByEvent
              .keySet()
              .removeAll(
                  extRepo.eventIdsWithCategoriesWrittenAfter(
                      categoriesByEvent.keySet(), scope.now()));
          syncCategoryTags(scope.userId(), categoriesByEvent);
          // 바뀐 일정의 변경 후 명단 — 새로 초대된 사람도 갱신되게(WP-1733).
          affected.addAll(attendeeRepo.findInternalUserIdsByEvents(changedEventIds));
          // 지워진 일정의 참석자 — 삭제 전에 읽어 둔 명단에서 꺼낸다(WP-1733).
          // 후보를 읽지 못한 달력은 지우지 않는다(WP-2988 리뷰) — 다음 회차가 다시 판단한다.
          if (!guard.skipPrune()) {
            for (long deletedId :
                extRepo.pruneEventsNotIn(calId, keep, scope.from(), scope.to(), scope.now())) {
              affected.addAll(attendeesBefore.getOrDefault(deletedId, Set.of()));
            }
          }
          return new PersistResult(calId, count, affected);
        });
  }

  /**
   * 일정 하나를 세이브포인트로 감싸 저장한다 — PostgreSQL 은 오류가 나면 트랜잭션 전체가 중단되므로, 그 일정만 되돌려야 뒤따르는 쿼리가 산다(WP-1710).
   * 실패하면 그 일정만 롤백하고 null 을 돌려준다. 메시지에는 "Failing row contains (...)" 로 일정 제목·본문이 실릴 수 있어 클래스명과
   * SQLState 만 남긴다.
   *
   * @return 로컬 calendar_event.id 와 변경 여부, 저장에 실패해 되돌렸으면 null
   */
  private EventPersist persistEventIsolated(
      TransactionStatus status, SyncScope scope, long calId, GraphCalendar cal, GraphEvent evt) {
    Object savepoint = status.createSavepoint();
    try {
      EventPersist persisted = persistEvent(scope, calId, cal, evt);
      status.releaseSavepoint(savepoint);
      return persisted;
    } catch (RuntimeException e) {
      status.rollbackToSavepoint(savepoint);
      log.warn(
          "Graph 일정 저장 실패, 건너뜀: userId={} accountId={} eventId={} error={} sqlState={}",
          scope.userId(),
          scope.accountId(),
          evt.id(),
          e.getClass().getSimpleName(),
          sqlStateOf(e));
      log.debug("Graph 일정 저장 실패 상세: eventId={}", evt.id(), e);
      return null;
    }
  }

  /**
   * 일정 하나 upsert + (쓸 수 있는 달력이면) 참석자 동기화. 로컬 calendar_event.id 와, 일정 필드나 참석자·RSVP 가 실제로 바뀌었는지를
   * 돌려준다(WP-1733 — 바뀐 일정의 내부 참석자에게만 알리려고).
   */
  private EventPersist persistEvent(
      SyncScope scope, long calId, GraphCalendar cal, GraphEvent evt) {
    ExternalEventRow row = mapEvent(evt);
    var upsert = extRepo.upsertExternalEvent(scope.userId(), calId, evt.id(), row);
    boolean changed = upsert.changed();
    // writable 캘린더의 일정만 참석자 동기화(공휴일·생일 등 read-only 는 skip). 참석자·RSVP 가 바뀐 것도 변경으로 본다.
    if (cal.canEdit()) {
      changed |= syncAttendees(upsert.id(), evt, scope.userId(), scope.accountEmail());
    }
    return new EventPersist(upsert.id(), changed);
  }

  /**
   * Graph dateTimeTimeZone → UTC OffsetDateTime.
   *
   * <p>calendarView 응답은 Prefer 헤더 미설정 시 UTC 로 반환되나 dateTime 문자열에 오프셋('Z')이 없는 경우가 있다(예:
   * "2026-07-10T00:00:00.0000000"). 우선 OffsetDateTime.parse, 실패하면 LocalDateTime.parse + UTC 가정.
   */
  private static OffsetDateTime parseDateTime(String dateTime) {
    try {
      return OffsetDateTime.parse(dateTime);
    } catch (Exception e) {
      return LocalDateTime.parse(dateTime).atOffset(ZoneOffset.UTC);
    }
  }

  /**
   * 설명 최대 길이 — {@code CalendarEventRequest.description} 의 {@code @Size(max = 10000)} 과 같다(앱에서 쓰는
   * 일정과 같은 한도).
   */
  static final int DESCRIPTION_MAX = 10_000;

  /**
   * 일정 설명 = 본문 전체(WP-709). 예전엔 255자짜리 bodyPreview 만 저장해 긴 초대 본문이 잘렸다.
   *
   * <p>동기화는 {@code Prefer: outlook.body-content-type="text"} 로 본문을 받으므로 body.content 는 텍스트다. 그래도
   * Graph 가 HTML 로 돌려주면(헤더 무시) 태그가 그대로 화면에 나오므로 그 경우엔 미리보기로 대신한다. 본문이 비면 미리보기, 둘 다 비면 null. 줄바꿈은
   * {@code \n} 으로 맞추고 앞뒤 공백을 자르며, {@link #DESCRIPTION_MAX} 를 넘으면 앞 (최대-1)자 + 「…」 로 줄인다.
   */
  static String mapDescription(GraphEvent evt) {
    var body = evt.body();
    // 본문이 HTML 로 오면 태그가 그대로 보이므로 건너뛰고 미리보기로 대신한다.
    String fromBody =
        body == null || "html".equalsIgnoreCase(body.contentType())
            ? ""
            : normalizeText(body.content());
    String text = fromBody.isEmpty() ? normalizeText(evt.bodyPreview()) : fromBody;
    if (text.isEmpty()) return null;
    // 서로게이트 쌍(이모지 등) 한가운데를 자르면 홀로 남은 반쪽이 UTF-8 로 저장되지 않아 동기화 트랜잭션이 깨진다 — headUtf16 이 쌍 앞에서 자른다.
    return text.length() <= DESCRIPTION_MAX
        ? text
        : Texts.headUtf16(text, DESCRIPTION_MAX - 1) + "…";
  }

  /** 참가 주소 최대 길이 — {@code calendar_event.online_meeting_url VARCHAR(2000)} 과 같다. */
  static final int JOIN_URL_MAX = 2000;

  /**
   * Graph onlineMeeting.joinUrl → 저장할 참가 주소(WP-710). http(s) 로 파싱되지 않거나 비었거나 컬럼 길이를 넘으면 null — 저장은
   * 못 해도 설명·장소에서 찾는 응답 쪽 판정이 이어서 동작한다.
   */
  static String mapJoinUrl(GraphEvent evt) {
    if (evt.onlineMeeting() == null || evt.onlineMeeting().joinUrl() == null) return null;
    String url = evt.onlineMeeting().joinUrl().trim();
    // 응답 쪽 판정과 같은 검사(OnlineMeetingResolver.isHttpUrl) — 저장했는데 판정에서 무시되는 주소를 만들지 않는다.
    return OnlineMeetingResolver.isHttpUrl(url) && url.length() <= JOIN_URL_MAX ? url : null;
  }

  /**
   * 이 계정 사서함의 주인 주소 — 기본 달력의 owner 주소(WP-716). 메일 계정에 저장한 주소와 비교하지 않는 것은 로그인 이름(UPN)과 기본 SMTP 주소가
   * 다른 계정에서 내 달력이 모두 남의 것으로 보이기 때문이다. 기본 달력이 없거나 owner 가 없으면 null.
   */
  static String mailboxOwnerAddress(List<GraphCalendar> calendars) {
    return calendars.stream()
        .filter(GraphCalendar::isDefaultCalendar)
        .map(c -> c.owner() == null ? null : Texts.blankToNull(c.owner().address()))
        .filter(Objects::nonNull)
        .findFirst()
        .orElse(null);
  }

  /**
   * 내 사서함 달력인가(WP-716, WP-2996) — 기본 달력이거나 owner 주소가 내 주소 묶음({@link #myMailboxAddresses})에
   * 있다(대소문자·앞뒤 공백 무시). 보조 달력이 owner 를 기본 주소가 아닌 별칭으로 돌려줘도 내 것으로 보려고 묶음으로 판정한다. owner 를 모르거나 묶음이 비면
   * 아니다(안전한 쪽 — 태그 써 넣기를 막을 뿐 일정 동기화는 그대로다). {@link #isOtherMailbox} 는 모를 때 「남의 것 아님」 으로 가므로 둘은 모르는
   * 경우의 방향이 반대다.
   *
   * @param myAddresses 정규화(소문자·앞뒤 공백 제거)한 내 사서함 주소들
   */
  static boolean isOwnMailbox(GraphCalendar cal, Set<String> myAddresses) {
    if (cal.isDefaultCalendar()) return true;
    if (cal.owner() == null) return false;
    String owner = normalizeAddress(cal.owner().address());
    return owner != null && myAddresses.contains(owner);
  }

  /**
   * 공유받은 다른 사서함 달력인가(WP-2990) — 기본 달력이 아니고, owner 주소를 알며 내 사서함 주소 묶음({@link #myMailboxAddresses})
   * 어디에도 없을 때만 true(대소문자·앞뒤 공백 무시). {@link #isOwnMailbox} 와 달리 모르면 false 다 — 내 것으로 보고 소속
   * 확인(getEvent)을 해야 남의 일정을 잘못 upsert 하지 않는 안전한 쪽이기 때문이다. 주소 묶음에 별칭(proxyAddresses)까지 넣는 것은 내 보조
   * 달력이 owner 를 별칭으로 돌려줄 때 공유로 오판하지 않게 하려는 것이다(WP-2990 리뷰 후속).
   *
   * @param myAddresses 정규화(소문자·앞뒤 공백 제거)한 내 사서함 주소들 — 비면 내 주소를 모르는 것
   */
  static boolean isOtherMailbox(GraphCalendar cal, Set<String> myAddresses) {
    if (cal.isDefaultCalendar() || cal.owner() == null) return false;
    String owner = normalizeAddress(cal.owner().address());
    if (owner == null || myAddresses.isEmpty()) return false;
    return !myAddresses.contains(owner);
  }

  /**
   * 내 사서함 주소 묶음(WP-2990 리뷰 후속·WP-2996 — 공유 달력 판정과 내 사서함 판정이 함께 쓴다) — 기본 달력 owner 주소에, 그것과 다른 owner
   * 의 달력이 있을 때만 Graph /me 의 mail·UPN·별칭(proxyAddresses)을 더한다(공유 달력이 없는 계정은 호출을 늘리지 않는다). Works 메일
   * 계정에 저장한 주소는 넣지 않는다 — 다른 사서함 주소로 등록된 계정이면 그 사서함의 공유 달력을 내 것으로 잘못 볼 수 있다({@link
   * #mailboxOwnerAddress} 와 같은 까닭). /me 를 읽지 못하면(권한·일시 오류) 기본 달력 owner 만으로 판정한다 — 비우면 공유 달력이 모두 내
   * 것으로 보여 WP-2990 이전처럼 옮긴 동료 일정이 지워지기 때문이다. 기본 달력 owner 를 모르면 내 주소를 모르는 것으로 보고 빈 묶음을 돌린다(공유 판정 안 함
   * — 옛 동작).
   */
  private MyMailbox myMailboxAddresses(
      String token, long accountId, List<GraphCalendar> calendars) {
    Set<String> mine = new HashSet<>();
    // 씨앗은 기본 달력 owner 주소({@link #mailboxOwnerAddress})다.
    String owner = normalizeAddress(mailboxOwnerAddress(calendars));
    // 기본 달력 owner 를 모르면 내 주소 묶음을 만들 수 없다 — /me 실패와 같이 저장된 내 사서함 표시를 내리지 않는다(WP-2996 리뷰 후속)
    if (owner == null) return new MyMailbox(mine, true);
    mine.add(owner);
    boolean anyOther = calendars.stream().anyMatch(cal -> isOtherMailbox(cal, mine));
    if (!anyOther) return new MyMailbox(mine, false);
    boolean unread = false;
    try {
      for (String address : graphClient.getMyMailboxAddresses(token)) {
        String normalized = normalizeAddress(address);
        if (normalized != null) mine.add(normalized);
      }
    } catch (RuntimeException e) {
      unread = true;
      log.warn(
          "Graph 내 사서함 별칭 읽기 실패, 기본 달력 owner 로만 공유 달력을 판정: accountId={} error={}",
          accountId,
          e.getClass().getSimpleName());
    }
    return new MyMailbox(mine, unread);
  }

  /**
   * 내 사서함 주소 묶음과 「이번 회차에 주소 묶음을 다 만들지 못했는가」 — aliasesUnread 는 /me 호출이 실패했거나 기본 달력 owner 를 몰라 주소를 모를
   * 때 true 다(다른 owner 달력이 없어 /me 를 건너뛴 때는 false). true 면 저장 단계가 이미 저장된 달력의 내 사서함 표시를 내리지
   * 않는다(WP-2996 리뷰 후속).
   */
  record MyMailbox(Set<String> addresses, boolean aliasesUnread) {}

  /** 주소 비교용 정규화 — 메일 주소 규칙(MailAddresses.normalize: 앞뒤 공백 제거·소문자)을 따르고 비었으면 null. */
  private static String normalizeAddress(String address) {
    return Texts.blankToNull(MailAddresses.normalize(address));
  }

  /**
   * 모든 달력의 calendarView 에 온 취소 아닌 일정 id(WP-2990 리뷰 후속) — 한 회차에 한 번 만든다. 지울 후보는 자기 달력 view 에 없는 id
   * 라, 이 묶음에 있으면 다른 달력으로 옮겨 간 일정이다.
   */
  static Set<String> viewedEventIds(List<List<GraphEvent>> views) {
    Set<String> ids = new HashSet<>();
    for (List<GraphEvent> view : views) {
      for (GraphEvent evt : view) {
        if (!evt.isCancelled() && evt.id() != null) ids.add(evt.id());
      }
    }
    return ids;
  }

  /** CRLF·CR → LF 로 맞추고 NUL(Postgres 텍스트에 저장 불가)을 지운 뒤 앞뒤 공백을 자른다. null 은 빈 문자열. */
  private static String normalizeText(String raw) {
    if (raw == null) return "";
    return raw.replace("\r\n", "\n").replace('\r', '\n').replace("\u0000", "").trim();
  }

  /** 예외 원인 사슬에서 첫 SQLException 의 SQLState 를 찾는다(없으면 null) — 행 데이터가 섞인 메시지 대신 로그에 남긴다(WP-1710). */
  private static String sqlStateOf(Throwable e) {
    for (Throwable t = e; t != null; t = t.getCause()) {
      if (t instanceof SQLException sql) return sql.getSQLState();
    }
    return null;
  }

  /**
   * 끝이 시작보다 이르거나 같은 일정의 끝을 보정한다(WP-1710).
   *
   * <p>Outlook 은 0분(시작=끝) 일정을 허용하지만 DB {@code calendar_event_time_check(ends_at > starts_at)} 는 이를
   * 거부해 동기화가 통째로 실패한다. 그래서 시간 일정은 시작+1분, 종일 일정은 시작+1일(반개구간 규약)로 끝을 늘린다. 끝이 시작보다 늦으면 그대로 둔다.
   */
  static OffsetDateTime normalizedEnd(
      OffsetDateTime startsAt, OffsetDateTime endsAt, boolean allDay) {
    if (endsAt.isAfter(startsAt)) return endsAt;
    return allDay ? startsAt.plusDays(1) : startsAt.plusMinutes(1);
  }

  /**
   * GraphEvent → ExternalEventRow 매핑.
   *
   * <p>종일 이벤트: Graph end 는 배타적(다음 날 자정)이며 DB 도 동일 반개구간(half-open) 규약을 사용하므로 변환 없이 그대로 저장한다. {@code
   * calendar_event_time_check(ends_at > starts_at)} 제약상 포함 종료일로 보정하면 1일 이벤트 시 위반이 발생한다. 빈/null 제목은
   * "(제목 없음)"로 폴백. 설명은 {@link #mapDescription} (본문 전체, 빈 값은 null).
   */
  private static ExternalEventRow mapEvent(GraphEvent evt) {
    String title = (evt.subject() == null || evt.subject().isBlank()) ? "(제목 없음)" : evt.subject();
    String description = mapDescription(evt);
    String location = (evt.location() != null) ? evt.location().displayName() : null;

    OffsetDateTime startsAt = parseDateTime(evt.start().dateTime());
    OffsetDateTime endsAt =
        normalizedEnd(startsAt, parseDateTime(evt.end().dateTime()), evt.isAllDay());

    return new ExternalEventRow(
        title,
        description,
        startsAt,
        endsAt,
        evt.isAllDay(),
        location,
        evt.iCalUId(),
        mapJoinUrl(evt),
        Texts.blankToNull(evt.seriesMasterId()),
        Texts.blankToNull(evt.type()),
        // 표시 형식(WP-2928) — Graph 값(unknown·없음 포함)을 앱 값으로 거른다. 거른 결과 null 은 busy 로 읽힌다.
        ShowAs.normalize(evt.showAs()));
  }

  /**
   * 한 외부 일정의 참석자를 Graph organizer+attendees 와 일치하도록 diff-upsert 한다.
   *
   * <p>이메일 매칭: ① 동기화 계정 이메일이면 동기화 user, ② findByEmailIgnoreCase, ③ 외부 행. organizer 는
   * ORGANIZER/ACCEPTED, attendees 는 ATTENDEE + responseStatus 매핑. target 에 없는 기존 행은 삭제(organizer 는
   * target 에 항상 포함돼 보존).
   *
   * @return 참석자 행을 넣거나 지우거나 RSVP 를 바꿨으면 true(WP-1733 — 참석자 변화도 일정 변경으로 알린다)
   */
  private boolean syncAttendees(
      long eventId, GraphEvent evt, long syncUserId, String syncAccountEmail) {
    boolean hasAttendees = evt.attendees() != null && !evt.attendees().isEmpty();
    boolean hasOrganizer =
        evt.organizer() != null
            && evt.organizer().emailAddress() != null
            && evt.organizer().emailAddress().address() != null;
    if (!hasAttendees && !hasOrganizer) return false; // 참석자 정보 없음 — 건드리지 않음

    // 1) target 구성: identity(키) → 행 스펙.
    Map<String, Spec> target = new LinkedHashMap<>();

    if (hasOrganizer) {
      var em = evt.organizer().emailAddress();
      Spec s =
          resolveSpec(
              em.name(), em.address(), "ORGANIZER", "ACCEPTED", syncUserId, syncAccountEmail);
      target.put(identity(s.userId(), s.externalEmail()), s);
    }
    if (hasAttendees) {
      for (GraphEventAttendee a : evt.attendees()) {
        if (a.emailAddress() == null || a.emailAddress().address() == null) continue;
        String rsvp =
            GraphCalendarClient.rsvpFromGraphResponse(
                a.status() == null ? null : a.status().response());
        Spec s =
            resolveSpec(
                a.emailAddress().name(),
                a.emailAddress().address(),
                "ATTENDEE",
                rsvp,
                syncUserId,
                syncAccountEmail);
        // 조직자가 attendees 에도 들어오면(드묾) ORGANIZER 우선 — 이미 있으면 덮어쓰지 않음.
        target.putIfAbsent(identity(s.userId(), s.externalEmail()), s);
      }
    }

    // 2) 기존 행 로드 + identity 집합 + RSVP 맵(변경 여부 guard 용).
    var existing = attendeeRepo.findByEvent(eventId);
    Set<String> existingIds = new HashSet<>();
    java.util.Map<String, String> existingRsvp = new java.util.HashMap<>();
    for (var r : existing) {
      String key = identity(r.userId(), r.externalEmail());
      existingIds.add(key);
      existingRsvp.put(key, r.rsvpStatus());
    }

    boolean changed = false;
    // 3) 삭제: 기존에 있지만 target 에 없는 행.
    for (var r : existing) {
      // AGENT 는 Graph 에 전송하지 않는 로컬 전용 구성 — sync 가 지우면 안 됨.
      if ("AGENT".equals(r.kind())) continue;
      String id = identity(r.userId(), r.externalEmail());
      if (!target.containsKey(id)) {
        if (r.userId() != null) attendeeRepo.deleteByEventAndUser(eventId, r.userId());
        else attendeeRepo.deleteByEventAndExternalEmail(eventId, r.externalEmail());
        changed = true;
      }
    }

    // 4) 추가/갱신.
    for (var e : target.entrySet()) {
      Spec s = e.getValue();
      if (!existingIds.contains(e.getKey())) {
        if (s.userId() != null) attendeeRepo.insert(eventId, s.userId(), null, s.role(), s.rsvp());
        else
          attendeeRepo.insertExternal(
              eventId, s.externalEmail(), s.externalName(), s.role(), s.rsvp());
        changed = true;
      } else if (!"ORGANIZER".equals(s.role()) && !s.rsvp().equals(existingRsvp.get(e.getKey()))) {
        // RSVP 변경 반영(조직자는 항상 ACCEPTED 고정 — 갱신 안 함).
        if (s.userId() != null) attendeeRepo.updateRsvp(eventId, s.userId(), s.rsvp());
        else attendeeRepo.updateRsvpByExternalEmail(eventId, s.externalEmail(), s.rsvp());
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Outlook 범주 → 캘린더 주인의 태그(WP-714). 범주 이름으로 주인의 태그를 찾고(대소문자 무시, 없으면 이름 해시 색으로 만든다) 일정마다 OUTLOOK 출처
   * 연결을 범주 목록과 똑같이 맞춘다. 앱에서 붙인 연결(APP)·다른 사람의 태그는 건드리지 않는다.
   *
   * <p>달력 하나의 일정을 모아 배치로 처리한다: 이름 → 태그 id 한 번, 연결 맞추기 한 번({@link
   * CalendarTagRepository#replaceOutlookLinks} — 바뀐 연결만 지우고 넣는다). 범주 이름은 API 의 50자 제한을 받지 않는다 —
   * Outlook 이 허용한 이름을 그대로 쓴다(최대 255).
   */
  private void syncCategoryTags(long userId, Map<Long, List<String>> categoriesByEvent) {
    if (categoriesByEvent.isEmpty()) return;
    Set<String> names = new LinkedHashSet<>();
    for (List<String> cats : categoriesByEvent.values()) {
      for (String c : cats) {
        String n = cleanCategory(c);
        if (n != null) names.add(n);
      }
    }
    // 키는 정리한 범주 이름 그대로 — 대소문자 접기는 DB(lower)만 한다(Java 와 PG 의 소문자 규칙이 어긋나는 이름에서 연결이 빠지지 않게).
    Map<String, Long> tagIdByName =
        tagRepo.findOrCreateByNames(userId, names, CalendarPalette::forName);
    Map<Long, Set<Long>> wantByEvent = new HashMap<>();
    for (var entry : categoriesByEvent.entrySet()) {
      Set<Long> want = new HashSet<>();
      for (String c : entry.getValue()) {
        String n = cleanCategory(c);
        if (n != null) want.add(tagIdByName.get(n));
      }
      want.removeIf(Objects::isNull);
      wantByEvent.put(entry.getKey(), want);
    }
    tagRepo.replaceOutlookLinks(userId, wantByEvent);
  }

  /** 범주 이름 정리 — 앞뒤 공백 제거, 빈 이름은 버리고 컬럼 상한(255)을 넘으면 자른다. */
  private static String cleanCategory(String raw) {
    if (raw == null) return null;
    String n = raw.strip();
    if (n.isEmpty()) return null;
    return n.length() > 255 ? n.substring(0, 255) : n;
  }

  /** 이메일 → 내부 user(매칭) 또는 외부 스펙 결정. */
  private Spec resolveSpec(
      String name,
      String email,
      String role,
      String rsvp,
      long syncUserId,
      String syncAccountEmail) {
    // ① 동기화 계정 이메일(alias/proxy 포함) → 동기화 user
    if (syncAccountEmail != null && syncAccountEmail.equalsIgnoreCase(email)) {
      return new Spec(syncUserId, null, null, role, rsvp);
    }
    // ② 내부 user 이메일 매칭
    Long matched = userRepo.findByEmailIgnoreCase(email).map(u -> u.id()).orElse(null);
    if (matched != null) return new Spec(matched, null, null, role, rsvp);
    // ③ 외부 참석자 행
    return new Spec(null, email, name, role, rsvp);
  }

  /** 내부/외부 참석자 동일성 키. */
  private static String identity(Long userId, String externalEmail) {
    return userId != null ? "U:" + userId : "E:" + externalEmail.toLowerCase();
  }

  /**
   * Graph calendarColor → 팔레트 키 변환.
   *
   * <p>COLOR_MAP 조회 후 CalendarPalette.isValid() 검증 — 미인식 또는 팔레트 외 키는 blue 폴백.
   */
  /**
   * Graph 색 → 팔레트 키 해석. 매핑이 유효하고 이 계정에서 아직 안 쓰였으면 그대로 사용, 아니면(dead key 또는 다른 캘린더와 충돌) {@link
   * #PALETTE_ORDER} 순서로 미사용 키를 찾아 대체한다 — 한 계정 안의 여러 캘린더가 전부 blue 로 수렴하던 문제(#825) 방지.
   */
  private static String resolveColor(String graphColor, Set<String> usedByAccount) {
    String mapped = graphColor == null ? null : COLOR_MAP.get(graphColor);
    if (CalendarPalette.isValid(mapped) && !usedByAccount.contains(mapped)) {
      return mapped;
    }
    for (String candidate : PALETTE_ORDER) {
      if (!usedByAccount.contains(candidate)) return candidate;
    }
    // 캘린더가 8개를 초과하는 극단적인 경우 — 더 이상 배정할 미사용 색이 없으므로 기본값으로 폴백.
    return CalendarPalette.DEFAULT;
  }
}
