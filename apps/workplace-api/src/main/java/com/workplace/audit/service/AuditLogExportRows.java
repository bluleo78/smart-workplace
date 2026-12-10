package com.workplace.audit.service;

import com.workplace.audit.dto.AuditLogExportKey;
import com.workplace.audit.dto.AuditLogResponse;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Iterator;
import java.util.List;
import java.util.NoSuchElementException;

/**
 * 내보내기 행을 키셋 페이지 단위로 지연해서 읽는 Iterable(WP-2666). 버퍼가 비면 그때 서비스가 짧은 트랜잭션으로 다음 페이지를 읽어 오므로, 힙에는 한 페이지만
 * 올라가고 DB 커넥션도 페이지를 읽는 동안에만 쥔다. 한 번만 순회할 수 있다(두 번째 iterator() 는 거절).
 */
public class AuditLogExportRows implements Iterable<List<String>> {

  private final AuditLogExportService service;
  private final AuditLogExportService.Prepared prepared;
  private boolean iterated;

  public AuditLogExportRows(
      AuditLogExportService service, AuditLogExportService.Prepared prepared) {
    this.service = service;
    this.prepared = prepared;
  }

  @Override
  public Iterator<List<String>> iterator() {
    if (iterated) {
      throw new IllegalStateException("내보내기 행은 한 번만 순회할 수 있습니다");
    }
    iterated = true;
    return new Iterator<>() {
      private final Deque<AuditLogResponse> buffer = new ArrayDeque<>();
      private AuditLogExportKey after;
      private boolean finished;
      // 직전에 읽은 페이지가 pageSize 보다 짧았는지 — 그러면 더 읽을 행이 없다.
      private boolean lastPageShort;

      /**
       * 버퍼가 비었으면 다음 페이지를 채운다. 더 낼 행이 없으면 false. count 는 상한이 아니다 — 범위는 anchor·maxId 가 이미 묶고 있어,
       * count 로 자르면 늦게 커밋된 행이 끼었을 때 정상 마지막 행만 잘린다. 대신 빈 페이지이거나 pageSize 보다 짧은 페이지를 읽으면 끝낸다(count 가
       * 0 이면 DB 를 부르지 않는다). 한계: prepare 전에 id 를 받았지만 커밋이 뒤인 행이 범위 안에 끼면 파일이 count(기록) 보다 많을 수 있다 —
       * 행을 빼지는 않는다.
       */
      private boolean fill() {
        if (!buffer.isEmpty()) {
          return true;
        }
        if (finished || prepared.count() == 0 || lastPageShort) {
          finished = true;
          return false;
        }
        List<AuditLogResponse> page = service.readPage(prepared, after);
        if (page.isEmpty()) {
          finished = true;
          return false;
        }
        lastPageShort = page.size() < service.pageSize();
        buffer.addAll(page);
        return true;
      }

      @Override
      public boolean hasNext() {
        return fill();
      }

      @Override
      public List<String> next() {
        if (!fill()) {
          throw new NoSuchElementException();
        }
        AuditLogResponse r = buffer.poll();
        // 마지막으로 낸 행이 다음 페이지의 시작 지점이 된다.
        after = new AuditLogExportKey(r.actionTime(), r.id());
        return AuditLogCsv.toRow(r);
      }
    };
  }
}
