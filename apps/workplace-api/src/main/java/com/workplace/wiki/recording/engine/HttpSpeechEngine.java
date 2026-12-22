package com.workplace.wiki.recording.engine;

import com.workplace.global.json.JsonMappers;
import com.workplace.global.outbound.InternalHttp;
import com.workplace.wiki.recording.engine.SpeechEngineException.Reason;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import lombok.extern.slf4j.Slf4j;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;

/**
 * HTTP 음성 변환 엔진(WP-3231) — {@code POST /v1/jobs}(접수) · {@code GET /v1/jobs/{id}}(조회) · {@code
 * DELETE /v1/jobs/{id}}(삭제). 모두 {@code Authorization: Bearer}.
 *
 * <p>소리는 파일에서 바로 흘려보낸다. 응답 본문에는 회의 내용이 있으므로 로그·예외 메시지에 싣지 않는다.
 */
@Slf4j
public class HttpSpeechEngine implements SpeechEngine {

  /** 접수 번호 최대 길이 — wiki_recording.engine_job_id 열 길이. */
  private static final int MAX_JOB_ID = 200;

  private final String baseUrl;
  private final String apiKey;
  private final Duration submitTimeout;
  private final Duration pollTimeout;
  private final HttpClient http;

  /**
   * @param submitTimeout 접수 전체(소리 전송 + 응답) 시간 제한
   * @param pollTimeout 조회·삭제 전체 시간 제한
   */
  public HttpSpeechEngine(
      String baseUrl, String apiKey, Duration submitTimeout, Duration pollTimeout) {
    this.baseUrl = baseUrl.replaceAll("/+$", "");
    this.apiKey = apiKey;
    this.submitTimeout = submitTimeout;
    this.pollTimeout = pollTimeout;
    this.http = InternalHttp.httpClientBuilder().connectTimeout(Duration.ofSeconds(5)).build();
  }

  @Override
  public String name() {
    return "http";
  }

  @Override
  public String submit(String idempotencyKey, Path audio, SpeechRequest req) {
    String query = "?language=" + encode(req.language());
    if (req.speakerCount() != null) {
      query += "&speakers=" + req.speakerCount();
    }
    HttpRequest.BodyPublisher body;
    try {
      body = HttpRequest.BodyPublishers.ofFile(audio);
    } catch (IOException e) {
      // 메시지에 경로가 있으므로 종류만 알린다.
      throw new SpeechEngineException(Reason.ERROR, "소리 파일을 읽을 수 없습니다");
    }
    HttpResponse<byte[]> response =
        send(
            request("/v1/jobs" + query)
                .header("Idempotency-Key", idempotencyKey)
                .header("Content-Type", "audio/mp4")
                .POST(body)
                .build(),
            submitTimeout);
    requireSuccess(response, Reason.REJECTED, Reason.REJECTED);
    String id = parse(response).path("id").asString("");
    if (id.isBlank() || id.length() > MAX_JOB_ID) {
      throw new SpeechEngineException(Reason.ERROR, "접수 번호가 올바르지 않습니다");
    }
    return id;
  }

  @Override
  public SpeechResult poll(String jobId) {
    HttpResponse<byte[]> response = send(request(jobPath(jobId)).GET().build(), pollTimeout);
    // 키가 틀렸거나 바뀌는 중이다 — 접수한 작업은 멀쩡하니 거절로 끝내면 진행 중인 녹음을 모두 잃는다.
    requireSuccess(response, Reason.UNKNOWN_JOB, Reason.ERROR);
    JsonNode root = parse(response);
    return switch (root.path("status").asString("")) {
      case "queued", "running" -> new SpeechResult.Running();
      case "done" -> done(root);
      case "failed" -> {
        JsonNode error = root.path("error");
        JsonNode retryable = error.path("retryable");
        // 안 된다고 분명히 알린 때만 영구 실패다 — 빠졌거나 null 이면 정상 소리를 버리지 않게 다시 해 본다.
        boolean permanent = retryable.isBoolean() && !retryable.booleanValue();
        yield new SpeechResult.Failed(error.path("code").asString(""), !permanent);
      }
      default -> throw new SpeechEngineException(Reason.ERROR, "알 수 없는 작업 상태입니다");
    };
  }

