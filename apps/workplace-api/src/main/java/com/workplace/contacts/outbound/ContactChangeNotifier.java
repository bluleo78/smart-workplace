package com.workplace.contacts.outbound;

import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.realtime.UserAudienceResolver;
import com.workplace.global.tenant.TenantContext;
import com.workplace.tenant.outbound.TenantAudienceResolver;
import com.workplace.user.outbound.TenantAdminAudienceResolver;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;

/**
 * 외부 연락처·즐겨찾기 변경 → {@link ResourceChangedEvent} 발행 헬퍼 (WP-64). SHARED 연락처는 테넌트 전원의 목록에 보이므로 TENANT
 * 로, PERSONAL 은 소유자와 관리자에게 보낸다(관리자는 그룹 「소속 멤버」로 남의 개인 연락처를 볼 수 있다 — WP-547·WP-2683). 즐겨찾기는 호출자 본인
 * 화면에만 영향이 있어 USER 로 보내고 대상 종류·id 를 식별 필드로 싣는다. 반드시 쓰기 트랜잭션 안에서 호출해야 한다(AFTER_COMMIT).
 */
@Component
@RequiredArgsConstructor
public class ContactChangeNotifier {

  /** 리소스 이름 — 프론트 무효화 맵(resourceInvalidation RULES) 키와 계약 테스트로 일치를 고정한다. */
  public static final String RESOURCE_CONTACT = "contact";

  private final ApplicationEventPublisher publisher;

  /**
   * 연락처 자체의 생성·수정·삭제. sharedBeforeOrAfter — 변경 전이나 후 어느 한쪽이라도 SHARED 였는지(공유→개인 전환 시에도 다른 구성원의 목록에서
   * 사라져야 하므로 TENANT 로 보낸다). ownerId 는 연락처 소유자(ADMIN 이 대신 수정해도 소유자 기준). PERSONAL 이면 소유자(USER) 이벤트에
   * 더해 워크스페이스 활성 관리자(TENANT_ADMIN) 이벤트를 하나 더 낸다. 행위자는 소유자 이벤트에만 싣는다 — 디스패처는 actorId 를 늘 수신자에 더하므로 두
   * 이벤트에 모두 실으면 변경한 사람이 늘 두 번 받는다(WP-2683 리뷰 후속). 그래도 관리자 이벤트의 대상이기도 한 사람(소유자나 행위자가 관리자)은 두 번 받는다 —
   * 무효화는 멱등이라 중복 제거하지 않는다.
   */
  public void contactChanged(
      String op, long contactId, long ownerId, boolean sharedBeforeOrAfter, Long actorId) {
    if (sharedBeforeOrAfter) {
      publish(op, contactId, TenantAudienceResolver.SCOPE, TenantContext.require(), actorId);
      return;
    }
    publish(op, contactId, UserAudienceResolver.SCOPE, ownerId, actorId);
    publish(op, contactId, TenantAdminAudienceResolver.SCOPE, TenantContext.require(), null);
  }

  /** 연락처 하나의 변경 이벤트를 주어진 수신 범위(scope·scopeId)로 발행한다 — 범위만 다른 이벤트를 여럿 낼 때 나머지 값을 한곳에 둔다. */
  private void publish(String op, long contactId, String scope, long scopeId, Long actorId) {
    publisher.publishEvent(
        ResourceChangedEvent.of(
            RESOURCE_CONTACT, op, scope, scopeId, List.of(contactId), Map.of(), actorId));
  }

  /**
   * 구성원(멤버) 프로필의 이름·이메일 변경(WP-2898) — 연락처 목록에는 구성원이 SHARED 처럼 전원에게 보이므로 TENANT 범위로 낸다. 어떤 연락처가
   * 바뀌었는지 ids 는 비우고(목록 전체를 다시 받게 한다), 행위자는 바꾼 구성원 본인이다.
   */
  public void memberChanged(long tenantId, long userId) {
    publisher.publishEvent(
        ResourceChangedEvent.of(
            RESOURCE_CONTACT,
            "updated",
            TenantAudienceResolver.SCOPE,
            tenantId,
            List.of(),
            Map.of(),
            userId));
  }

  /** 즐겨찾기 추가·해제 — 호출자 본인의 목록에만 영향하고 이벤트에 대상 연락처를 함께 싣는다. */
  public void favoriteChanged(
      String op, long callerId, String targetType, long targetId, String originId) {
    Map<String, Object> attrs =
        originId == null
            ? Map.of(
                "favorite", true,
                "favoriteTargetType", targetType,
                "favoriteTargetId", targetId)
            : Map.of(
                "favorite", true,
                "favoriteTargetType", targetType,
                "favoriteTargetId", targetId,
                "favoriteOriginId", originId);
    publisher.publishEvent(
        ResourceChangedEvent.of(
            RESOURCE_CONTACT,
            op,
            UserAudienceResolver.SCOPE,
            callerId,
            "EXTERNAL".equals(targetType) ? List.of(targetId) : List.of(),
            attrs,
            callerId));
  }
}
