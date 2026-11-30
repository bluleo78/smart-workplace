package com.workplace.mail.service;

import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.mail.repository.EmailContentRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 미참조 email_content 고아 행 정기 스윕(백스톱 GC).
 *
 * <p>envelope 삭제 시 refcount GC({@link
 * com.workplace.mail.repository.EmailMessageRepository#deleteByFolder} 등)가 주 경로이지만, 예외나 다른 삭제 경로에서
 * 누락된 고아 content 를 주기적으로 정리한다.
 *
 * <p>순수 DB 작업이므로 IMAP/LLM 와 달리 트랜잭션 안에서 실행해도 안전하다. 테넌트별로 GUC 가 주입된 트랜잭션 안에서 삭제를 실행한다 —
 * email_content 는 테넌트 RLS 가 적용된 테이블이므로 GUC 없이 실행하면 고아 행을 가려 실효 없이 리턴된다.
 *
 * <p>고아가 밀려도 스케줄러 문장 제한(30초)에 걸리지 않게 {@link TenantScopedRunner#drainInBatches} 로 묶음마다 새 트랜잭션에서
 * 지운다(WP-2205).
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class MailContentGcSweeper {

  private final TenantScopedRunner tenantRunner;
  private final EmailContentRepository contentRepo;

  /** 스케줄 진입점 — 이전 사이클 완료 후 1시간 뒤 재실행. 기동 후 2분 뒤 첫 실행으로 초기화를 기다린다. */
  @Scheduled(fixedDelay = 3_600_000, initialDelay = 120_000)
  @SchedulerLock(name = "MailContentGcSweeper.scheduled")
  public void scheduled() {
    sweepAllTenants();
  }

  /**
   * 모든 활성 테넌트를 순회하며 고아 email_content 를 묶음으로 삭제한다. 테스트에서 직접 호출하는 진입점.
   *
   * <p>테넌트 컨텍스트·문장 제한 범위·실패 격리·묶음마다의 트랜잭션(GUC 주입)은 러너가 맡는다(WP-2205). 딸린 첨부 추출 사본(WP-358)은 묶음마다 삭제
   * 직전에 만료시킨다.
   */
  public void sweepAllTenants() {
    log.debug("메일 content GC 스윕 시작");

    // 합계는 묶음마다 고른 수의 합이다(그사이 다시 참조돼 남은 행 포함) — 그래서 「처리한 수」로 적는다.
    int processed = tenantRunner.drainInBatches(batch -> contentRepo.deleteAllOrphans(batch));

    if (processed > 0) {
      log.info("고아 email_content {} 건 처리(전 테넌트)", processed);
    }
    log.debug("메일 content GC 스윕 완료");
  }
}
