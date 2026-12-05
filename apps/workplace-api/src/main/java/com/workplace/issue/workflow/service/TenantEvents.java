package com.workplace.issue.workflow.service;

import com.workplace.global.tenant.TenantContext;
import java.util.function.LongFunction;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;

/**
 * 테넌트 문맥이 있을 때만 테넌트 바깥 도메인 이벤트를 내는 헬퍼(WP-2427).
 *
 * <p>왜: 이벤트 레코드는 원시 {@code long tenantId} 를 받는데, 테넌트가 없는 스레드(스케줄러 등)에서는 {@link TenantContext#get()}
 * 이 null 이라 원시 long 으로 풀다 NPE 가 난다. 그 NPE 가 이미 쓴 이동을 되돌리므로(WP-2351·2422 와 같은 규칙) 테넌트가 없는 스레드면 바깥
 * 이벤트(알림·깨우기 등)만 건너뛰고 본 작업은 그대로 끝낸다. 건너뛴 이벤트는 깨우기·알림이 안 나가는데 흔적이 없으면 원인을 못 찾으므로 이벤트 종류와 대상 id 를 담은
 * 경고 로그를 이 한 곳에 남긴다(WP-2427 리뷰 후속).
 */
final class TenantEvents {

  private static final Logger log = LoggerFactory.getLogger(TenantEvents.class);

  private TenantEvents() {}

  /**
   * 테넌트 문맥이 있으면 팩토리로 이벤트를 만들어 발행한다. 없으면 이벤트 종류·대상 id 를 경고 로그로 남기고 건너뛴다.
   *
   * @param publisher 이벤트 발행기
   * @param eventType 낼 이벤트 클래스 — 건너뛸 때 로그에 이름을 남긴다
   * @param idLabel 대상 id 의 이름(예: "runId"·"issueId") — 로그용
   * @param id 대상 id(실행 id 가 없는 이벤트는 이슈 id) — 로그용
   * @param eventFactory 테넌트 ID 를 받아 이벤트를 만드는 팩토리 — 문맥이 없으면 호출하지 않는다
   */
  static void publishIfTenant(
      ApplicationEventPublisher publisher,
      Class<?> eventType,
      String idLabel,
      long id,
      LongFunction<Object> eventFactory) {
    Long tenantId = TenantContext.get();
    if (tenantId == null) {
      warnSkipped(eventType.getSimpleName(), idLabel, id);
      return;
    }
    publisher.publishEvent(eventFactory.apply(tenantId));
  }

  /**
   * 테넌트 문맥이 없어 바깥 처리(이벤트·깨우기)를 건너뛴 흔적을 남긴다 — 이벤트가 아닌 직접 처리(깨우기)도 같은 형식으로 남기도록 따로 연다.
   *
   * @param what 건너뛴 것의 이름(이벤트 클래스 이름 등)
   */
  static void warnSkipped(String what, String idLabel, long id) {
    log.warn("테넌트 문맥이 없어 {} 를 건너뜀 — {}={}", what, idLabel, id);
  }
}
