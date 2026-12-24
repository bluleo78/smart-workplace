package com.workplace.global.net;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.InetAddress;
import java.net.UnknownHostException;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * 내부 대역 판정 두 가지 — 믿어도 되는 내부 주소(isInternal)와 접속을 막을 주소(isUnsafeTarget)를 가른다(WP-3492). IP 리터럴만 써 DNS
 * 가 없다.
 */
class InternalAddressesTest {

  @ParameterizedTest
  @ValueSource(
      strings = {
        "::7f00:1", // IPv4 호환
        "::8.8.8.8",
        "::ffff:0:a00:5", // SIIT
        "::ffff:0:8.8.8.8",
        "2001::1", // Teredo
        "2001:0:4136:e378::1",
        "2002:a00:5::1", // 6to4 — 안의 10.0.0.5
        "2002:6440:1::1", // 6to4 — 안의 100.64.0.1(CGNAT)
      })
  void IPv4_를_담은_IPv6_은_접속만_막고_내부_주소로_믿지는_않는다(String ip) throws UnknownHostException {
    InetAddress a = InetAddress.getByName(ip);
    assertThat(InternalAddresses.isUnsafeTarget(a)).isTrue();
    // 믿는 프록시 판정(ClientIpExtractor)·http 음성 엔진 허용이 쓰는 쪽 — 바깥에서 만들 수 있는 주소를 믿으면 안 된다.
    assertThat(InternalAddresses.isInternal(a)).isFalse();
  }

  @ParameterizedTest
  @ValueSource(
      strings = {"10.0.0.5", "127.0.0.1", "::1", "::", "fd00::1", "fec0::1", "64:ff9b::7f00:1"})
  void 내부_주소는_둘_다_참(String ip) throws UnknownHostException {
    InetAddress a = InetAddress.getByName(ip);
    assertThat(InternalAddresses.isInternal(a)).isTrue();
    assertThat(InternalAddresses.isUnsafeTarget(a)).isTrue();
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "8.8.8.8",
        "203.0.113.1", // 문서용 대역은 막지 않는다
        "2002:808:808::1", // 6to4 — 안이 공인
        "2001:4860:4860::8888", // Teredo 옆의 공인 대역
        "2001:1::1",
        "2606:4700::ffff:a00:5",
      })
  void 공인_주소는_둘_다_거짓(String ip) throws UnknownHostException {
    InetAddress a = InetAddress.getByName(ip);
    assertThat(InternalAddresses.isInternal(a)).isFalse();
    assertThat(InternalAddresses.isUnsafeTarget(a)).isFalse();
  }
}
