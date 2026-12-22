package com.workplace.board.dto;

import java.time.OffsetDateTime;
import java.util.List;

/**
 * 필독 글의 읽음 현황(WP-3167). total 은 지금 대상(범위 안 활성 사람) 수, readCount 는 그중 「확인」한 사람 수이며 명단은 이름순이다.
 * canRemind 는 필독 중이고 오늘 아직 다시 알리지 않았으며 받을 사람(안 읽은 대상 − 요청한 사람 − 알림 설정에서 끈 사람)이 있을 때만 참이다.
 */
public record ReadStatus(
    int total,
    int readCount,
    List<Read> read,
    List<PersonRef> unread,
    boolean remindedToday,
    boolean canRemind) {

  /** 확인한 사람과 확인한 때. */
  public record Read(PersonRef person, OffsetDateTime confirmedAt) {}
}
