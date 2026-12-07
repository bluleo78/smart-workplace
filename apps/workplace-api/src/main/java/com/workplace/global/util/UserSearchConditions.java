package com.workplace.global.util;

import static com.workplace.jooq.Tables.USER;

import org.jooq.Condition;

/**
 * 사용자 검색어 조건 공용(WP-2493) — 이름·username·이메일 부분일치(대소문자 무시, LIKE 메타문자 이스케이프). 구성원 디렉터리와 이슈 보고자 후보가 같은
 * 검색 규칙을 쓰도록 한 곳에 둔다.
 */
public final class UserSearchConditions {

  private UserSearchConditions() {}

  /** 검색어가 이름·username·이메일 중 하나에 포함되는 조건. 호출부가 빈 검색어를 먼저 걸러야 한다. */
  public static Condition matches(String search) {
    // % · _ 를 이스케이프하지 않으면 검색어가 와일드카드로 동작한다.
    String pattern = LikePatternUtils.containsPattern(search);
    return USER.NAME
        .likeIgnoreCase(pattern, '\\')
        .or(USER.USERNAME.likeIgnoreCase(pattern, '\\'))
        .or(USER.EMAIL.likeIgnoreCase(pattern, '\\'));
  }
}
