package com.workplace.global.config;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.DRIVE_SPACE;
import static com.workplace.jooq.Tables.FILE;
import static com.workplace.jooq.Tables.FILE_EXTRACTION;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WORKER_JOB;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.DriveSpaceResponse;
import com.workplace.drive.service.DriveFileService;
import com.workplace.drive.service.DriveSpaceService;
import com.workplace.file.storage.FileStore;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.MeIssuesTestFixtures;
import com.workplace.issue.MeIssuesTestFixtures.ProjectRef;
import com.workplace.support.IntegrationTestBase;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.zip.GZIPInputStream;
import org.jooq.JSONB;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.mock.web.MockMultipartFile;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2936 — 서버 압축이 꺼져 86KB JSON 을 그대로 내려보냈던 결함을 고정.
 *
 * <p>브라우저가 {@code Accept-Encoding: gzip, br} 을 보내도 API JSON 응답에 {@code Content-Encoding} 이 붙지 않아 이슈
 * 목록 100건(86KB)을 그대로 내려받았다. 압축 밸브는 Tomcat 커넥터에서만 동작하므로 MockMvc 가 아니라 RANDOM_PORT 실제 HTTP 로 확인한다.
 *
 * <p>같은 테스트에서 <b>압축이 과하지 않은지</b>도 함께 본다 — 압축 범위는 {@code server.compression.mime-types} 로 API JSON
 * 에서 멈추고, 파일을 내려주는 경로는 {@link FileResponseNoCompressionFilter} 가 응답에 {@code Content-Encoding:
 * identity} 를 답해 압축에서 또 한 번 빠진다. 그래서 text/plain 뿐 아니라 저장 MIME 이 {@code application/json} 인
 * 파일(.json) 다운로드도 Content-Length 를 잃지 않고, SSE({@code text/event-stream})를 압축 목록에 넣으면 {@code
 * /api/v1/events} 의 flush 가 밀린다. {@code Accept-Encoding} 없는 구형 클라이언트는 gzip 바이트를 읽지 못해 깨진다. brotli 는
 * 서버 미지원이라 {@code gzip, br} 요청에도 gzip 으로 답해야 한다(브라우저 fallback).
 */
class ResponseCompressionIntegrationTest extends IntegrationTestBase {

  /** heartbeat(30s) 보다 충분히 짧은 상한 — 이 안에 헤더가 오면 SSE 연결이 실제로 열린 것이다. */
  private static final Duration FIRST_BYTE_TIMEOUT = Duration.ofSeconds(5);

  /** min-response-size 기본(2KB)을 넘기 위한 시드 이슈 수 — 작으면 압축이 아예 안 걸려 조용히 통과할 수 있다. */
  private static final int SEED_ISSUES = 12;

  /**
   * 모든 테스트가 함께 쓰는 HttpClient — 테스트마다 새로 만들고 닫지 않으면 커넥터가 남아 마지막 교환의 커넥션이 붙잡힌다(닫기는 {@link
   * #closeHttp()}).
   */
  private static final HttpClient HTTP = HttpClient.newHttpClient();

  @Autowired private JwtTokenProvider jwt;
  @Autowired private MeIssuesTestFixtures fx;
  @Autowired private ObjectMapper om;
  @Autowired private DriveSpaceService spaceService;
  @Autowired private DriveFileService fileService;
  @Autowired private SseRegistry sseRegistry;
  @Autowired private FileStore fileStore;
  @LocalServerPort private int port;

  private Long userId;
  private Long projectId;
  private Long spaceId;
  private Long textFileId;
  private Long jsonFileId;
  private String token;

  /**
   * 테스트 전체가 끝날 때(HTTP 클래스 단위) 공통 HttpClient 를 닫는다 — 시드·토큰 생성이 끝나는 시점이 아니라 클래스가 끝나는 시점에 닫으므로 남은 테스트도
   * 같은 클라이언트로 보낼 수 있다.
   */
  @AfterAll
  static void closeHttp() {
    HTTP.close();
  }

