package com.workplace.global.util;

import static com.workplace.support.NameOrderSamples.INPUT;
import static com.workplace.support.NameOrderSamples.SORTED;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.support.IntegrationTestBase;
import java.util.List;
import org.jooq.Field;
import org.jooq.SortField;
import org.jooq.Table;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.Test;

/** 공용 이름 정렬 규칙(WP-3449) — jOOQ 식과 생 SQL 조각이 DB 에서 같은 차례를 내는지 확인한다. */
class NameOrderTest extends IntegrationTestBase {

  /** 주어진 이름들을 행으로 펼쳐 정렬해 받는다. */
  private List<String> sorted(List<String> names, boolean descending) {
    Table<?> t = DSL.unnest(names.toArray(String[]::new)).as("v", "name");
    Field<String> name = t.field("name", String.class);
    SortField<String> order = descending ? NameOrder.key(name).desc() : NameOrder.key(name).asc();
    return baseDsl.select(name).from(t).orderBy(order).fetch(name);
  }

  @Test
  void key_ordersSymbolsDigitsHangulThenLatin() {
    assertThat(sorted(INPUT, false)).isEqualTo(SORTED);
    assertThat(sorted(INPUT, true)).isEqualTo(SORTED.reversed());
  }

  @Test
  void collateSql_ordersSameAsKey() {
    List<String> rows =
        baseDsl
            .resultQuery(
                "SELECT v.name FROM unnest(?::text[]) AS v(name) ORDER BY v.name "
                    + NameOrder.COLLATE_SQL,
                (Object) INPUT.toArray(String[]::new))
            .fetch(0, String.class);
    assertThat(rows).isEqualTo(SORTED);
  }

  /** 숫자는 크기가 아니라 글자 차례다 — 「2팀」은 「10팀」 뒤. */
  @Test
  void key_doesNotOrderDigitsNumerically() {
    assertThat(sorted(List.of("2팀", "10팀"), false)).containsExactly("10팀", "2팀");
  }
}
