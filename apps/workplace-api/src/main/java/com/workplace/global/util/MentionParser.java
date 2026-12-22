package com.workplace.global.util;

import com.workplace.global.dto.MentionResponse;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.function.LongFunction;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * 메시지 본문에서 {@code <@{userId}>} 멘션 토큰을 추출한다. 중복은 첫 등장 순서를 유지한 채 제거. 토큰 유효성(존재하는 user) 검증은 서비스
 * 단(UserMentionHydrator)에서 수행한다. chat·messaging 공용.
 */
public final class MentionParser {
  private MentionParser() {}

  // 자릿수 상한(18)으로 bigint 범위를 넘는 토큰 차단 — Long.parseLong overflow(500) 방지.
  private static final Pattern P = Pattern.compile("<@(\\d{1,18})>");

  // 선행 멘션 — 앞 매치 끝(\G)에서 구분자(공백류·쉼표)만 건너뛴 뒤 바로 토큰이 와야 한다. 토큰 모양은 P 를 그대로 쓴다(WP-1841).
  private static final Pattern LEADING = Pattern.compile("\\G[\\s,]*" + P.pattern());

  // 토큰과 그 앞뒤 구분자(공백류·쉼표) — 멘션을 지운 나머지 글을 볼 때 「@a, @b」의 쉼표가 글로 남지 않게 함께 지운다(WP-2093).
  private static final Pattern WITH_SEPARATORS =
      Pattern.compile("[\\s,]*" + P.pattern() + "[\\s,]*");

  /** 사용자 id 의 멘션 토큰({@code <@id>}) — 토큰 형식을 이 클래스 한 곳에 둔다(본문 검색 등 SQL 쪽도 이것으로 만든다, WP-719). */
  public static String token(long id) {
    return "<@" + id + ">";
  }

  /** 멘션 토큰의 정규식 원본 — SQL 정규식에 끼워 쓰는 쪽(게시판 본문 검색, WP-3158)도 같은 모양을 쓰게 한다. */
  public static String tokenRegex() {
    return P.pattern();
  }

  public static List<Long> parse(String body) {
    return distinctIds(P, body);
  }

  /**
   * 글 맨 앞의 멘션(선행 멘션)만 뽑는다 — 앞 공백을 건너뛴 뒤 {@code <@id>} 토큰과 그 사이 구분자(공백류·쉼표)만 이어지는 구간의 id. 토큰이 아닌 글자를
   * 만나면 멈춘다. 첫 등장 순서를 유지하고 중복은 제거한다. AI 대기 보고(WP-1841)에서 "글 맨 앞에 부른 사람 = 받는 사람" 으로 판정하기 위한 것이라, 본문
   * 중간·끝의 멘션은 포함하지 않는다. null/빈 본문은 빈 목록.
   */
  public static List<Long> parseLeading(String body) {
    // LEADING 은 \G 로 앞 매치 끝(처음엔 0)에 붙어야만 맞으므로, 토큰이 아닌 글자를 만나면 find 가 멈춘다.
    return distinctIds(LEADING, body);
  }

  /** 패턴이 맞은 토큰의 id(첫 그룹)를 첫 등장 순서로, 중복 없이 모은다 — parse·parseLeading 공용. null/빈 본문은 빈 목록. */
  private static List<Long> distinctIds(Pattern pattern, String body) {
    if (body == null || body.isEmpty()) return List.of();
    Matcher m = pattern.matcher(body);
    LinkedHashSet<Long> seen = new LinkedHashSet<>();
    while (m.find()) seen.add(Long.parseLong(m.group(1)));
    return new ArrayList<>(seen);
  }

  /**
   * 멘션 토큰을 그 앞뒤 구분자(공백류·쉼표)와 함께 지운 나머지 글. 「@a, @b」·「@a,@b」처럼 멘션만 쉼표로 이은 글은 빈 문자열이 된다 — 사람을 부르기만 한
   * 글인지(워크플로우 질문의 답이 아닌지, WP-2093) 판정용이라 표시에는 쓰지 않는다. 멘션과 떨어진 쉼표·글은 그대로 남는다. null/빈 본문은 빈 문자열.
   */
  public static String removeTokens(String body) {
    if (body == null || body.isEmpty()) return "";
    return WITH_SEPARATORS.matcher(body).replaceAll("");
  }

  /**
   * 본문의 멘션 토큰을 replacer 가 돌려준 문자열로 치환한다. 토큰 패턴을 한 곳({@link #P})에서만 관리하기 위해 파싱과 같은 정규식을 쓴다 — 푸시
   * 미리보기(@이름 표시) 등 표시용 변환 공용. null/빈 본문은 빈 문자열.
   */
  public static String replace(String body, LongFunction<String> replacer) {
    if (body == null || body.isEmpty()) return "";
    Matcher m = P.matcher(body);
    StringBuilder sb = new StringBuilder();
    while (m.find()) {
      m.appendReplacement(sb, Matcher.quoteReplacement(replacer.apply(Long.parseLong(m.group(1)))));
    }
    m.appendTail(sb);
    return sb.toString();
  }

  /**
   * 본문의 멘션 토큰을 {@code @이름} 으로 바꾼다 — 이름은 mentions 에서, 없으면(탈퇴 등) {@code @사용자}. 푸시
   * 미리보기(MessagePushPreview)와 AI 작업 note(WP-1009)처럼 글자 그대로 보이는 곳이 같은 표기를 쓴다.
   */
  public static String replaceWithNames(String body, Collection<MentionResponse> mentions) {
    Map<Long, String> names =
        mentions.stream()
            .collect(Collectors.toMap(MentionResponse::id, MentionResponse::name, (a, b) -> a));
    return replaceWithNames(body, names);
  }

  /**
   * {@link #replaceWithNames(String, Collection)} 의 이름 표 판 — id→이름 표로 {@code @이름}, 표에 없으면
   * {@code @사용자}. 멘션을 MentionResponse 가 아닌 모양으로 가진 호출자(이슈 챗 질문 선택지 추출 WP-1569 등)도 같은 표기를 쓰게 한다.
   */
  public static String replaceWithNames(String body, Map<Long, String> names) {
    return replace(body, id -> "@" + names.getOrDefault(id, "사용자"));
  }
}
