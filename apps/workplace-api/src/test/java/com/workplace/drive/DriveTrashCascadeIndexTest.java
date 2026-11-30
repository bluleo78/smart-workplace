package com.workplace.drive;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.support.IntegrationTestBase;
import java.util.List;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.Test;

/**
 * 드라이브 휴지통 연쇄 삭제가 쓰는 부모·폴더 조회용 인덱스를 고정한다(WP-2204).
 *
 * <p>휴지통 비우기·복원은 drive_folder.parent_id 와 drive_file.folder_id 로 하위를 반복 조회한다. 인덱스가 없으면 행 수만큼 순차 스캔이
 * 되므로, 인덱스 존재와 플래너가 실제로 그 인덱스를 고르는지를 함께 확인한다.
 */
class DriveTrashCascadeIndexTest extends IntegrationTestBase {

  /** 지정 인덱스가 pg_indexes 에 존재하는지 확인한다. */
  private boolean indexExists(String table, String index) {
    return baseDsl.fetchCount(
            DSL.table("pg_indexes"),
            DSL.field("schemaname")
                .eq(DSL.field("current_schema()", String.class))
                .and(DSL.field("tablename").eq(table))
                .and(DSL.field("indexname").eq(index)))
        > 0;
  }

  /** 순차 스캔을 꺼 같은 트랜잭션 안에서 EXPLAIN 계획 전체를 문자열로 돌려준다(인덱스 사용 가능 여부 판정용). */
  private String explain(String sql) {
    List<String> lines =
        baseDsl.transactionResult(
            cfg -> {
              var tx = DSL.using(cfg);
              tx.execute("SET LOCAL enable_seqscan = off");
              return tx.fetch("EXPLAIN " + sql).getValues(0, String.class);
            });
    return String.join("\n", lines);
  }

  @Test
  void drive_folder_parent_id_인덱스가_있고_조회에_쓰인다() {
    assertThat(indexExists("drive_folder", "idx_drive_folder_parent")).isTrue();
    assertThat(explain("SELECT 1 FROM drive_folder WHERE parent_id = 1"))
        .contains("idx_drive_folder_parent");
  }

  @Test
  void drive_file_folder_id_인덱스가_있고_조회에_쓰인다() {
    assertThat(indexExists("drive_file", "idx_drive_file_folder_id")).isTrue();
    assertThat(explain("SELECT 1 FROM drive_file WHERE folder_id = 1"))
        .contains("idx_drive_file_folder_id");
  }
}
