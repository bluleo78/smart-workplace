/** 전송 결과 — kind 는 성공/실패, seq 는 같은 결과가 연속될 때 재공지를 일으키는 증분 값. null 이면 공지 없음. */
export type SendResult = { kind: 'sent' | 'failed'; seq: number } | null;

/**
 * 채팅 전송 결과를 화면 낭독기에 알리는 시각적으로 숨겨진(sr-only) 공지 영역.
 * - 성공은 role=status(polite), 실패는 role=alert(assertive) 로 분리한다.
 * - 라이브 영역은 내용이 바뀔 때만 낭독되므로 두 영역을 항상 렌더(상시)해 두고 내용만 채운다.
 *   (조건부로 마운트하면 최초 삽입이 낭독되지 않는 낭독기가 있다.)
 * - 같은 문구가 연속 전송돼도 다시 읽히도록 span 에 seq 를 key 로 줘 노드를 새로 만든다.
 */
export function SendResultLiveRegion({
  result,
  testIdPrefix,
}: {
  result: SendResult;
  testIdPrefix: string;
}) {
  return (
    <>
      <div role="status" className="sr-only" data-testid={`${testIdPrefix}-status-live`}>
        {result?.kind === 'sent' && <span key={result.seq}>메시지를 보냈습니다</span>}
      </div>
      <div role="alert" className="sr-only" data-testid={`${testIdPrefix}-alert-live`}>
        {result?.kind === 'failed' && <span key={result.seq}>메시지를 보내지 못했습니다</span>}
      </div>
    </>
  );
}
