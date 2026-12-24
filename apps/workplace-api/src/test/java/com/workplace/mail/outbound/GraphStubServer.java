package com.workplace.mail.outbound;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;

import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpServer;
import com.workplace.mail.config.M365GraphProperties;
import java.io.IOException;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import tools.jackson.databind.json.JsonMapper;

/**
 * Graph 를 흉내 내는 로컬 서버(WP-3441) — 다른 패키지의 테스트가 짧은 제한 시간의 실제 {@link GraphApiClient} 를 얻는 데 쓴다. 클라이언트가
 * {@code https://graph.microsoft.com} 으로 보내는 요청은 주소만 이 서버로 바뀌어 실제로 전송된다. 등록하지 않은 경로는 404 다.
 */
public final class GraphStubServer implements AutoCloseable {

  private static final String GRAPH_HOST = "graph.microsoft.com";

  /** 멈춘 처리기를 {@link #close()} 에서 풀어 준다. */
  private final CountDownLatch release = new CountDownLatch(1);

  private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();

  private final HttpClient real = HttpClient.newHttpClient();

  private final HttpServer server;

  private final GraphApiClient client;

  public GraphStubServer(Duration readTimeout) {
    try {
      server = HttpServer.create(new InetSocketAddress("localhost", 0), 0);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
    server.setExecutor(executor);
    server.start();
    client =
        new GraphApiClient(
            redirecting(),
            JsonMapper.builderWithJackson2Defaults().build(),
            mock(M365GraphProperties.class),
            readTimeout);
  }

  /** {@code path}(예: "/me/drive")에 JSON 본문으로 200 을 답한다. */
  public void json(String path, String body) {
    serveExactly(
        path,
        ex -> {
          byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
          ex.sendResponseHeaders(200, bytes.length);
          try (OutputStream out = ex.getResponseBody()) {
            out.write(bytes);
          }
        });
  }

  /** {@code path} 는 헤더도 보내지 않고 서버를 닫을 때까지 멈춘다. */
  public void stall(String path) {
    serveExactly(
        path,
        ex -> {
          try {
            release.await();
          } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
          }
          ex.close();
        });
  }

  /** 처리기를 붙인다 — createContext 는 접두사로 맞추므로, 경로가 정확히 같지 않으면 404 로 답한다. */
  private void serveExactly(String path, HttpHandler handler) {
    String full = "/v1.0" + path;
    server.createContext(
        full,
        ex -> {
          if (!full.equals(ex.getRequestURI().getPath())) {
            ex.sendResponseHeaders(404, -1);
            ex.close();
            return;
          }
          handler.handle(ex);
        });
  }

  /** 이 서버로 요청을 보내는 실제 클라이언트. */
  public GraphApiClient client() {
    return client;
  }

  @Override
  public void close() {
    release.countDown();
    server.stop(0);
    executor.shutdownNow();
    real.shutdownNow();
  }

  /** Graph 주소만 로컬 서버로 바꿔 실제로 보내는 HttpClient. 그 밖의 주소는 밖으로 나가지 않게 거부한다. */
  private HttpClient redirecting() {
    HttpClient http = mock(HttpClient.class);
    try {
      doAnswer(
              call -> {
                HttpRequest request = call.getArgument(0);
                HttpResponse.BodyHandler<?> handler = call.getArgument(1);
                HttpRequest local =
                    HttpRequest.newBuilder(request, (name, value) -> true)
                        .uri(toLocal(request.uri()))
                        .build();
                return real.send(local, handler);
              })
          .when(http)
          .send(any(), any());
    } catch (IOException | InterruptedException e) {
      // 스텁을 거는 호출은 실제로 보내지 않으므로 일어나지 않는다
      throw new IllegalStateException(e);
    }
    return http;
  }

  /** 경로와 쿼리는 그대로 두고 주소만 로컬 서버로 바꾼다. */
  private URI toLocal(URI graph) {
    if (!GRAPH_HOST.equals(graph.getHost())) {
      throw new IllegalStateException("Graph 주소가 아닌 요청: " + graph.getHost());
    }
    String query = graph.getRawQuery() == null ? "" : "?" + graph.getRawQuery();
    return URI.create(
        "http://localhost:" + server.getAddress().getPort() + graph.getRawPath() + query);
  }
}
