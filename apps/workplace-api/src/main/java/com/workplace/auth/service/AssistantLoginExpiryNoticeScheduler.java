package com.workplace.auth.service;

import java.time.Instant;
import lombok.RequiredArgsConstructor;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 개인 비서 Gen:iA 로그인 만료 알림 스케줄러(WP-2175) — interval(기본 1시간)마다 {@link
 * AssistantLoginExpiryNoticeService#sendDue} 를 불러 만료 7일 전·만료 알림을 발송한다(설계 §5.3,
 * LoginRefreshScheduler 와 같은 모양).
 *
 * <p>중복 방지: 파드 간 동시 실행은 ShedLock 으로 막고, 그래도 겹치거나 주기가 어긋나면 발송 이력 테이블(PK)이 같은 회차를 한 건으로 접는다.
 */
@Component
@RequiredArgsConstructor
public class AssistantLoginExpiryNoticeScheduler {

  private final AssistantLoginExpiryNoticeService service;

  /** 스케줄 진입점 — 이전 회차가 끝난 뒤 interval 마다. 기동 직후 초기화를 기다리려 1분 뒤 첫 실행. */
  @Scheduled(
      fixedDelayString = "${workplace.assistant.login-expiry-notice.interval:1h}",
      initialDelay = 60_000)
  @SchedulerLock(name = "AssistantLoginExpiryNoticeScheduler.sendDue")
  public void sendDue() {
    service.sendDue(Instant.now());
  }
}
