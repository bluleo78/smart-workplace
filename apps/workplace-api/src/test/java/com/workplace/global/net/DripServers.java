package com.workplace.global.net;

import java.io.IOException;
import java.io.OutputStream;
import java.net.BindException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Assumptions;

/** 조금씩 흘리는 서버 — 읽기마다의 제한 시간에는 걸리지 않아 전체 시간 상한만이 끊을 수 있는 상대를 흉내 낸다. */
public final class DripServers {

  /** 16KB 짜리 TLS 핸드셰이크 레코드의 헤더 — 뒤에 내용을 흘리면 클라이언트가 레코드가 다 올 때까지 읽기를 이어 간다. */
  public static final byte[] TLS_RECORD_HEAD = {0x16, 0x03, 0x03, 0x40, 0x00};

  private DripServers() {}

  /** 연결 하나를 받아 prefix 를 보낸 뒤 filler 를 200ms 마다 1바이트씩 흘리는 서버를 띄운다. 받은 연결 수를 accepted 에 센다. */
  public static void start(
      ServerSocket listener, byte[] prefix, int filler, AtomicInteger accepted) {
    Thread server =
        new Thread(
            () -> {
              try (Socket s = listener.accept()) {
                accepted.incrementAndGet();
                OutputStream out = s.getOutputStream();
                out.write(prefix);
                while (true) {
                  out.write(filler);
                  out.flush();
                  Thread.sleep(200);
                }
              } catch (IOException | InterruptedException e) {
                // 클라이언트가 끊거나 테스트가 서버 소켓을 닫았다 — 정상 종료.
              }
            });
    server.setDaemon(true);
    server.start();
  }

  /** 지정한 루프백 주소에서 듣는다. 그 주소가 없는 환경(macOS 는 127.0.0.1 만 있다)에서는 테스트를 건너뛴다. */
  public static ServerSocket listenOrSkip(String ip, int port) throws IOException {
    try {
      return new ServerSocket(port, 1, InetAddress.getByName(ip));
    } catch (BindException e) {
      return Assumptions.abort(ip + " 에 바인드할 수 없는 환경: " + e.getMessage());
    }
  }
}
