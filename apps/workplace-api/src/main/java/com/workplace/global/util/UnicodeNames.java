package com.workplace.global.util;

import java.text.Normalizer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 사용자 제공 이름(파일명·폴더명·검색어)의 유니코드 정규화 유틸.
 *
 * <p>macOS(HFS+/APFS)는 한글 파일명을 NFD(자모 분해형)로 전달하는 반면, 키보드 입력·웹·DB 텍스트·문서 본문은 NFC(정준 합성형)다. 정규화하지 않으면
 * {@code ILIKE} 바이트 비교에서 NFD 저장값과 NFC 검색어가 영구히 불일치한다(예: 맥에서 올린 "이력서.pdf" 가 검색되지 않음). 모든 쓰기·검색 경계에서
 * NFC 로 통일한다.
 */
public final class UnicodeNames {

  /**
   * 글 속의 주소 — 마크다운 링크·그림의 괄호 안({@code ](주소)}, {@code ](<주소>)})과 맨 주소(http(s)·www). 주소가 아닌 글자를 잘못
   * 남기면 그 글자가 검색되지 않으므로, 괄호 안은 바로 닫히거나 제목이 이어질 때만 주소로 보고 맨 주소는 짝이 안 맞는 괄호·대괄호에서 끊는다. 괄호 묶음 수에 상한을
   * 두어, 괄호만 길게 이은 글이 정규식 스택을 넘기지 않게 한다.
   */
  private static final Pattern URL_IN_TEXT =
      Pattern.compile(
          "(?<=\\]\\()[ \\t]*+(?:<[^<>\\n]*+>|(?:[^()\\s<>]++|\\([^()\\s<>]*+\\)){1,200}+)"
              + "(?=[ \\t]*+\\)|[ \\t]++[\"'(])"
              + "|(?i:https?://|www\\.)(?:[^()\\[\\]\\s<>]++|\\([^()\\[\\]\\s<>]*+\\)){1,200}+");

  private UnicodeNames() {}

  /** 입력을 NFC(정준 합성형)로 정규화. null 은 그대로 통과. */
  public static String toNfc(String s) {
    return s == null ? null : Normalizer.normalize(s, Normalizer.Form.NFC);
  }

  /**
   * 글(마크다운)을 NFC 로 맞추되 주소는 그대로 둔다(WP-3451) — 이름을 바이트로 견주는 서버의 주소는 자모 분해형을 합치면 다른 주소가 된다. 두 번 불러도
   * 결과가 같다. null 은 그대로 통과.
   */
  public static String toNfcOutsideUrls(String s) {
    if (s == null || Normalizer.isNormalized(s, Normalizer.Form.NFC)) {
      return s;
    }
    StringBuilder out = new StringBuilder(s.length());
    int from = 0;
    for (Matcher url = URL_IN_TEXT.matcher(s); url.find(); from = url.end()) {
      out.append(toNfc(s.substring(from, url.start()))).append(url.group());
    }
    return out.append(toNfc(s.substring(from))).toString();
  }

  /** 입력을 NFC 로 정규화하되, null·공백뿐이면 fallback 을 돌려준다 — 업로드 원본 파일명이 비어 올 때의 표시·저장 이름 통일용. */
  public static String toNfcOrDefault(String raw, String fallback) {
    return raw == null || raw.isBlank() ? fallback : toNfc(raw);
  }
}
