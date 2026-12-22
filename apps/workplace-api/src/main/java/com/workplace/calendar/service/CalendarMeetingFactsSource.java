package com.workplace.calendar.service;

import com.workplace.calendar.dto.NoteLinkedEventResponse;
import com.workplace.calendar.repository.CalendarEventRepository;
import com.workplace.calendar.repository.EventAttendeeRepository;
import com.workplace.calendar.repository.EventAttendeeRepository.AttendeeRow;
import com.workplace.wiki.recording.minutes.MeetingFactsSource;
import com.workplace.wiki.service.WikiPageReadAccess;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 노트 회의록의 사실 줄(일시·장소·참석)을 calendar 가 내준다(WP-3233) — wiki 의 포트 {@link MeetingFactsSource} 구현. 어떤 일정이
 * 이어졌는지·누가 그 일정을 볼 수 있는지는 노트 하단 「연결된 일정」({@link CalendarEventNoteService#linkedEvents})과 같은 규칙을 쓴다.
 * 반복 회차를 옮긴 회차면 장소·참석도 옮긴 일정 것이다.
 */
@Slf4j
@Component
public class CalendarMeetingFactsSource implements MeetingFactsSource {

  private final CalendarEventNoteService noteService;
  private final WikiPageReadAccess wikiAccess;
  private final CalendarEventRepository eventRepo;
  private final EventAttendeeRepository attendeeRepo;
  private final TransactionTemplate readTx;

  public CalendarMeetingFactsSource(
      CalendarEventNoteService noteService,
      WikiPageReadAccess wikiAccess,
      CalendarEventRepository eventRepo,
      EventAttendeeRepository attendeeRepo,
      PlatformTransactionManager txManager) {
    this.noteService = noteService;
    this.wikiAccess = wikiAccess;
    this.eventRepo = eventRepo;
    this.attendeeRepo = attendeeRepo;
    this.readTx = new TransactionTemplate(txManager);
    this.readTx.setReadOnly(true);
  }

  /**
   * 사실 줄은 덧붙이는 값이라, 일정을 읽다 실패하면 빈 목록으로 답해 회의록 작성은 이어 가게 한다(일시·장소·참석만 빠진다). 읽기는 제 읽기 전용 트랜잭션에서 하고
   * 실패는 그 밖에서 잡는다. 호출자(회의록 조립)는 작업 행을 잠근 트랜잭션에 들어가기 전에 부른다 — 그 트랜잭션에 참여한 채
   * linkedEvents(@Transactional) 나 저장소에서 예외가 나면 여기서 잡아도 호출자 트랜잭션이 롤백 전용이 되어 커밋에서 작업 전체가 실패하기
   * 때문이다({@link MeetingFactsSource#linkedTo}).
   */
  @Override
  public List<Meeting> linkedTo(long callerId, long pageId) {
    try {
      return readTx.execute(st -> read(callerId, pageId));
    } catch (RuntimeException e) {
      // 메시지에 일정 내용이 섞일 수 있어 종류만 남긴다.
      log.warn("회의록 사실 줄용 일정 읽기 실패 page={} cause={}", pageId, e.getClass().getSimpleName());
      return List.of();
    }
  }

  /** 노트에 이어진 일정의 사실 값 — {@link #linkedTo} 가 연 트랜잭션 안에서. */
  private List<Meeting> read(long callerId, long pageId) {
    // 읽을 수 없는 노트면 linkedEvents 가 404 를 던진다 — 흔한 경우라 예외·경고 로그 없이 먼저 걸러 빈 목록으로 답한다.
    if (!wikiAccess.readableCards(callerId, List.of(pageId)).containsKey(pageId)) {
      return List.of();
    }
    List<NoteLinkedEventResponse> events = noteService.linkedEvents(callerId, pageId).items();
    if (events.isEmpty()) {
      return List.of();
    }
    Set<Long> sourceIds = new HashSet<>();
    events.forEach(e -> sourceIds.add(sourceId(e)));
    Map<Long, String> locations = eventRepo.findLocations(sourceIds);
    Map<Long, List<String>> names = attendeeNames(attendeeRepo.findByEvents(sourceIds));
    List<Meeting> out = new ArrayList<>(events.size());
    for (NoteLinkedEventResponse e : events) {
      long id = sourceId(e);
      out.add(
          new Meeting(
              e.startsAt(),
              e.endsAt(),
              e.allDay(),
              locations.get(id),
              names.getOrDefault(id, List.of())));
    }
    return out;
  }

  /** 값을 가져올 일정 행 — 옮긴 회차면 옮긴(override) 일정. */
  private static long sourceId(NoteLinkedEventResponse e) {
    return e.overrideEventId() != null ? e.overrideEventId() : e.eventId();
  }

  /**
   * 일정별 참석자 이름 — 같은 사람(사용자 id·외부 이메일)은 한 번, 빈 이름은 뺀다. 순서는 주최자 먼저(저장소 순서). 사용자 id·이메일이 둘 다 없는 참석자는
   * 이름으로 가린다 — 하나의 키(「enull」)로 묶으면 그런 참석자 중 첫 사람만 남는다.
   */
  static Map<Long, List<String>> attendeeNames(List<AttendeeRow> rows) {
    Map<Long, Map<String, String>> byEvent = new HashMap<>();
    for (AttendeeRow r : rows) {
      if (r.name() == null || r.name().isBlank()) {
        continue;
      }
      String key;
      if (r.userId() != null) {
        key = "u" + r.userId();
      } else if (r.externalEmail() != null && !r.externalEmail().isBlank()) {
        key = "e" + r.externalEmail();
      } else {
        key = "n" + r.name().strip();
      }
      byEvent
          .computeIfAbsent(r.eventId(), k -> new LinkedHashMap<>())
          .putIfAbsent(key, r.name().strip());
    }
    Map<Long, List<String>> out = new HashMap<>();
    byEvent.forEach((id, m) -> out.put(id, List.copyOf(m.values())));
    return out;
  }
}
