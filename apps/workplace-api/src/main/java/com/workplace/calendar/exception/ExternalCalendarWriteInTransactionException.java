package com.workplace.calendar.exception;

/**
 * 트랜잭션이 열린 상태(AI·채팅의 확인 카드 승인 등)에서는 할 수 없는 외부 동기화(Outlook) 캘린더 일정 쓰기 — 409.
 *
 * <p>외부 쓰기는 Graph HTTP 를 트랜잭션 밖에서 호출해야 한다("HTTP 는 어떤 tx 안에서도 금지", #232 커넥션 점유 방지). REST 경로는
 * 비-@Transactional 이라 안전하지만, ConfirmActionDispatcher ← HomeProposalService.confirm /
 * MessagingProposalService.confirmWithBody 의 @Transactional 컨텍스트에서 진입하면 오케스트레이터의 REQUIRED
 * txTemplate 이 호출자 tx 에 합류해 Graph HTTP 가 tx 안에서 실행된다. 가드로 진입을 차단하고, 정식 수정(confirm
 * 서비스의 @Transactional 범위 축소)은 후속 #548 에서 다룬다.
 *
 * <p>확인 카드 사전검증(CalendarEventService 의 validate*)도 같은 예외를 던져, 승인해도 늘 실패할 카드가 만들어지지 않게 한다(WP-3603).
 * 문구는 사용자와 AI 가 그대로 읽으므로 내부 용어를 넣지 않는다.
 */
public class ExternalCalendarWriteInTransactionException extends RuntimeException {
  public ExternalCalendarWriteInTransactionException() {
    super("Outlook 캘린더의 일정은 여기서 대신 만들거나 바꾸거나 지울 수 없습니다. 캘린더 화면에서 직접 해 주세요.");
  }
}
