package com.workplace.wiki.recording.engine;

import com.workplace.filepreview.outbound.ConverterProperties;
import com.workplace.global.outbound.InternalHttp;
import com.workplace.global.outbound.InternalResponses;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 문서 변환 서비스 {@code POST /convert/audio} 호출(WP-3231) — 녹음 원본을 m4a 로 바꿔 받는다.
 *
 * <p>주소·토큰은 {@code workplace.converter.*} 를 같이 쓰고, 시간 제한은 따로 둔다(문서 변환의 75초·100MB 는 쓰지 않는다). 요청·응답
 * 본문 모두 파일로 흘린다 — 1GB 원본을 힙에 올리지 않게.
 *
 * <p>호출은 트랜잭션 밖에서 해야 한다(최대 시간 제한 동안 DB 연결을 잡지 않게).
 */
@Component
public class AudioConverterClient {

  private static final Logger log = LoggerFactory.getLogger(AudioConverterClient.class);

  private final ConverterProperties converter;
  private final Duration timeout;
  private final HttpClient http;

  /**
   * @param timeout 호출 전체(원본 전송 + 변환 + 결과 수신) 시간 제한. 변환 서비스 상한(20분)보다 길어야 한다.
   */
  public AudioConverterClient(
      ConverterProperties converter,
      @Value("${workplace.wiki.recording.convert-timeout:22m}") Duration timeout) {
    this.converter = converter;
    this.timeout = timeout;
    this.http = InternalHttp.httpClientBuilder().connectTimeout(Duration.ofSeconds(2)).build();
  }

  /**
   * 원본 파일 하나를 m4a 로 바꿔 {@code target} 에 쓴다. 예외를 던지지 않고 결과를 값으로 돌려준다.
   *
   * @param target 결과를 받을 빈 파일 — 만들고 지우는 것은 부른 쪽 몫이다(실패하면 쓰다 만 내용이 남을 수 있다)
   */
  public AudioOutcome convert(Path source, Path target) {
    try {
      return send(source, target);
    } catch (IOException e) {
      // 원본이나 결과 파일을 읽을 수 없음. 메시지에는 경로가 섞이므로 종류만 남긴다.
      log.warn("소리 변환 파일 오류: {}", e.getClass().getSimpleName());
      return unavailable();
    }
  }

  private AudioOutcome send(Path source, Path target) throws IOException {
    HttpRequest request =
        HttpRequest.newBuilder()
            .uri(URI.create(converter.baseUrl() + "/convert/audio"))
            .header("Authorization", "Internal " + converter.internalToken())
            .header("Content-Type", "application/octet-stream")
            // 바쁘면(429) 본문을 보내기 전에 거절당하게 한다 — 1GB 를 헛되이 보내지 않는다.
            .expectContinue(true)
            .POST(HttpRequest.BodyPublishers.ofFile(source))
            .build();
    AtomicBoolean responded = new AtomicBoolean();
    // 성공 본문만 파일로 받고, 오류 본문은 코드 판독용 바이트로 받는다.
    HttpResponse.BodyHandler<byte[]> handler =
        info -> {
          responded.set(true);
          return info.statusCode() == 200
              ? HttpResponse.BodySubscribers.mapping(
                  HttpResponse.BodySubscribers.ofFile(target), path -> new byte[0])
              : HttpResponse.BodySubscribers.ofByteArray();
        };
    HttpResponse<byte[]> response;
    try {
      response = InternalHttp.send(http, request, handler, timeout);
    } catch (InternalHttp.CallFailedException e) {
      return switch (e.kind()) {
        case TIMEOUT -> {
          log.warn("소리 변환 시간 초과: timeout={}", timeout);
          yield new AudioOutcome.Failure("TIMEOUT", true);
        }
        case INTERRUPTED -> unavailable();
        // 연결조차 못 한 것과 변환 중에 끊긴 것(변환기 재시작)은 따로 알린다 — 부른 쪽이 실패 횟수로 세지 않고 기다릴 수 있게.
        case UNREACHABLE -> {
          log.warn("소리 변환 서비스에 연결할 수 없음");
          yield new AudioOutcome.Failure("UNREACHABLE", true);
        }
        case FAILED -> {
          log.warn("소리 변환 호출 실패: {}", e.getCause().getClass().getSimpleName());
          // 응답이 시작된 뒤의 실패는 변환이 끝났다는 뜻이고 결과를 쓰는 우리 쪽 디스크 문제일 수 있어 세는 실패로 둔다.
          yield responded.get() ? unavailable() : new AudioOutcome.Failure("OUTAGE", true);
        }
      };
    }
    return toOutcome(response, target);
  }

  /** 응답을 결과로 바꾼다. */
  private AudioOutcome toOutcome(HttpResponse<byte[]> response, Path target) throws IOException {
    int status = response.statusCode();
    if (status == 200) {
      long durationMs = durationMs(response);
      if (durationMs <= 0 || Files.size(target) == 0) {
        log.warn("소리 변환 응답이 올바르지 않음: durationMs={}", durationMs);
        return unavailable();
      }
      return new AudioOutcome.Success(durationMs);
    }
    if (status == 429) {
      return new AudioOutcome.Failure("BUSY", true);
    }
    if (status == 504) {
      return new AudioOutcome.Failure("TIMEOUT", true);
    }
    String code = InternalResponses.errorCode(response.body());
    // 변환기가 스스로 낸 503(UNAVAILABLE)은 ffmpeg 강제 종료·디스크 부족처럼 이 원본에서 되풀이될 수 있어 아래에서 세는 실패로 둔다.
    // 그 코드가 없는 503 은 변환기에 닿지 못한 것(중간 프록시)이다.
    if (status == 503 && !"UNAVAILABLE".equals(code)) {
      log.warn("소리 변환 서비스를 쓸 수 없음: status=503");
      return new AudioOutcome.Failure("OUTAGE", true);
    }
    // 계약상 입력 문제로 정해진 상태·코드 쌍만 영구 실패로 본다.
    boolean permanent =
        (status == 422 && ("NOT_AUDIO".equals(code) || "TOO_LONG".equals(code)))
            || (status == 413 && "TOO_LARGE".equals(code));
    if (permanent) {
      return new AudioOutcome.Failure(code, false);
    }
    log.warn("소리 변환 서비스 오류: status={} code={}", status, code);
    return unavailable();
  }

  /** X-Duration-Ms 헤더. 없거나 숫자가 아니면 -1. */
  private static long durationMs(HttpResponse<?> response) {
    try {
      return Long.parseLong(response.headers().firstValue("X-Duration-Ms").orElse("-1"));
    } catch (NumberFormatException e) {
      return -1;
    }
  }

  private static AudioOutcome unavailable() {
    return new AudioOutcome.Failure("UNAVAILABLE", true);
  }
}
