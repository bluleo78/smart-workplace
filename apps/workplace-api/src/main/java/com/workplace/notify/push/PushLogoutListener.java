package com.workplace.notify.push;

import com.workplace.auth.outbound.PushDeviceLoggedOutEvent;
import lombok.RequiredArgsConstructor;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/** 로그아웃한 기기의 푸시 등록을 지운다(WP-3461). */
@Component
@RequiredArgsConstructor
public class PushLogoutListener {

  private final PushSubscriptionRepository repo;

  /**
   * 동기 리스너다({@code @Async}·AFTER_COMMIT 아님) — 끝내는 세션들의 잠금을 쥔 로그아웃 트랜잭션 안에서 지워야, 다음 사용자가 같은 endpoint
   * 를 등록하기 전에 삭제가 끝나고 로그아웃 응답 시점에 이미 반영돼 있다.
   */
  @EventListener
  public void onPushDeviceLoggedOut(PushDeviceLoggedOutEvent event) {
    repo.deleteByUserAndEndpoint(event.userId(), event.endpoint(), event.registeredBefore());
  }
}
