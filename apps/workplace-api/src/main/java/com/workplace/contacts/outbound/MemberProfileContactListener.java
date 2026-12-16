package com.workplace.contacts.outbound;

import com.workplace.global.tenant.TenantContext;
import com.workplace.user.outbound.MemberProfileChanged;
import lombok.RequiredArgsConstructor;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * 구성원 프로필(이름·이메일) 변경을 받아 열린 연락처 목록이 다시 받도록 contact 실시간 이벤트를 내는 리스너(WP-2898). user 모듈이 같은 트랜잭션에서 동기로
 * 발행하므로 알림도 같은 트랜잭션에 묶여 커밋 뒤에만 나간다. 테넌트는 이벤트에 담긴 값으로 세운다.
 */
@Component
@RequiredArgsConstructor
public class MemberProfileContactListener {

  private final ContactChangeNotifier notifier;

  /** 구성원 프로필이 바뀌면 워크스페이스 전원의 연락처 목록을 무효화한다. */
  @EventListener
  public void onMemberProfileChanged(MemberProfileChanged e) {
    TenantContext.runAs(e.tenantId(), () -> notifier.memberChanged(e.tenantId(), e.userId()));
  }
}
