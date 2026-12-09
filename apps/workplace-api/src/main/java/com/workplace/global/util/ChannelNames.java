package com.workplace.global.util;

/**
 * 채널 이름 표시 규칙(WP-2581).
 *
 * <p>채널 만들기가 {@code #} 으로 시작하는 이름을 허용해, 무조건 {@code "#" + name} 을 붙이면 푸시 제목·파일 출처에 {@code ##이름} 으로
 * 보였다. 웹 {@code apps/workplace-web/src/lib/channelHashName.ts} 의 {@code channelHashName()} 과 같은 규칙을
 * 쓴다.
 */
public final class ChannelNames {

  private ChannelNames() {}

  /**
   * 채널 이름 앞에 표시용 {@code #} 을 한 번만 붙인다 — 이미 {@code #} 으로 시작하면 그대로, null 이면 빈 이름으로 본다.
   *
   * @param name 채널 이름
   * @return {@code #이름}
   */
  public static String hashName(String name) {
    String n = name == null ? "" : name;
    return n.startsWith("#") ? n : "#" + n;
  }
}
