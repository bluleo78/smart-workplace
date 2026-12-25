package com.workplace.mail.service;

import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;

/** 내부망 서버 역할의 루프백 서버 소켓(WP-3495 테스트용) — 여기에 연결이 오면 차단이 뚫린 것이다. */
class LoopbackServer implements AutoCloseable {

  private final ServerSocket server;

  /** 빈 포트에 루프백으로만 연다. */
  LoopbackServer() throws IOException {
    server = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
  }

  /** 테스트가 접속할 포트. */
  int port() {
    return server.getLocalPort();
  }

  /** 지금까지 온 연결 수 — 대기열에 쌓인 것을 다 꺼내 센다. */
  int acceptedConnections() throws IOException {
    server.setSoTimeout(300);
    int count = 0;
    while (true) {
      try (Socket ignored = server.accept()) {
        count++;
      } catch (SocketTimeoutException e) {
        return count;
      }
    }
  }

  /** 서버 소켓을 닫는다. */
  @Override
  public void close() throws IOException {
    server.close();
  }
}
