package com.workplace.calendar.holiday;

import lombok.RequiredArgsConstructor;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/** 매일 04:00(서울)에 올해·내년 공휴일을 특일 정보로 갱신한다. ShedLock 으로 여러 인스턴스 중 하나만 돈다. 키가 없으면 서비스가 건너뛴다. */
@Component
@RequiredArgsConstructor
public class HolidayRefreshScheduler {
  private final HolidayRefreshService service;

  /** 스케줄 진입점. */
  @Scheduled(cron = "0 0 4 * * *", zone = "Asia/Seoul")
  @SchedulerLock(name = "HolidayRefreshScheduler.scheduled")
  public void scheduled() {
    service.refreshCurrentAndNext();
  }
}
