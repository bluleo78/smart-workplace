package com.workplace.global.net;

import java.net.IDN;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.Arrays;
import java.util.Collection;
import java.util.Locale;
import java.util.Set;
import java.util.stream.Collectors;
import org.apache.hc.client5.http.DnsResolver;

/**
 * 검사형 이름 풀이 — 사용자가 준 주소로 서버가 접속할 때 Apache HttpClient5 의 커넥션 매니저에 끼워 쓴다. 호스트를 모든 IP 로 풀어 하나라도 {@link
 * InternalAddresses#isUnsafeTarget} 이면 거절한다(풀리지 않아도 거절 — fail-closed).
 *
 * <p>DNS 재바인딩 방지: 검사 시점과 연결 시점에 이름을 따로 풀면 그 사이 공격자 DNS 가 내부 IP 를 돌려줄 수 있다. JDK HttpClient 는 이름 해석을
 * 갈아끼울 수 없고 IP 로 직접 붙으면 TLS SNI·인증서 호스트 검증이 깨진다. 그래서 Apache HttpClient5 의 {@link DnsResolver} 를
 * 검사형으로 바꿔, 연결 계층이 쓰는 바로 그 해석 결과를 검사하고 통과한 주소로만 소켓을 연다(호스트 이름은 그대로라 TLS 는 정상 검증). 시스템 프록시 설정({@code
 * useSystemProperties})은 함께 쓰지 않는다 — 프록시가 끼면 이름 해석이 프록시로 넘어가 검사를 우회한다.
 */
public final class GuardedDnsResolver implements DnsResolver {

  /** 호스트 이름 → 주소 목록. 테스트가 실제 DNS 없이 결과를 정하도록 분리한다. */
  @FunctionalInterface
  public interface HostResolver {
    InetAddress[] resolve(String host) throws UnknownHostException;
  }

  /** 내부 주소를 만나면 던진다. HttpClient 가 연결 실패로 그대로 올려 보내도록 UnknownHostException 을 잇는다. */
  public static class BlockedAddressException extends UnknownHostException {
    BlockedAddressException(String host) {
      super("내부 주소로 풀리는 호스트라 접속하지 않습니다: " + host);
    }
  }

  private final HostResolver resolver;
  // 내부 주소 검사를 건너뛰는 호스트. 운영은 비어 있다 — 로컬 HTTP 서버를 쓰는 테스트 전용.
  private final Set<String> trustedHosts;

  /** 운영 기본 — 실제 DNS, 신뢰 호스트 없음. */
  public GuardedDnsResolver() {
    this(InetAddress::getAllByName, Set.of());
  }

  /**
   * 해석기·신뢰 호스트를 정해 만든다. 신뢰 호스트는 테스트에서 127.0.0.1 로컬 서버를 쓰기 위한 스위치다 — 운영 빈은 쓰지 않는다.
   *
   * @param trustedHosts 내부 주소 검사를 건너뛸 호스트(소문자 비교)
   */
  public GuardedDnsResolver(HostResolver resolver, Collection<String> trustedHosts) {
    this.resolver = resolver;
    this.trustedHosts =
        trustedHosts.stream()
            .map(h -> h.toLowerCase(Locale.ROOT))
            .collect(Collectors.toUnmodifiableSet());
  }

  /** 호스트를 모든 IP 로 풀고 하나라도 내부 대역이면 거절. 통과한 주소 배열을 그대로 연결에 쓴다. */
  @Override
  public InetAddress[] resolve(String rawHost) throws UnknownHostException {
    String host = normalizeHost(rawHost);
    if (host == null || host.isEmpty()) throw new UnknownHostException("빈 호스트");
    // localhost 이름도 루프백으로 풀려 아래 대역 검사에 걸린다.
    InetAddress[] addresses = resolver.resolve(host);
    if (addresses == null || addresses.length == 0) throw new UnknownHostException(host);
    if (Arrays.stream(addresses).anyMatch(InternalAddresses::isUnsafeTarget) && !isTrusted(host)) {
      throw new BlockedAddressException(host);
    }
    return addresses;
  }

  /** 정규 이름 조회는 쓰지 않는다 — 검사한 이름 그대로 돌려준다. */
  @Override
  public String resolveCanonicalHostname(String host) throws UnknownHostException {
    return host;
  }

  /** {@link #normalizeHost} 로 다듬은 호스트가 신뢰 호스트인지. */
  boolean isTrusted(String normalizedHost) {
    return trustedHosts.contains(normalizedHost);
  }

  /** 대괄호(IPv6)·끝 점 제거, 소문자, 국제화 도메인은 ASCII(punycode)로. */
  static String normalizeHost(String host) {
    if (host == null) return null;
    String h = host.replaceAll("^\\[|\\]$", "").toLowerCase(Locale.ROOT);
    while (h.endsWith(".")) h = h.substring(0, h.length() - 1);
    try {
      return h.contains(":") ? h : IDN.toASCII(h);
    } catch (IllegalArgumentException e) {
      return h;
    }
  }
}
