package com.workplace.calendar.service;

import com.workplace.calendar.dto.CalendarEventResponse;
import com.workplace.calendar.dto.FreeBusyResponse;
import com.workplace.calendar.dto.FreeBusyResponse.BusySlot;
import com.workplace.calendar.dto.FreeBusyResponse.UserFreeBusy;
import com.workplace.calendar.repository.CalendarEventExceptionRepository;
import com.workplace.calendar.repository.CalendarEventRepository;
import com.workplace.global.tenant.MembershipGuard;
import com.workplace.user.dto.UserResponse;
import com.workplace.user.repository.UserRepository;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 참석자 바쁨 조회(WP-3170) — 다른 구성원의 일정을 구간·kind 로만 투영해 돌려준다.
 *
 * <p>일정 수집은 {@link CalendarEventService#listForBusy} 가 맡아 반복 전개·예외 회차·끊긴 계정 숨김·중복 제거를 그대로 따른다. 여기서는
 * 거절한 일정·표시 형식이 free 인 일정을 빼고 겹침을 합칠 뿐이며, 제목·장소·일정 id 는 응답에 옮기지 않는다.
 */
@Service
@RequiredArgsConstructor
public class FreeBusyService {

  static final int MAX_USERS = 30;
  static final Duration MAX_RANGE = Duration.ofDays(31);

  private final CalendarEventService eventService;
  private final MembershipGuard membershipGuard;
  private final UserRepository userRepo;
  private final CalendarEventRepository eventRepo;
  private final CalendarEventExceptionRepository exceptionRepo;

  /**
   * userIds 각자의 [from,to) 바쁜 구간을 요청 순서대로 돌려준다. 다른 테넌트·없는 사용자는 오류 없이 결과에서 뺀다(존재 여부를 흘리지 않으려는 것).
   *
   * @param callerId 조회하는 사람 — excludeEventId 일정에 접근할 수 있는지(주인이거나 참석자) 판단에 쓴다.
   * @param excludeEventId 이 일정(반복이면 마스터 포함 모든 회차, 「이 회차만」 고친 회차 포함)은 바쁨에서 뺀다 — 일정을 옮길 때 자기 자신과 겹치지
   *     않게 한다. Works 일정 id 기준이라 참석자의 Outlook 동기화 사본(다른 id)은 빠지지 않는다. 호출자가 접근할 수 없는 일정 id 는 남의 일정
   *     존재를 떠보는 데 못 쓰도록 오류 없이 무시한다. null 이면 없음.
   */
  @Transactional(readOnly = true)
  public FreeBusyResponse query(
      long callerId,
      List<Long> userIds,
      OffsetDateTime from,
      OffsetDateTime to,
      Long excludeEventId) {
    Set<Long> requested = userIds == null ? Set.of() : new LinkedHashSet<>(userIds);
    if (requested.isEmpty() || requested.size() > MAX_USERS) {
      throw new IllegalArgumentException("조회할 사용자는 1명 이상 " + MAX_USERS + "명 이하여야 합니다");
    }
    if (!from.isBefore(to)) {
      throw new IllegalArgumentException("조회 기간의 시작(from)이 끝(to)보다 빨라야 합니다");
    }
    if (Duration.between(from, to).compareTo(MAX_RANGE) > 0) {
      throw new IllegalArgumentException("조회 기간은 " + MAX_RANGE.toDays() + "일 이하여야 합니다");
    }

    Set<Long> excluded = excludedEventIds(callerId, excludeEventId);
    Set<Long> foreign = new HashSet<>(membershipGuard.foreignUserIds(requested));
    List<Long> candidates = requested.stream().filter(id -> !foreign.contains(id)).toList();
    Map<Long, UserResponse> users =
        userRepo.findByIds(candidates).stream()
            .collect(Collectors.toMap(UserResponse::id, Function.identity()));

    List<UserFreeBusy> result = new ArrayList<>();
    for (Long id : candidates) {
      UserResponse user = users.get(id);
      if (user == null) {
        continue;
      }
      result.add(
          new UserFreeBusy(id, user.username(), user.name(), busyOf(id, from, to, excluded)));
    }
    return new FreeBusyResponse(result);
  }

  /**
   * 바쁨에서 뺄 일정 id 집합 — 호출자가 접근할 수 있는 일정일 때만 그 id 와, 그 마스터의 「이 회차만」 고친 회차(override 행: 자기 id 를 갖고 마스터
   * id 는 목록에 싣지 않는다) id 들을 모은다. 접근할 수 없거나 없는 일정이면 빈 집합.
   */
  private Set<Long> excludedEventIds(long callerId, Long excludeEventId) {
    if (excludeEventId == null || eventRepo.findById(callerId, excludeEventId).isEmpty()) {
      return new HashSet<>();
    }
    Set<Long> ids = new HashSet<>(exceptionRepo.overrideEventIds(excludeEventId));
    ids.add(excludeEventId);
    return ids;
  }

  /** 한 사람의 일정을 거절·제외 일정·free 를 빼고 바쁜 구간으로 투영해 합친다. */
  private List<BusySlot> busyOf(
      long userId, OffsetDateTime from, OffsetDateTime to, Set<Long> excluded) {
    List<BusySlot> raw = new ArrayList<>();
    for (CalendarEventResponse e : eventService.listForBusy(userId, from, to)) {
      if (excluded.contains(e.id()) || excluded.contains(e.masterEventId())) {
        continue;
      }
      // 거절·표시 형식·「미정」 응답 규칙은 FreeBusySlots.kindOf 한 곳에 있다.
      String kind = FreeBusySlots.kindOf(e.showAs(), e.myRsvpStatus());
      if (kind != null) {
        raw.add(new BusySlot(e.startsAt(), e.endsAt(), kind));
      }
    }
    return FreeBusySlots.merge(raw, from, to);
  }
}
