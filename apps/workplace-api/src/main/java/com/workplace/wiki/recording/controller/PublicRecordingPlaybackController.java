package com.workplace.wiki.recording.controller;

import com.workplace.global.tenant.TenantContext;
import com.workplace.global.tenant.TenantStatusChecker;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.recording.service.RecordingPlaybackService;
import com.workplace.wiki.recording.service.RecordingPlaybackService.PlaybackFile;
import com.workplace.wiki.recording.service.RecordingPlaybackTokens;
import com.workplace.wiki.recording.service.RecordingPlaybackTokens.Claims;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import lombok.RequiredArgsConstructor;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RestController;

/**
 * 노트 녹음 재생 공개 경로(WP-3232, JWT 인증 없음) — 봉인 주소로 소리를 Range(206)로 내준다. 토큰이 곧 권한이다.
 *
 * <p>{@code <audio src>}·내려받기 링크는 헤더를 실을 수 없어 토큰을 경로에 둔다. 매 요청: 봉인(변조)·만료 확인 → 테넌트 활성 확인 →
 * TenantContext 를 토큰의 테넌트로 세우고 별도 트랜잭션에서 녹음·소리·권한 재확인({@link RecordingPlaybackService#open}) →
 * finally 에서 컨텍스트 정리. 실패는 모두 같은 404 다. 감사는 발급 때만 남기므로 여기서는 남기지 않는다.
 *
 * <p>범위 처리는 스프링에 맡긴다 — 상태 200 의 {@code ResponseEntity<Resource>} 이면 Range 요청에 206 과 Content-Range 를
 * 답한다. HEAD 는 같은 재확인 뒤 길이·범위 광고만 본문 없이 답한다(부수 효과 없음). 변환한 소리는 늘 m4a 라 형식은 {@code audio/mp4} 로 고정한다.
 */
@RestController
@RequiredArgsConstructor
public class PublicRecordingPlaybackController {

  /** 변환한 녹음 소리의 형식 — 파이프라인이 늘 m4a(AAC)로 저장한다. */
  private static final MediaType AUDIO_MP4 = MediaType.parseMediaType("audio/mp4");

  private final RecordingPlaybackTokens tokens;
  private final RecordingPlaybackService playback;
  private final TenantStatusChecker tenantStatusChecker;

  /**
   * 재생·내려받기 본문.
   *
   * <p>헤더: 내려받기 주소면 attachment, 아니면 inline(이름은 RFC 5987 {@code filename*=UTF-8''…} 로 실어 한글·따옴표가 깨지지
   * 않고 헤더 주입이 없다) + nosniff + {@code Content-Security-Policy: sandbox} + {@code Cache-Control:
   * private, no-store}(권한을 잃은 뒤 캐시에서 다시 들리지 않게). 드라이브 재생과 같은 헤더다.
   */
  @RequestMapping(
      path = RecordingPlaybackService.PUBLIC_PATH + "{token}",
      method = {RequestMethod.GET, RequestMethod.HEAD})
  public ResponseEntity<Resource> play(@PathVariable("token") String token, HttpMethod method) {
    Claims claims =
        tokens
            .verify(token)
            .filter(c -> tenantStatusChecker.isActive(c.tenantId()))
            .orElseThrow(() -> new WikiPageNotFoundException(0L));
    try {
      TenantContext.set(claims.tenantId());
      PlaybackFile file = playback.open(claims);
      ContentDisposition.Builder disposition =
          file.download() ? ContentDisposition.attachment() : ContentDisposition.inline();
      HttpHeaders headers = new HttpHeaders();
      headers.setContentType(AUDIO_MP4);
      headers.setContentDisposition(
          disposition.filename(file.fileName(), StandardCharsets.UTF_8).build());
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Content-Security-Policy", "sandbox");
      headers.setCacheControl(CacheControl.noStore().cachePrivate());
      if (HttpMethod.HEAD.equals(method)) {
        // HEAD 는 길이·범위 광고만 답하고 본문을 싣지 않는다 — 플레이어가 길이를 먼저 묻는 요청이라 파일을 읽지 않는다.
        headers.setContentLength(sizeOrNotFound(file));
        headers.set(HttpHeaders.ACCEPT_RANGES, "bytes");
        return ResponseEntity.ok().headers(headers).build();
      }
      // 본문은 반환 뒤 흘려보내지만 디스크 read 라 DB·테넌트 컨텍스트가 필요 없다.
      return ResponseEntity.ok().headers(headers).body(new FileSystemResource(file.path()));
    } finally {
      TenantContext.clear();
    }
  }

  /** 소리 파일 크기 — 그 사이 지워져 읽지 못하면 공개 경로라 500 대신 같은 404. */
  private static long sizeOrNotFound(PlaybackFile file) {
    try {
      return Files.size(file.path());
    } catch (IOException e) {
      throw new WikiPageNotFoundException(0L);
    }
  }
}