  /**
   * 브라우저처럼 로그인한 사용자(멤버십·USER 역할 포함), 그 담당 이슈 12건(2KB 를 넘는 JSON 본문), 그리고 압축 범위 밖으로 확인할 text/plain
   * 드라이브 파일을 만든다.
   *
   * <p>시드 중간에 실패해도 이미 만든 것은 지우도록 실패 자리에서 정리를 한 번 더 한다 — 컨테이너 DB 는 테스트 간 공유라 남기면 다른 테스트에 섞인다(정리 자체 는
   * {@link #cleanup()} 과 같다).
   */
  @BeforeEach
  void seed() throws Exception {
    // 드라이브 서비스는 워크스페이스(TenantContext)가 없으면 공간을 만들지 못한다 — 이 테스트는 커밋형이라
    // 트랜잭션 시작 시 기본 테스트가 심어 주는 값이 없다. 시드 동안에만 세우고 끝나면 비운다.
    TenantContext.set(defaultTenantId());
    try {
      userId = createAgentUserWithMembership("wp2936");
      token = jwt.generateAccessToken(userId, "u-" + userId, defaultTenantId());
      ProjectRef p = fx.project(userId, "WP-2936 압축 응답 검증");
      projectId = p.id();
      Instant updatedAt = Instant.now();
      for (int i = 1; i <= SEED_ISSUES; i++) {
        fx.issue(p, "gzip 압축 검증 이슈 #" + i, userId, userId, null, null, updatedAt);
      }
      // text/plain 다운로드 — 압축이 걸리기 충분히 큰 본문을 넣어 "압축되지 않았다" 가 의미를 갖게 한다.
      DriveSpaceResponse space =
          spaceService.createTeamSpace(
              userId, "WP-2936 압축_" + UUID.randomUUID().toString().substring(0, 8));
      spaceId = space.id();
      DriveFileResponse textFile =
          fileService.upload(
              userId,
              spaceId,
              null,
              new MockMultipartFile(
                  "file",
                  "압축검증.txt",
                  "text/plain",
                  plainTextBody().getBytes(StandardCharsets.UTF_8)));
      textFileId = textFile.id();
      // 저장 MIME 이 application/json 인 파일 — mime-types 를 API JSON 으로 좁힌 뒤에도 남아 압축될 유일한 파일 경로다(리뷰 후속
      // 1).
      DriveFileResponse jsonFile =
          fileService.upload(
              userId,
              spaceId,
              null,
              new MockMultipartFile(
                  "file",
                  "압축검증.json",
                  "application/json",
                  jsonBody().getBytes(StandardCharsets.UTF_8)));
      jsonFileId = jsonFile.id();
    } catch (Exception | Error e) {
      // 정리가 또 실패하면 그 예외가 원래 실패를 덮는다 — 원인을 남기고 정리 실패는 덧붙인다(리뷰 후속 5).
      try {
        cleanup();
      } catch (Exception | Error cleanupFailure) {
        e.addSuppressed(cleanupFailure);
      }
      throw e;
    } finally {
      TenantContext.clear();
    }
  }

