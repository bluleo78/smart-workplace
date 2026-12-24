package com.workplace.mail.outbound;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;

import java.net.http.HttpClient;
import java.net.http.HttpHeaders;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Flow;
import java.util.concurrent.TimeUnit;

/**
 * 정한 답만 돌려주는 HttpClient 스텁(WP-3441). 본문은 호출부가 넘긴 BodyHandler 에 실제로 흘려, 문자열로 받든 스트림으로 받든 같은 스텁을 쓴다.
 */
public final class StubHttp {

  private StubHttp() {}

  /** 상태와 본문만 있는 답. */
  public static HttpClient returning(int status, String body) throws Exception {
    return returning(status, body, Map.of());
  }

  /** 응답 머리글까지 정한 답. */
  public static HttpClient returning(int status, String body, Map<String, List<String>> headers)
      throws Exception {
    HttpHeaders responseHeaders = HttpHeaders.of(headers, (name, value) -> true);
    HttpClient http = mock(HttpClient.class);
    doAnswer(
            call -> {
              HttpResponse.BodyHandler<?> handler = call.getArgument(1);
              Object received = feed(handler, status, responseHeaders, body);
              HttpResponse<?> resp = mock(HttpResponse.class);
              doReturn(status).when(resp).statusCode();
              doReturn(responseHeaders).when(resp).headers();
              doReturn(received).when(resp).body();
              return resp;
            })
        .when(http)
        .send(any(), any());
    return http;
  }

  /** 본문을 한 번에 흘려보내고 처리기가 만든 값을 받는다. */
  private static Object feed(
      HttpResponse.BodyHandler<?> handler, int status, HttpHeaders headers, String body)
      throws Exception {
    HttpResponse.ResponseInfo info = mock(HttpResponse.ResponseInfo.class);
    doReturn(status).when(info).statusCode();
    doReturn(headers).when(info).headers();
    HttpResponse.BodySubscriber<?> subscriber = handler.apply(info);
    subscriber.onSubscribe(
        new Flow.Subscription() {
          @Override
          public void request(long n) {
            // 본문을 아래에서 한 번에 보내므로 요청량을 세지 않는다
          }

          @Override
          public void cancel() {
            // 보낼 것이 남지 않는다
          }
        });
    // JDK 처리기는 빈 버퍼를 받지 않는다
    if (!body.isEmpty()) {
      subscriber.onNext(List.of(ByteBuffer.wrap(body.getBytes(StandardCharsets.UTF_8))));
    }
    subscriber.onComplete();
    return subscriber.getBody().toCompletableFuture().get(5, TimeUnit.SECONDS);
  }
}
