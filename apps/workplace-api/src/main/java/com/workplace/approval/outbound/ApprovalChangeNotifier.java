package com.workplace.approval.outbound;

import com.workplace.global.realtime.ResourceChangedEvent;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;

/**
 * 결재 문서 변경 → {@link ResourceChangedEvent} 발행 헬퍼 (WP-3633). 회수처럼 알림이 나가지 않는 처리도 있어, 열려 있는 결재함·홈
 * 위젯·문서 화면이 새로고침 없이 따라오게 한다. 수신자는 기안자와 결재선 사람이고, payload 에 제목·이름은 싣지 않는다. 반드시 쓰기 트랜잭션 안에서 호출해야
 * 한다(AFTER_COMMIT).
 */
@Component
@RequiredArgsConstructor
public class ApprovalChangeNotifier {

  /** 리소스 이름 — 프론트 무효화 맵(resourceInvalidation RULES) 키와 계약 테스트로 일치를 고정한다. */
  public static final String RESOURCE_APPROVAL = "approval";

  private final ApplicationEventPublisher publisher;

  /** 문서의 상태·차례가 바뀜(상신·승인·동의·반대·반려·보류·회수). */
  public void documentChanged(long documentId, Long actorId) {
    publisher.publishEvent(
        ResourceChangedEvent.of(
            RESOURCE_APPROVAL,
            ResourceChangedEvent.OP_UPDATED,
            ApprovalAudienceResolver.SCOPE,
            documentId,
            List.of(documentId),
            Map.of(),
            actorId));
  }
}
