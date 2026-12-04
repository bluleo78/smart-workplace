package com.workplace.issue.repository;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_DEV_LINK;

import com.workplace.issue.dto.MrSummary;
import java.util.List;
import org.jooq.Condition;
import org.jooq.Select;
import org.jooq.impl.DSL;

/**
 * 이슈 개발 연결(MR) 조건 모음(WP-2342) — 「MR 대표 상태」 필터를 jOOQ {@link Condition} 으로 한곳에 둔다.
 *
 * <p>프로젝트 이슈 검색과 프로젝트 횡단(/me/issues) 검색이 이 함수를 함께 쓴다 — 두 경로가 같은 이슈 집합을 거르게 정의를 한 곳에 둔다(살펴볼 이슈 조건을
 * {@link IssueAttentionConditions} 에 둔 것과 같은 이유). 모든 조건은 바깥 쿼리의 {@code ISSUE}(별칭 없음) 행에
 * 상관(correlated)으로 걸린다.
 *
 * <p>대표 상태는 MR 이 여럿일 때 OPENED &gt; MERGED &gt; CLOSED 순으로 고른 한 개다. 그래서 MERGED 는 「MERGED 가 있고 OPENED
 * 가 없는」, CLOSED 는 「CLOSED 가 있고 OPENED·MERGED 가 없는」 이슈이고, NONE 은 대표 상태가 없는 이슈 — 알려진 상태({@link
 * MrSummary#PRIORITY})의 MR 이 하나도 없는 이슈다. 알 수 없는 상태의 MR 만 있는 이슈는 목록 열에서도 대표가 없어 「—」이므로 NONE 에 든다(열과
 * 필터의 판정을 맞춘다).
 */
public final class IssueDevLinkConditions {

  /** 개발 연결 종류 — MR. DB CHECK 와 같은 값. */
  static final String MR = "MR";

  /** 필터가 받는 값 — 서비스(parse)가 이 집합으로 검증한다. 오류 문구에 이 순서로 나열한다. */
  public static final List<String> MR_STATES = List.of("NONE", "OPENED", "MERGED", "CLOSED");

  private IssueDevLinkConditions() {}

  /**
   * MR 대표 상태 필터 — 지정한 값 중 하나라도 맞으면(OR) 통과. null·빈 목록이면 조건 미적용.
   *
   * @param states NONE|OPENED|MERGED|CLOSED(대문자, 검증은 호출부가 한다)
   */
  public static Condition mrStates(List<String> states) {
    if (states == null || states.isEmpty()) {
      return DSL.noCondition();
    }
    Condition any = DSL.falseCondition();
    for (String state : states) {
      any = any.or(representativeIs(state));
    }
    return any;
  }

  /** 대표 상태가 state 인 이슈 조건 하나. 알 수 없는 값은 아무 이슈도 맞지 않는다(검증은 호출부 몫). */
  private static Condition representativeIs(String state) {
    return switch (state) {
      case "NONE" -> DSL.notExists(knownMr());
      case "OPENED" -> DSL.exists(mrOf("OPENED"));
      case "MERGED" -> DSL.exists(mrOf("MERGED")).and(DSL.notExists(mrOf("OPENED")));
      case "CLOSED" ->
          DSL.exists(mrOf("CLOSED"))
              .and(DSL.notExists(mrOf("OPENED")))
              .and(DSL.notExists(mrOf("MERGED")));
      default -> DSL.falseCondition();
    };
  }

  /** 바깥 이슈에 걸린 특정 상태의 MR 행 서브쿼리. */
  private static Select<?> mrOf(String state) {
    return DSL.selectOne().from(ISSUE_DEV_LINK).where(mrRows().and(ISSUE_DEV_LINK.STATE.eq(state)));
  }

  /** 바깥 이슈에 걸린 「알려진 상태」의 MR 행 서브쿼리 — 대표 상태를 낼 수 있는 MR(MrSummary 가 세는 것과 같은 집합). */
  private static Select<?> knownMr() {
    return DSL.selectOne()
        .from(ISSUE_DEV_LINK)
        .where(mrRows().and(ISSUE_DEV_LINK.STATE.in(MrSummary.PRIORITY)));
  }

  /** 바깥 이슈의 MR 행(종류 MR) 조건 — 상태는 묻지 않는다. */
  private static Condition mrRows() {
    return ISSUE_DEV_LINK.ISSUE_ID.eq(ISSUE.ID).and(ISSUE_DEV_LINK.KIND.eq(MR));
  }
}
