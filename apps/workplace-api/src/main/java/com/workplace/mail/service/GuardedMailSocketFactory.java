package com.workplace.mail.service;

import com.workplace.global.net.InternalAddresses;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketAddress;
import java.net.SocketException;
import javax.net.SocketFactory;

/**
 * 접속 순간의 실제 주소를 검사하는 메일 소켓 factory(WP-3495 — DNS 재바인딩). {@link MailHostGuard#check} 는 접속 전에 이름을 풀어
 * 보는 것이라, 그 뒤 메일 라이브러리가 다시 풀 때 내부 주소가 나오면 막지 못한다. 여기서 만드는 소켓은 {@code connect} 가 받은 주소 — 바로 접속할 그 주소
 * — 를 본다. TLS 는 메일 라이브러리가 이 소켓 위에 원래 호스트 이름으로 덧씌우므로 인증서 검증은 달라지지 않는다. 설정은 {@link
 * MailHostGuard#protect} 로만 한다.
 */
final class GuardedMailSocketFactory extends SocketFactory {

  /** 내부망이라 접속하지 않았다는 표시 — 호출부가 다른 접속 실패와 구분해 차단 문구를 보인다. */
  static class BlockedMailHostException extends SocketException {
    BlockedMailHostException() {
      super(MailHostGuard.INTERNAL_MESSAGE);
    }
  }

  /** 운영자가 허용한 호스트면 내부 주소여도 접속한다. */
  private final boolean internalAllowed;

  GuardedMailSocketFactory(boolean internalAllowed) {
    this.internalAllowed = internalAllowed;
  }

  /** 메일 라이브러리가 쓰는 경로 — 빈 소켓을 받아 직접 {@code connect} 한다. */
  @Override
  public Socket createSocket() {
    return new GuardedSocket(internalAllowed);
  }

  /** 만들면서 접속까지 하는 형태는 메일 라이브러리가 쓰지 않는다 — 검사를 건너뛸 길을 남기지 않게 모두 거절한다. */
  @Override
  public Socket createSocket(String host, int port) {
    throw new UnsupportedOperationException();
  }

  @Override
  public Socket createSocket(String host, int port, InetAddress localHost, int localPort) {
    throw new UnsupportedOperationException();
  }

  @Override
  public Socket createSocket(InetAddress host, int port) {
    throw new UnsupportedOperationException();
  }

  @Override
  public Socket createSocket(
      InetAddress address, int port, InetAddress localAddress, int localPort) {
    throw new UnsupportedOperationException();
  }

  /** 접속할 주소를 검사하는 소켓. {@code connect(endpoint)} 도 이 메서드를 거친다. */
  private static class GuardedSocket extends Socket {
    private final boolean internalAllowed;

    GuardedSocket(boolean internalAllowed) {
      this.internalAllowed = internalAllowed;
    }

    @Override
    public void connect(SocketAddress endpoint, int timeout) throws IOException {
      // 풀리지 않은 주소(getAddress() == null)는 그대로 넘겨 UnknownHostException 이 나게 한다.
      if (!internalAllowed
          && endpoint instanceof InetSocketAddress target
          && target.getAddress() != null
          && InternalAddresses.isUnsafeTarget(target.getAddress())) {
        close(); // 읽기 제한을 먼저 건 호출부는 이미 소켓을 열었고, 실패해도 닫지 않는다
        throw new BlockedMailHostException();
      }
      super.connect(endpoint, timeout);
    }
  }
}
