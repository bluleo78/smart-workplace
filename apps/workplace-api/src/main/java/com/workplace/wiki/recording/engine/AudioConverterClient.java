package com.workplace.wiki.recording.engine;

import com.workplace.file.storage.FileStore;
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

  /** 원본 파일 하나를 m4a 로 바꾼다. 예외를 던지지 않고 결과를 값으로 돌려준다. */
  public AudioOutcome convert(Path source) {
    Path target = null;
    boolean handedOver = false;
    try {
      target = Files.createTempFile("recording-", ".m4a");
      AudioOutcome outcome = send(source, target);
      handedOver = outcome instanceof AudioOutcome.Success;
      return outcome;
    } catch (IOException e) {
      // 임시 파일을 만들 수 없거나 원본을 읽을 수 없음. 메시지에는 경로가 섞이므로 종류만 남긴다.
      log.warn("소리 변환 준비 실패: {}", e.getClass().getSimpleName());
      return unavailable();
    } finally {
      if (!handedOver && target != null) {
        FileStore.deleteQuietly(target);
      }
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
    // 성공 본문만 파일로 받고, 오류 본문은 코드 판독용 바이트로 받는다.
    HttpResponse.BodyHandler<byte[]> handler =
        info ->
            info.statusCode() == 200
                ? HttpResponse.BodySubscribers.mapping(
                    HttpResponse.BodySubscribers.ofFile(target), path -> new byte[0])
                : HttpResponse.BodySubscribers.ofByteArray();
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
        // 연결조차 못 한 것은 따로 알린다 — 부른 쪽이 실패 횟수로 세지 않고 기다릴 수 있게.
        case UNREACHABLE, FAILED -> {
          log.warn("소리 변환 호출 실패: {}", e.getCause().getClass().getSimpleName());
          yield e.kind() == InternalHttp.FailureKind.UNREACHABLE
              ? new AudioOutcome.Failure("UNREACHABLE", true)
              : unavailable();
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
      return new AudioOutcome.Success(target, durationMs);
    }
    if (status == 429) {
      return new AudioOutcome.Failure("BUSY", true);
    }
    if (status == 504) {
      return new AudioOutcome.Failure("TIMEOUT", true);
    }
    String code = InternalResponses.errorCode(response.body());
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
