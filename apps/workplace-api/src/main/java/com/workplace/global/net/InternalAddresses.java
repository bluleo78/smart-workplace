package com.workplace.global.net;

import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.nio.ByteBuffer;
import java.util.Arrays;

/**
 * 내부 대역 판정. 쓰임이 둘이라 판정도 둘이다(WP-3492).
 *
 * <ul>
 *   <li>{@link #isUnsafeTarget} — 서버가 사용자가 적은 주소로 대신 접속하는 경로(SSRF: 웹 푸시·모델 서버·메일 서버·외부 문서)에서 막을 주소.
 *   <li>{@link #isInternal} — 내부 주소라서 믿거나 허용하는 경로(믿는 프록시·http 음성 엔진). IPv4 를 담은 IPv6 처럼 바깥에서도 쓸 수
 *       있는 주소는 새로 넣지 않는다 — 넣으면 바깥 주소를 믿게 된다(NAT64 는 예전부터 들어 있다).
 * </ul>
 */
public final class InternalAddresses {

  private InternalAddresses() {}

  /**
   * 루프백·사설·링크로컬(클라우드 메타데이터 169.254.x 포함)·미지정·멀티캐스트·CGNAT(100.64/10)·IPv6 ULA(fc00::/7)·NAT64
   * well-known prefix(64:ff9b::/96).
   */
  public static boolean isInternal(InetAddress a) {
    if (a.isLoopbackAddress()
        || a.isSiteLocalAddress()
        || a.isLinkLocalAddress()
        || a.isAnyLocalAddress()
        || a.isMulticastAddress()) return true;
    byte[] b = a.getAddress();
    if (a instanceof Inet4Address) {
      return (b[0] & 0xff) == 100 && (b[1] & 0xc0) == 64;
    }
    if (a instanceof Inet6Address) {
      if ((b[0] & 0xfe) == 0xfc) return true;
      // NAT64 well-known prefix — 뒤 32비트에 임의 IPv4(예: 루프백)를 실어 내부망을 우회할 수 있어 전체 /96 차단
      return b[0] == 0x00
          && b[1] == 0x64
          && b[2] == (byte) 0xff
          && b[3] == (byte) 0x9b
          && b[4] == 0
          && b[5] == 0
          && b[6] == 0
          && b[7] == 0
          && b[8] == 0
          && b[9] == 0
          && b[10] == 0
          && b[11] == 0;
    }
    return false;
  }

  /**
   * 서버가 대신 접속하면 안 되는 주소 — 내부 주소에 더해, 안에 IPv4 를 담거나 터널로 보내 내부망에 닿을 수 있는 IPv6. 막는 IPv6 대역은 ai-agent 의
   * ipv6.ts isBlockedV6 와 맞춘다.
   */
  public static boolean isUnsafeTarget(InetAddress a) {
    return isInternal(a) || (a instanceof Inet6Address v6 && carriesUnsafeIpv4(v6));
  }

  /**
   * IPv4 호환(::/96)·SIIT(::ffff:0:0/96)·Teredo(2001::/32)는 통째로, 6to4(2002::/16)는 안에 담긴 IPv4 로 판정한다.
   */
  private static boolean carriesUnsafeIpv4(Inet6Address a) {
    ByteBuffer b = ByteBuffer.wrap(a.getAddress());
    if (b.getShort(0) == 0x2002) {
      try {
        return isInternal(InetAddress.getByAddress(Arrays.copyOfRange(b.array(), 2, 6)));
      } catch (UnknownHostException e) {
        throw new IllegalStateException(e); // 길이가 4 라 일어나지 않는다
      }
    }
    boolean teredo = b.getInt(0) == 0x20010000;
    boolean compatibleOrSiit = b.getLong(0) == 0 && (b.getInt(8) == 0 || b.getInt(8) == 0xffff0000);
    return teredo || compatibleOrSiit;
  }
}
