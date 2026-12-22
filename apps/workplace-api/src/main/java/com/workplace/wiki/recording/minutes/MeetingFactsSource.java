package com.workplace.wiki.recording.minutes;

import java.time.OffsetDateTime;
import java.util.List;

/**
 * 노트에 이어진 일정의 사실(일시·장소·참석)을 읽는 포트(WP-3233). calendar 가 구현한다 — wiki 가 calendar 를 import 하지 않고,
 * calendar 는 이 포트만 안다(CalendarWikiBoundaryArchTest). 회의록 머리의 사실 줄에 쓴다.
 */
public interface MeetingFactsSource {

  /**
   * 일정 한 건(반복이면 그 회차).
   *
   * @param end 종일이면 마지막 날 다음 자정(반열림)
   * @param attendees 참석자 이름(같은 사람은 한 번, 빈 이름 제외)
   */
  record Meeting(
      OffsetDateTime start,
      OffsetDateTime end,
      boolean allDay,
      String location,
      List<String> attendees) {}

  /**
   * 노트에 이어진 일정 중 callerId 가 볼 수 있는 것. 노트를 읽을 수 없거나 일정을 읽다 실패하면 빈 목록 — 사실 줄은 덧붙이는 값이라 회의록 작성을 막지
   * 않는다. 트랜잭션 밖에서 부른다 — 구현은 제 읽기 트랜잭션을 열고 그 밖에서 실패를 잡는데, 호출자 트랜잭션 안에서 부르면 그 트랜잭션에 참여해 실패가 호출자 트랜잭션을
   * 롤백 전용으로 만든다.
   */
  List<Meeting> linkedTo(long callerId, long pageId);
}
