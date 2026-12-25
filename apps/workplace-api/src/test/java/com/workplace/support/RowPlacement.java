package com.workplace.support;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;

/**
 * 동시성 통합 테스트의 공용 준비 — 행의 저장 위치를 원하는 순서로 맞춘다. 정렬 없는 순차 스캔·연쇄 삭제가 저장 위치 순서로 행을 만나므로, 잠금 순서를 가르는 테스트는
 * 저장 위치를 확정해 두어야 한다.
 */
public final class RowPlacement {

  private RowPlacement() {}

  /**
   * 행의 저장 위치를 ids 순서로 맞춘다. 배열 속 위치로 만든 임시 색인으로 CLUSTER 해 표를 그 순서로 다시 쓴다(목록 밖의 행은 뒤로 간다). 행을 되풀이해 고쳐
   * 쓰는 방법은 안 된다 — 그 페이지에 자리가 있으면 새 버전을 같은 페이지에 다시 써서 뒤 페이지로 넘어가지 않는다. CLUSTER 는 배타 잠금이 필요해 처음부터 잡는다
   * — 색인 생성의 약한 잠금을 쥔 채 올리면 그 사이 낀 세션과 교착할 수 있다. 별도 커넥션을 쓰므로 커밋된 행만 옮긴다 — 행을 쥔 세션이 없을 때, 표를 건드린
   * 트랜잭션 밖에서 불러야 한다 — 남은 세션이 표를 쥐고 있으면 멈추지 않고 lock_timeout 으로 실패한다.
   *
   * @param table 다시 쓸 표 이름(SQL 에 그대로 넣으므로 테스트의 상수만 넘긴다)
   * @param ids 원하는 저장 순서의 행 id
   */
  public static void placeInOrder(String table, List<Long> ids) throws Exception {
    // DDL 은 bind 값을 받지 않아 id(long)를 글자로 넣는다.
    String array = ids.stream().map(String::valueOf).collect(Collectors.joining(","));
    try (Connection c = RowLockWaits.ownerConnection()) {
      c.setAutoCommit(false);
      try (Statement s = c.createStatement()) {
        s.execute("set local lock_timeout = '10s'");
        s.execute("lock table " + table + " in access exclusive mode");
        s.execute(
            "create index tmp_row_placement on "
                + table
                + " (array_position(array["
                + array
                + "]::bigint[], id))");
        s.execute("cluster " + table + " using tmp_row_placement");
        s.execute("drop index tmp_row_placement");
      }
      c.commit();
      try (PreparedStatement placed =
          c.prepareStatement("select id from " + table + " where id = any(?) order by ctid")) {
        placed.setArray(1, c.createArrayOf("bigint", ids.toArray()));
        List<Long> actual = new ArrayList<>();
        try (ResultSet rs = placed.executeQuery()) {
          while (rs.next()) {
            actual.add(rs.getLong(1));
          }
        }
        assertThat(actual).as("행의 저장 위치").isEqualTo(ids);
      }
    }
  }
}
