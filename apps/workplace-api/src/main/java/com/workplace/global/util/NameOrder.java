package com.workplace.global.util;

import org.jooq.Field;
import org.jooq.impl.DSL;

/**
 * 이름순 목록의 공용 정렬 규칙(WP-3449) — 「기호 → 숫자 → 한글 가나다 → 영문」. 목록마다 정렬식이 달라 차례가 엇갈리지 않도록, 이름으로 세우는 ORDER BY
 * 와 커서 비교는 모두 여기를 거친다. 규칙 본체는 마이그레이션이 만든 ICU collation 이다.
 */
public final class NameOrder {

  /** 생 SQL 의 정렬식 뒤에 붙이는 조각. */
  public static final String COLLATE_SQL = "COLLATE public.name_order";

  private NameOrder() {}

  /** 정렬 키 — 오름·내림차순, 행 비교(커서), {@code min()} 에 그대로 쓴다. 대소문자는 규칙이 다루므로 {@code lower()} 를 씌우지 않는다. */
  public static Field<String> key(Field<String> name) {
    return name.collate(DSL.collation(DSL.name("public", "name_order")));
  }
}