  @Override
  public void discard(String jobId) {
    try {
      HttpResponse<byte[]> response = send(request(jobPath(jobId)).DELETE().build(), pollTimeout);
      requireSuccess(response, Reason.UNKNOWN_JOB, Reason.ERROR);
    } catch (SpeechEngineException e) {
      // 이미 없으면 지운 것과 같다. 그 밖의 실패도 전문에는 영향이 없다 — 기록만 남긴다.
      if (e.reason() != Reason.UNKNOWN_JOB) {
        log.warn("음성 변환 엔진의 소리·결과 삭제 실패: {}", e.getMessage());
      }
    }
  }

  /** 끝난 작업의 발화 — 목록이 없으면 말이 없는 것이 아니라 잘못된 응답이다(빈 전문으로 덮지 않게). */
  private static SpeechResult done(JsonNode root) {
    JsonNode list = root.path("utterances");
    if (!list.isArray()) {
      throw new SpeechEngineException(Reason.ERROR, "발화 목록이 없습니다");
    }
    List<Utterance> utterances = new ArrayList<>();
    for (JsonNode u : list) {
      JsonNode speaker = u.path("speaker");
      utterances.add(
          new Utterance(
              utterances.size() + 1,
              u.path("startMs").asLong(0),
              u.path("endMs").asLong(0),
              speaker.canConvertToInt() ? speaker.asInt() : null,
              u.path("text").asString("")));
    }
    return new SpeechResult.Done(root.path("diarized").asBoolean(false), utterances);
  }

  private HttpRequest.Builder request(String path) {
    return HttpRequest.newBuilder()
        .uri(URI.create(baseUrl + path))
        .header("Authorization", "Bearer " + apiKey);
  }

  /** 호출 전체 시간 제한을 걸어 보내고, 받지 못한 까닭을 엔진 오류로 바꾼다. */
  private HttpResponse<byte[]> send(HttpRequest request, Duration timeout) {
    try {
      return InternalHttp.send(http, request, HttpResponse.BodyHandlers.ofByteArray(), timeout);
    } catch (InternalHttp.CallFailedException e) {
      throw switch (e.kind()) {
        case TIMEOUT -> new SpeechEngineException(Reason.ERROR, "시간 초과");
        case INTERRUPTED -> new SpeechEngineException(Reason.ERROR, "호출이 중단됐습니다");
        case UNREACHABLE ->
            new SpeechEngineException(Reason.UNREACHABLE, e.getCause().getClass().getSimpleName());
        case FAILED ->
            new SpeechEngineException(Reason.ERROR, e.getCause().getClass().getSimpleName());
      };
    }
  }

  /**
   * 2xx 가 아니면 던진다. 408·429 는 4xx 지만 잠시 뒤 나아지므로 일시 오류로 본다.
   *
   * @param notFound 404 의 뜻 — 조회·삭제는 접수 번호 없음, 접수는 잘못된 주소(거절)
   * @param denied 401·403 의 뜻 — 조회·삭제는 일시 오류, 접수는 거절
   */
  private static void requireSuccess(HttpResponse<?> response, Reason notFound, Reason denied) {
    int status = response.statusCode();
    if (status / 100 == 2) {
      return;
    }
    Reason reason =
        switch (status) {
          case 404 -> notFound;
          case 401, 403 -> denied;
          case 408, 429 -> Reason.ERROR;
          default -> status / 100 == 4 ? Reason.REJECTED : Reason.ERROR;
        };
    throw new SpeechEngineException(reason, "HTTP " + status);
  }

  private static JsonNode parse(HttpResponse<byte[]> response) {
    try {
      return JsonMappers.JACKSON2.readTree(response.body());
    } catch (JacksonException e) {
      // 원인 예외의 메시지에 본문 조각이 섞일 수 있어 잇지 않는다.
      throw new SpeechEngineException(Reason.ERROR, "응답을 해석할 수 없습니다");
    }
  }

  private static String jobPath(String jobId) {
    return "/v1/jobs/" + encode(jobId);
  }

  private static String encode(String value) {
    return URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
  }
}
