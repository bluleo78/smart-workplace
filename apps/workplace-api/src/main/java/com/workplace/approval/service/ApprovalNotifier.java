package com.workplace.approval.service;

import com.workplace.approval.outbound.ApprovalNotifyEvent;
import com.workplace.approval.outbound.ApprovalNotifyKind;
import com.workplace.approval.repository.ApprovalDocumentRepository;
import com.workplace.approval.repository.ApprovalFormRepository;
import com.workplace.global.tenant.TenantContext;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;

/**
 * 결재 알림 이벤트 발행자(WP-3196) — 처리 트랜잭션 안에서 {@link ApprovalNotifyEvent} 를 발행한다. 받는 사람에서 행위자를 빼고 비면 발행하지
 * 않는다(내가 한 일을 나에게 알리지 않게). 정지·비활성된 사람도 뺀다 — 남은 푸시 구독으로 문서 제목이 나가지 않게 하려는 것이다. 실제 알림 생성은 notify 가 커밋
 * 뒤 비동기로 한다.
 */
@Component
@RequiredArgsConstructor
public class ApprovalNotifier {

  private final ApplicationEventPublisher events;
  private final ApprovalFormRepository formRepository;
  private final ApprovalDocumentRepository documentRepository;

  /**
   * 차례가 turnUserId 에게 넘어감 — TURN 을 보낸다. 차례인 사람이 더는 결재할 수 없는 상태(정지·비활성·AI)이면 TURN 대신 기안자에게 처리 불가를
   * 알린다. 정지된 사람의 브라우저에 남은 푸시 구독으로 문서 제목이 나가지 않게 하려는 것이다.
   */
  public void turnStarted(long documentId, long drafterId, long actorId, long turnUserId, int seq) {
    if (formRepository.findAssignableUserIds(Set.of(turnUserId)).contains(turnUserId)) {
      send(documentId, ApprovalNotifyKind.TURN, actorId, List.of(turnUserId));
    } else {
      unavailable(documentId, drafterId, seq);
    }
  }

  /**
   * 처리 불가로 표시했던 차례의 결재자가 다시 결재할 수 있게 됨(주기 점검) — 표시를 비우고 그 결재자에게 차례를 알린다(행위자 없음). 정지된 동안 넘어온 차례는 알림을
   * 받지 못했고, 표시를 비워야 또 정지됐을 때 기안자에게 다시 알릴 수 있다. 그사이 회수·처리됐으면 알리지 않는다.
   *
   * @return 이번에 알렸으면 true
   */
  public boolean turnRecovered(long documentId, long turnUserId, int seq) {
    if (!documentRepository.clearUnavailableNotified(documentId, seq)) {
      return false;
    }
    publish(documentId, ApprovalNotifyKind.TURN, null, List.of(turnUserId));
    return true;
  }

  /** 참조자 전원에게 참조 지정을 알린다(상신 때 한 번). */
  public void references(long documentId, long actorId, List<Long> referenceUserIds) {
    publish(documentId, ApprovalNotifyKind.REFERENCE, actorId, referenceUserIds);
  }

  /** 처리 결과(APPROVED·REJECTED·HELD)를 기안자에게 알린다. */
  public void result(long documentId, ApprovalNotifyKind kind, long actorId, long drafterId) {
    publish(documentId, kind, actorId, List.of(drafterId));
  }

  /**
   * 차례인 결재자가 처리할 수 없음을 기안자에게 알리고 그 단계를 알렸다고 표시한다(행위자 없음). 그사이 회수·처리돼 그 차례가 아니거나 이미 알렸으면 알리지 않는다.
   * 기안자도 정지돼 받을 사람이 없어도 표시는 남긴다 — 결재자가 복귀하면 {@link #turnRecovered} 가 이 표시로 차례 알림을 보낸다.
   *
   * @return 이번에 표시했으면 true
   */
  public boolean unavailable(long documentId, long drafterId, int seq) {
    if (!documentRepository.markUnavailableNotified(documentId, seq)) {
      return false;
    }
    publish(documentId, ApprovalNotifyKind.APPROVER_UNAVAILABLE, null, List.of(drafterId));
    return true;
  }

  /** 받는 사람에서 정지·비활성된 사람을 빼고 {@link #send}. */
  private void publish(long documentId, ApprovalNotifyKind kind, Long actorId, List<Long> to) {
    Set<Long> active = formRepository.findAssignableUserIds(to);
    send(documentId, kind, actorId, to.stream().filter(active::contains).toList());
  }

  /** 활성인지 이미 확인한 받는 사람에서 행위자(없으면 null)를 빼고 남으면 발행. */
  private void send(long documentId, ApprovalNotifyKind kind, Long actorId, List<Long> to) {
    List<Long> recipients =
        to.stream().filter(id -> !Objects.equals(id, actorId)).distinct().toList();
    if (recipients.isEmpty()) {
      return;
    }
    events.publishEvent(
        new ApprovalNotifyEvent(TenantContext.require(), documentId, kind, actorId, recipients));
  }
}
