package com.workplace.global.net;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.concurrent.TimeUnit;
import org.apache.hc.client5.http.DnsResolver;

/**
 * 요청 전체 시간 상한이 깨지지 않게 하는 이름 풀이 — {@link GuardedDnsResolver} 로 검사한 뒤 접속에 쓸 주소를 고른다. Apache
 * HttpClient5 의 시간 제한은 읽기마다 새로 재므로 전체 상한은 부르는 쪽이 요청 취소 타이머로 지키는데, 취소는 한 번뿐이고 그때 소켓이 없으면 끊을 것이 없다. 그
 * 틈 둘을 여기서 막는다.
 *
 * <ul>
 *   <li>검사는 모든 주소에 하고 접속에는 첫 주소만 넘긴다 — 여럿 넘기면 HttpClient 가 차례로 접속하는데, 이미 쓴 취소는 다음 주소의 접속에 닿지 않는다.
 *   <li>이름 풀이가 마감을 넘기면 접속하지 않는다 — 취소는 소켓이 생기기 전에 이미 지나갔다. 차단 판정이 먼저라 늦게 풀린 내부 주소도 차단이다.
 * </ul>
 *
 * <p>마감 시각은 스레드에 둔다. classic 클라이언트는 {@code execute} 를 부른 스레드에서 접속하며 이름을 풀므로({@code
 * PoolingHttpClientConnectionManager.connect} → {@code
 * DefaultHttpClientConnectionOperator.connect}) {@link #begin} 을 부른 스레드에서 요청을 보내면 여기서 보인다. OS 의 이름
 * 풀이에 걸리는 시간 자체는 줄이지 못한다.
 */
public final class DeadlineDnsResolver implements DnsResolver {

  /**
   * 취소를 마감보다 이만큼 늦게 건다. 이름 풀이가 마감 직전에 끝나 접속을 시작하면, 소켓이 연결에 묶이기 전에 취소가 먼저 지나가 끊을 것이 없어질 수 있다 — 마감
   * 뒤에는 접속을 시작하지 않으므로, 늦춘 취소는 늘 묶인 소켓을 만난다.
   */
  private static final long CANCEL_GRACE_NANOS = TimeUnit.MILLISECONDS.toNanos(200);

  /** 이름 풀이가 마감을 넘겼다. DnsResolver 는 UnknownHostException 만 던질 수 있어 이를 잇는다. */
  public static final class ResolveTimeoutException extends UnknownHostException {
    ResolveTimeoutException() {
      super("이름 풀이가 시간 상한을 넘었습니다");
    }
  }

  private final GuardedDnsResolver resolver;
  // 지금 이 스레드가 보내는 요청의 마감 시각(System.nanoTime 기준).
  private final ThreadLocal<Long> deadline = new ThreadLocal<>();

  public DeadlineDnsResolver(GuardedDnsResolver resolver) {
    this.resolver = resolver;
  }

  /** 이 스레드의 요청에 전체 상한을 건다. 끝나면 반드시 {@link #end} 를 부른다. */
  public void begin(long totalNanos) {
    deadline.set(System.nanoTime() + totalNanos);
  }

  /** 이 스레드의 마감 시각을 지운다. */
  public void end() {
    deadline.remove();
  }

  /** 마감까지 남은 시간(ns) — 지났으면 0 이하. {@link #begin} 뒤에만 부른다. */
  public long remainingNanos() {
    return deadline.get() - System.nanoTime();
  }

  /** 요청 취소를 지금부터 얼마 뒤(ns)에 걸지. {@link #begin} 뒤에만 부른다. */
  public long cancelDelayNanos() {
    return remainingNanos() + CANCEL_GRACE_NANOS;
  }

  @Override
  public InetAddress[] resolve(String host) throws UnknownHostException {
    InetAddress first = resolver.resolve(host)[0];
    if (remainingNanos() <= 0) throw new ResolveTimeoutException();
    return new InetAddress[] {first};
  }

  @Override
  public String resolveCanonicalHostname(String host) throws UnknownHostException {
    return resolver.resolveCanonicalHostname(host);
  }
}
