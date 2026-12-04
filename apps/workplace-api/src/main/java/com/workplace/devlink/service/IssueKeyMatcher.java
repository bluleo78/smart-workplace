package com.workplace.devlink.service;

import com.workplace.issue.domain.IssueKeys;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 텍스트(브랜치명·커밋 메시지·MR 제목 등)에서 이슈 키(예: {@code WP-123})를 찾아 이슈 번호를 뽑는 순수 함수(WP-2340).
 *
 * <p>키 앞뒤가 영숫자이면(예: {@code XWP-12}, {@code WP-123abc}) 다른 토큰의 일부로 보고 무시한다. 대소문자는 구분하지 않아 브랜치명
 * {@code feat/wp-12} 도 잡는다.
 */
public final class IssueKeyMatcher {

  private IssueKeyMatcher() {}

  /**
   * 텍스트들에 등장한 이슈 번호를 오름차순 집합으로 돌려준다.
   *
   * @param projectKey 프로젝트 키 — 정규식 특수문자가 있어도 리터럴로 취급한다
   * @param texts 검사할 텍스트들 — null 은 건너뛴다
   * @return 정렬된 이슈 번호 집합(없으면 빈 집합)
   */
  public static Set<Integer> numbersIn(String projectKey, String... texts) {
    Set<Integer> numbers = new TreeSet<>();
    if (projectKey == null || projectKey.isBlank() || texts == null) return numbers;
    // 프로젝트 키는 Pattern.quote 로 리터럴 처리해 정규식 주입을 막는다
    Pattern pattern =
        Pattern.compile(
            "(?<![A-Za-z0-9])" + Pattern.quote(projectKey) + "-(\\d+)(?![A-Za-z0-9])",
            Pattern.CASE_INSENSITIVE);
    for (String text : texts) {
      if (text == null) continue;
      Matcher m = pattern.matcher(text);
      while (m.find()) {
        // int 범위를 넘는 숫자는 이슈 번호가 될 수 없으므로(null) 건너뛴다
        Integer number = IssueKeys.parseNumber(m.group(1));
        if (number != null) numbers.add(number);
      }
    }
    return numbers;
  }
}
