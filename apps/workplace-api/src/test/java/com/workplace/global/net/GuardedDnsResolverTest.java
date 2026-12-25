package com.workplace.global.net;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.global.net.GuardedDnsResolver.BlockedAddressException;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** WP-3502: 검사형 이름 풀이 — 연결 계층이 쓰는 해석 결과를 검사한다. 실제 DNS 에 묻지 않는다(가짜 해석기·IP 리터럴만). */
class GuardedDnsResolverTest {

  /** 어떤 이름이든 주어진 IP 들로 푸는 검사형 해석기(신뢰 호스트 없음). */
  private static GuardedDnsResolver resolvingTo(InetAddress... addresses) {
    return new GuardedDnsResolver(host -> addresses, Set.of());
  }

  /** IP 리터럴 → 주소. DNS 질의 없이 만들어진다. */
  private static InetAddress ip(String literal) throws UnknownHostException {
    return InetAddress.getByName(literal);
  }

  @Test
  void resolve_returnsVettedPublicAddresses() throws Exception {
    InetAddress[] addresses = {ip("203.0.113.10")};
    GuardedDnsResolver resolver = new GuardedDnsResolver(host -> addresses, Set.of());

    // 검사한 바로 그 배열을 연결에 넘긴다 — 다시 풀지 않는다.
    assertThat(resolver.resolve("push.test")).isSameAs(addresses);
  }

  @Test
  void resolve_blocksInternal() throws Exception {
    GuardedDnsResolver resolver = resolvingTo(ip("127.0.0.1"));

    assertThatThrownBy(() -> resolver.resolve("push.test"))
        .isInstanceOf(BlockedAddressException.class);
  }

  @Test
  void resolve_blocksMixedPublicAndInternal() throws Exception {
    GuardedDnsResolver resolver = resolvingTo(ip("203.0.113.10"), ip("10.0.0.1"));

    assertThatThrownBy(() -> resolver.resolve("push.test"))
        .isInstanceOf(BlockedAddressException.class);
  }

  @Test
  void resolve_unresolvedIsNotBlocked() {
    GuardedDnsResolver resolver =
        new GuardedDnsResolver(
            host -> {
              throw new UnknownHostException(host);
            },
            Set.of());

    // 풀지 못한 것은 차단이 아니다 — 호출자가 둘을 가려 처리한다.
    assertThatThrownBy(() -> resolver.resolve("push.test"))
        .isInstanceOf(UnknownHostException.class)
        .isNotInstanceOf(BlockedAddressException.class);
  }

  @Test
  void resolve_trustedHostAllowsInternal() throws Exception {
    GuardedDnsResolver resolver =
        new GuardedDnsResolver(InetAddress::getAllByName, Set.of("127.0.0.1"));

    assertThat(resolver.resolve("127.0.0.1")).containsExactly(ip("127.0.0.1"));
  }
}
