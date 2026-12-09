package com.workplace.global.util;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

/** ChannelNames(WP-2581) — 채널 이름 앞 # 을 한 번만 붙이는지. */
class ChannelNamesTest {

  @Test
  void hashName_addsHashOnce() {
    assertEquals("#일반", ChannelNames.hashName("일반"));
    assertEquals("#테스트해시", ChannelNames.hashName("#테스트해시"));
    assertEquals("##이중", ChannelNames.hashName("##이중"));
    assertEquals("#", ChannelNames.hashName(""));
    assertEquals("#", ChannelNames.hashName(null));
  }
}