  /** 시드 회수 — 컨테이너 DB 는 테스트 간 공유라 남기면 다른 테스트의 개수·조회에 섞인다(멤버십은 user 삭제 시 FK CASCADE). */
  @AfterEach
  void cleanup() {
    cleanupInTenant(
        defaultTenantId(),
        () -> {
          if (projectId != null) {
            baseDsl.deleteFrom(ISSUE).where(ISSUE.PROJECT_ID.eq(projectId)).execute();
            baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(projectId)).execute();
          }
          if (spaceId != null) {
            // 공간을 먼저 지우면 드라이브 파일이 CASCADE 로 따라 지워진다 — FILE(원본 바이너리 메타)은 여기서 남는다.
            baseDsl.deleteFrom(DRIVE_SPACE).where(DRIVE_SPACE.ID.eq(spaceId)).execute();
          }
          if (userId != null) {
            // 업로드가 남긴 것까지 지운다 — FILE 행만 지우면 저장소 바이트(디스크)와 추출·미리보기 잡(worker_job)이 남는다(리뷰 후속 3).
            List<Long> fileIds =
                baseDsl
                    .select(FILE.ID)
                    .from(FILE)
                    .where(FILE.UPLOADED_BY.eq(userId))
                    .fetch(FILE.ID);
            for (Long fileId : fileIds) {
              baseDsl
                  .deleteFrom(WORKER_JOB)
                  .where(WORKER_JOB.PARAMS.contains(JSONB.valueOf("{\"fileId\":" + fileId + "}")))
                  .execute();
            }
            if (!fileIds.isEmpty()) {
              baseDsl
                  .deleteFrom(FILE_EXTRACTION)
                  .where(FILE_EXTRACTION.FILE_ID.in(fileIds))
                  .execute();
            }
            // 원본과 파생(썸네일·보기 캐시)을 같이 지운다 — 파생은 DB 행이 없어 남으면 영구 고아가 된다(리뷰 후속 3).
            var fileRows =
                baseDsl
                    .select(FILE.STORAGE_PATH, FILE.THUMBNAIL_PATH)
                    .from(FILE)
                    .where(FILE.UPLOADED_BY.eq(userId))
                    .fetch();
            for (var fileRow : fileRows) {
              String storagePath = fileRow.get(FILE.STORAGE_PATH);
              if (storagePath != null) {
                fileStore.deleteWithDerived(storagePath, fileRow.get(FILE.THUMBNAIL_PATH));
              }
            }
            baseDsl.deleteFrom(FILE).where(FILE.UPLOADED_BY.eq(userId)).execute();
            baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.eq(userId)).execute();
            baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.eq(userId)).execute();
            baseDsl.deleteFrom(USER).where(USER.ID.eq(userId)).execute();
          }
        });
  }

  /**
   * 브라우저와 같은 {@code Accept-Encoding: gzip, br} 요청에는 {@code Content-Encoding: gzip} 본문이 돌아온다 —
   * brotli 는 서버 미지원이라 gzip 이 붙어야 한다(브라우저 fallback).
   */
  @Test
  void gzip_요청에는_Content_Encoding_gzip_이_온다() throws Exception {
    HttpResponse<byte[]> res = get("/api/v1/me/issues?size=100", "gzip, br");
    assertThat(res.statusCode()).isEqualTo(200);

    String contentEncoding = res.headers().firstValue("Content-Encoding").orElse("");
    // 압축 여부와 무관하게 원본 본문 길이를 확보한다 — 시드가 min-response-size(기본 2KB)보다 작으면 압축이 아예 걸리지
    // 않아 "압축됐다" 단언이 조용히 무너질 수 있으므로, 크기를 먼저 크게 확인하고 나서 압축을 단언한다.
    byte[] plain = "gzip".equals(contentEncoding) ? gunzip(res.body()) : res.body();
    assertThat(plain.length).as("비압축 본문이 min-response-size 기본 2KB 를 넘는다").isGreaterThan(2048);

    assertThat(contentEncoding).isEqualTo("gzip");
    assertThat(res.headers().firstValue("Content-Type").orElse("")).startsWith("application/json");
    // 압축은 원본보다 작아야 한다 — 그대로면 gzip 이 붙지 않고 바이트만 뒤집어진 것일 뿐이다.
    assertThat(res.body().length).as("gzip 본문이 원본보다 작다").isLessThan(plain.length);
    // 풀어 낸 본문이 그대로 읽히는 JSON 인지 — java.net.http.HttpClient 는 자동 디코딩을 하지 않아 직접 풀어야 한다
    // (ofString 을 쓰면 gzip 바이트가 깨져 읽힌다).
    JsonNode json = om.readTree(plain);
    assertThat(json.at("/items").size()).isEqualTo(SEED_ISSUES);
  }

  /** {@code Accept-Encoding} 없는 요청( curl 기본·구형 클라이언트)에는 압축하지 않는다 — gzip 바이트를 못 읽는 클라이언트가 깨지지 않게. */
  @Test
  void accept_encoding_없는_요청은_압축되지_않는다() throws Exception {
    HttpResponse<byte[]> res = get("/api/v1/me/issues?size=100", null);
    assertThat(res.statusCode()).isEqualTo(200);
    assertThat(res.headers().firstValue("Content-Encoding").orElse("")).isEmpty();
  }

  /**
   * text/plain 드라이브 파일 다운로드는 압축하지 않는다 — 압축 범위를 {@code server.compression.mime-types} 로 API JSON 에서
   * 멈추지 않고 Spring 기본 mime-types 전체에 두면, 저장 MIME 이 목록에 드는 파일(.txt 등)이 gzip·chunked 로 바뀌어
   * Content-Length 가 사라지고 Resource 본문의 Range 206 도 어긋난다(앞 반려 지적 1).
   */
  @Test
  void 텍스트_파일_다운로드는_압축되지_않는다() throws Exception {
    HttpResponse<byte[]> res = get("/api/v1/drive/files/" + textFileId + "/download", "gzip, br");
    assertThat(res.statusCode()).isEqualTo(200);
    assertThat(res.headers().firstValue("Content-Type").orElse("")).startsWith("text/plain");
    // 압축 여부를 먼저 본다 — 길이 단언이 먼저면 gzip 이 붙은 쪽이 "본문이 2KB" 로 먼저 실패해 실제 원인을 가린다.
    assertThat(res.headers().firstValue("Content-Encoding").orElse(""))
        .as("파일 다운로드는 압축되지 않는다 — identity 는 「압축 없음」 이라는 뜻")
        .isIn("", "identity");
    // 압축이 걸리기 충분히 큰 본문이다 — 여기서도 압축되지 않아야 mime-types 명시와 파일 경로 필터가 지킨 것이라 확신할 수 있다.
    assertThat(res.body().length)
        .as("text/plain 본문이 min-response-size 기본 2KB 를 넘는다")
        .isGreaterThan(2048);
    assertThat(res.headers().firstValue("Content-Length")).isPresent();
    // 원본 본문이 그대로 흘렀는지로 확정한다 — gzip 이 붙었다면 바이트가 뒤바뀌어 아래 비교가 깨진다.
    assertThat(new String(res.body(), StandardCharsets.UTF_8)).isEqualTo(plainTextBody());
  }

  /**
   * 저장 MIME 이 {@code application/json} 인 파일의 다운로드도 압축하지 않는다 — mime-types 를 API JSON 으로 좁힌 뒤에도 살아남는
   * 마지막 압축 대상이라(리뷰 후속 1·2), 파일 경로 필터가 Content-Length 와 Range 206 을 지키는지 여기서 고정한다.
   */
  @Test
  void json_파일_다운로드는_압축되지_않는다() throws Exception {
    HttpResponse<byte[]> res = get("/api/v1/drive/files/" + jsonFileId + "/download", "gzip, br");
    assertThat(res.statusCode()).isEqualTo(200);
    assertThat(res.headers().firstValue("Content-Type").orElse("")).startsWith("application/json");
    // 압축 여부를 먼저 본다 — 길이 단언이 먼저면 gzip 이 붙은 쪽이 "본문이 2KB" 로 먼저 실패해 실제 원인을 가린다.
    assertThat(res.headers().firstValue("Content-Encoding").orElse(""))
        .as("application/json 파일 다운로드도 압축되지 않는다")
        .isIn("", "identity");
    // 압축이 걸리기 충분히 큰 본문이다 — 작으면 압축이 아예 안 걸려 "안 압축됐다" 가 의미를 잃는다.
    assertThat(res.body().length).as("json 본문이 min-response-size 기본 2KB 를 넘는다").isGreaterThan(2048);
    // Content-Length 가 살아 있어야 다운로드 진행률·Range 이어받기가 그대로다.
    assertThat(res.headers().firstValue("Content-Length")).isPresent();
    // 원본 JSON 이 그대로 도착했는지 — 압축이 걸렸다면 gunzip 없이는 읽히지 않는다.
    JsonNode json = om.readTree(res.body());
    assertThat(json.at("/note").asText()).isEqualTo("WP-2936 압축 범위 검증");
    assertThat(json.at("/lines").size()).isEqualTo(60);
  }

  /**
   * SSE 는 압축 대상이 아니다 — {@code text/event-stream} 을 압축 목록에 넣으면 {@code /api/v1/events} 의 heartbeat
   * flush 가 밀려 첫 이벤트가 늦어진다. mime-types 를 명시한 뒤에도 목록에 없는지를 고정한다.
   */
  @Test
  void sse_응답은_압축되지_않는다() throws Exception {
    HttpRequest request =
        HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/v1/events"))
            .header("Authorization", "Bearer " + token)
            .header("Accept", "text/event-stream")
            .header("Accept-Encoding", "gzip")
            // request timeout 은 응답 헤더 수신까지 적용 — 헤더가 안 오면 SSE 연결이 열리지 않은 것이다.
            .timeout(FIRST_BYTE_TIMEOUT)
            .GET()
            .build();
    HttpResponse<InputStream> res = HTTP.send(request, HttpResponse.BodyHandlers.ofInputStream());
    try {
      assertThat(res.statusCode()).isEqualTo(200);
      assertThat(res.headers().firstValue("Content-Encoding").orElse(""))
          .as("text/event-stream 은 압축 목록에 없어야 한다")
          .isEmpty();
    } finally {
      // 본문(heartbeat 포함)은 끝나지 않으니 읽지 않고 닫아 교환을 취소한다 — 헤더만 보고 끊는다.
      res.body().close();
      // 클라이언트만 닫으면 서버 SseRegistry 에 지운 사용자의 emitter 가 남아 heartbeat 실패 때까지 살아 있으니 함께 지운다.
      sseRegistry.closeAll(userId);
    }
  }

  /** gzip 요청 헬퍼 — 토큰은 매 시드마다 새로 만든 Bearer. acceptEncoding 이 null 이면 헤더를 아예 보내지 않는다. */
  private HttpResponse<byte[]> get(String pathAndQuery, String acceptEncoding) throws Exception {
    HttpRequest.Builder b =
        HttpRequest.newBuilder(URI.create("http://localhost:" + port + pathAndQuery))
            .header("Authorization", "Bearer " + token)
            .GET();
    if (acceptEncoding != null) b.header("Accept-Encoding", acceptEncoding);
    return HTTP.send(b.build(), HttpResponse.BodyHandlers.ofByteArray());
  }

  /** text/plain 다운로드용 본문 — 한 줄이 아니라 여러 줄을 이어 2KB 를 넘긴다(압축이 걸릴 상한을 넘는지 함께 확인). */
  private static String plainTextBody() {
    StringBuilder sb = new StringBuilder("WP-2936 압축 범위 검증 본문\n");
    for (int i = 0; i < 200; i++) {
      sb.append("줄 ").append(i).append(" — text/plain 은 압축되지 않고 Content-Length 를 그대로 받아야 한다.\n");
    }
    return sb.toString();
  }

  /**
   * .json 파일 다운로드용 본문 — 저장 MIME 이 {@code application/json} 이라 mime-types 명시로도 남는 압축 대상이라, "압축되지
   * 않았다" 가 의미를 갖도록 min-response-size(2KB) 를 넘기는 줄을 넣는다.
   */
  private static String jsonBody() {
    StringBuilder sb = new StringBuilder("{\"note\":\"WP-2936 압축 범위 검증\",\"lines\":[");
    for (int i = 0; i < 60; i++) {
      if (i > 0) {
        sb.append(',');
      }
      sb.append("\"줄 ")
          .append(i)
          .append(" — application/json 파일도 압축되지 않고 Content-Length 를 그대로 받아야 한다.\"");
    }
    return sb.append("]}").toString();
  }

  /** 원시 바이트를 gzip 풀어 낸다 — HttpClient 는 자동 디코딩을 하지 않으므로 직접 푼다. */
  private static byte[] gunzip(byte[] compressed) throws Exception {
    try (var in = new GZIPInputStream(new ByteArrayInputStream(compressed))) {
      return in.readAllBytes();
    }
  }
}
