package com.workplace.global.share;

import java.util.List;

/**
 * 필독 다시 알림을 받을 사람을 알림 설정으로 거르는 포트(WP-3167). 게시판이 「몇 명에게 보냈는지」와 「보낼 사람이 있는지」를 실제로 갈 사람으로 세려고 쓴다 — 설정
 * 규칙은 notify 가 갖고, 게시판은 notify 를 직접 import 하지 않는다.
 */
public interface MustReadReminderPort {

  /** 다시 알림을 받겠다고 둔 사람만 입력 순서대로 돌려준다. */
  List<Long> remindable(List<Long> userIds, long senderId);
}
