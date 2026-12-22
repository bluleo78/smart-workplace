package com.workplace.global.security.ratelimit;

import com.workplace.drive.service.DrivePlaybackService;
import com.workplace.global.dto.ErrorResponse;
import com.workplace.global.exception.InvalidParameterResponses;
import com.workplace.global.json.JsonMappers;
import com.workplace.global.util.CapabilityTokens;
import com.workplace.global.util.ClientIpExtractor;
import com.workplace.user.service.AvatarService;
import com.workplace.wiki.recording.service.RecordingPlaybackService;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.regex.Pattern;
import lombok.extern.slf4j.Slf4j;
import org.apache.tomcat.util.http.InvalidParameterException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.lang.NonNull;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * 인증 없는 공개 경로 중 비밀번호 해시(bcrypt)를 계산하는 요청을 IP 단위로 제한한다(WP-763).
 *
 * <p>계정별 잠금(5회·15분)은 아이디를 바꿔 가며 보내면 걸리지 않아, 요청마다 약 0.1초 CPU 를 쓰는 해시 계산을 대량 요청으로 소모시킬 수 있었다. 대상은
 * 로그인·가입·운영자 로그인({@link Policy#LOGIN})과 비밀번호를 실은 공유 링크 다운로드·비밀번호 확인({@link Policy#SHARE_PASSWORD}),
 * 공유 링크 미리보기 변환 시작({@link Policy#SHARE_PREVIEW}, WP-1227 — 익명이 변환 작업을 거듭 띄우지 못하게)이다. 인증 없이 요청마다
 * 디스크를 읽는 공개 아바타 이미지({@link Policy#AVATAR}, WP-1222)와 미디어 재생(드라이브·노트 녹음) 주소({@link
 * Policy#MEDIA_PLAYBACK}, WP-1532·WP-3232)도 넉넉한 한도로 함께 센다. 인증 없는 OAuth 동적 등록({@link
 * Policy#OAUTH_REGISTER})·토큰 엔드포인트({@link Policy#OAUTH_TOKEN}, WP-1685)도 각자 버킷으로 센다. 넘치면 429 +
 * Retry-After 와 한국어 안내를 돌려준다. CORS 필터 뒤에 두어 브라우저가 응답을 읽을 수 있게 한다.
 *
 * <p>클라이언트 IP: 감사 로그와 같은 {@link ClientIpExtractor} 판정을 쓴다(WP-1317) — 믿는 프록시에서 온 요청이면
 * X-Forwarded-For 를 오른쪽부터 걷어 믿는 프록시가 아닌 첫 주소. 예전에는 마지막 값을 써 web nginx 가 붙인 ingress 파드 주소 하나로 전 사용자가
 * 한 버킷을 썼다. 루프백으로 판정된 요청(로컬 도구·테스트)은 제한하지 않는다.
 */
@Slf4j
public class PublicRateLimitFilter extends OncePerRequestFilter {

  /** 넘쳤을 때의 안내 — 화면은 이 문구를 그대로 보인다. */
  static final String MESSAGE = "요청이 너무 많습니다. 잠시 후 다시 시도하세요.";

  private static final Pattern SHARE_DOWNLOAD =
      Pattern.compile("^/api/v1/public/drive/share/[^/]+(/files/\\d+)?/download$");

  /**
   * 공개 아바타 이미지(WP-1222) — {@code /api/v1/avatars/{userId}/{hash}/{size}} 와 그 아래 모든 주소(404 가 될 잘못된
   * 주소도 센다). 주소는 AvatarController 매핑·SecurityConfig 와 같은 상수에서 온다.
   */
  private static final String AVATAR_PREFIX = AvatarService.PUBLIC_PATH + "/";

  /** 공유 링크 비밀번호 확인(WP-1227) — 본문에 비밀번호를 싣는 경로라 늘 센다. */
  private static final Pattern SHARE_UNLOCK =
      Pattern.compile("^/api/v1/public/drive/share/[^/]+/unlock$");

  /**
   * 공유 링크 미리보기(WP-1227). 폴더 링크 하위 파일({@code /files/{id}/preview}, WP-1538)도 같은 정책으로 센다. start=true
   * 는 실패한 변환을 다시 선점해 변환 작업을 새로 띄울 수 있어(익명 경로) 센다. 폴링(start=false)은 세지 않는다.
   */
  private static final Pattern SHARE_PREVIEW =
      Pattern.compile("^/api/v1/public/drive/share/[^/]+(/files/\\d+)?/preview$");

  /** 제한 정책 — 키 접두와 한도를 고르는 데 쓴다. */
  enum Policy {
    LOGIN,
    SHARE_PASSWORD,
    AVATAR,
    /** 공개 공유 미리보기 변환 시작(WP-1227) — 비밀번호 버킷과 따로 센다(키 접두가 다름), 한도는 같은 값. */
    SHARE_PREVIEW,
    /**
     * 미디어 재생 주소 — 드라이브(WP-1532)와 노트 녹음(WP-3232). IP + 주소(토큰 해시)마다 센다. 탐색의 범위 요청은 넉넉히 받고 주소 하나로 두드리는
     * 요청만 막는다. 한도는 드라이브 재생 설정값을 함께 쓴다.
     */
    MEDIA_PLAYBACK,
    /** OAuth 동적 클라이언트 등록(WP-1685) — 인증 없이 행을 만드는 경로. */
    OAUTH_REGISTER,
    /** OAuth 토큰 엔드포인트(WP-1685) — code 교환·refresh 회전. */
    OAUTH_TOKEN
  }

  /**
   * OAuth 동적 클라이언트 등록 경로(WP-1685). 인증 없이 여는 OAuth 공개 경로 두 개를 이 필터 한 곳에 둔다 — 컨트롤러 매핑·SecurityConfig
   * permitAll·CORS·속도 제한이 모두 이 상수를 읽어 한쪽만 바뀌지 않게 한다.
   */
  public static final String OAUTH_REGISTER_PATH = "/api/v1/oauth/register";

  /** OAuth 토큰 엔드포인트 경로(WP-1685) — {@link #OAUTH_REGISTER_PATH} 와 같은 이유로 여기 둔다. */
  public static final String OAUTH_TOKEN_PATH = "/api/v1/oauth/token";

  /** 미디어 재생 공개 경로 접두(드라이브·노트 녹음) — 각 컨트롤러 매핑·SecurityConfig 와 같은 상수. */
  private static final List<String> MEDIA_PLAYBACK_PREFIXES =
      List.of(DrivePlaybackService.PUBLIC_PATH, RecordingPlaybackService.PUBLIC_PATH);

  private final TokenBucketLimiter limiter;
  private final RateLimitProperties properties;

  public PublicRateLimitFilter(TokenBucketLimiter limiter, RateLimitProperties properties) {
    this.limiter = limiter;
    this.properties = properties;
  }

  @Override
  protected void doFilterInternal(
      @NonNull HttpServletRequest request,
      @NonNull HttpServletResponse response,
      @NonNull FilterChain chain)
      throws ServletException, IOException {
    Policy policy;
    try {
      policy = properties.enabled() ? policyOf(request) : null;
    } catch (InvalidParameterException e) {
      // 쿼리 디코딩 실패는 Tomcat 이 첫 읽기에서 한 번만 던지고, 이후 getParameter 는 일부만 파싱된 값을 조용히 돌려준다(WP-1949).
      // 첫 읽기 주체인 여기서 삼키면 속도 제한을 건너뛰고 컨트롤러가 start=true 로 실행되므로 직접 거절한다.
      rejectInvalidParameter(request, response, e);
      return;
    }
    String ip = policy == null ? null : ClientIpExtractor.extract(request);
    if (policy == null || ip == null || isLoopback(ip)) {
      chain.doFilter(request, response);
      return;
    }
    int capacity =
        switch (policy) {
          case LOGIN -> properties.loginPerMinute();
          case SHARE_PASSWORD, SHARE_PREVIEW -> properties.sharePasswordPerMinute();
          case AVATAR -> properties.avatarPerMinute();
          case MEDIA_PLAYBACK -> properties.drivePlaybackPerMinute();
          case OAUTH_REGISTER -> properties.oauthRegisterPerMinute();
          case OAUTH_TOKEN -> properties.oauthTokenPerMinute();
        };
    long retryAfter = limiter.tryConsume(bucketKey(policy, ip, request), capacity);
    if (retryAfter == 0) {
      chain.doFilter(request, response);
      return;
    }
    log.warn("공개 경로 속도 제한 — policy={} ip={} uri={}", policy, ip, request.getRequestURI());
    reject(request, response, retryAfter);
  }

  /**
   * 제한 대상이면 정책, 아니면 null. 공유 다운로드는 비밀번호 헤더가 있을 때만(해시 계산이 있을 때만) 센다. 공유 비밀번호 확인(POST unlock,
   * WP-1227)은 늘 같은 비밀번호 버킷으로 센다. 공유 미리보기는 변환을 시작하는 start=true 만 별도 버킷으로 센다. 공유 정보·content·미리보기 폴링은
   * 세지 않는다. 아바타는 GET·HEAD 면 모두 센다(인증 없이 해시를 바꿔 가며 디스크를 두드리는 요청을 막으려는 것 — SecurityConfig 가 둘 다 열고,
   * HEAD 도 같은 핸들러로 파일을 찾는다).
   */
  static Policy policyOf(HttpServletRequest request) {
    String uri = request.getRequestURI();
    String method = request.getMethod();
    if ("POST".equals(method)
        && (uri.equals("/api/v1/auth/login")
            || uri.equals("/api/v1/auth/signup")
            || uri.equals("/api/platform/auth/login"))) {
      return Policy.LOGIN;
    }
    if ("GET".equals(method)
        && SHARE_DOWNLOAD.matcher(uri).matches()
        && (request.getHeader("X-Share-Password") != null
            || request.getHeader("X-Share-Password-Encoded") != null)) {
      return Policy.SHARE_PASSWORD;
    }
    if ("POST".equals(method) && SHARE_UNLOCK.matcher(uri).matches()) {
      return Policy.SHARE_PASSWORD;
    }
    if ("GET".equals(method)
        && SHARE_PREVIEW.matcher(uri).matches()
        && "true".equalsIgnoreCase(request.getParameter("start"))) {
      return Policy.SHARE_PREVIEW;
    }
    if (("GET".equals(method) || "HEAD".equals(method)) && uri.startsWith(AVATAR_PREFIX)) {
      return Policy.AVATAR;
    }
    if (("GET".equals(method) || "HEAD".equals(method)) && mediaPlaybackPrefix(uri) != null) {
      return Policy.MEDIA_PLAYBACK;
    }
    if ("POST".equals(method) && uri.equals(OAUTH_REGISTER_PATH)) {
      return Policy.OAUTH_REGISTER;
    }
    if ("POST".equals(method) && uri.equals(OAUTH_TOKEN_PATH)) {
      return Policy.OAUTH_TOKEN;
    }
    return null;
  }

  /**
   * 버킷 키 — 기본은 정책 + IP. 재생 주소는 주소(토큰)도 넣는다: 같은 사무실(NAT) 사람들이 각자 영상을 봐도 한도를 나눠 쓰지 않게. 토큰 원문은 키에 두지
   * 않고 해시 앞부분만 쓴다(메모리·로그에 자격이 남지 않게).
   */
  private static String bucketKey(Policy policy, String ip, HttpServletRequest request) {
    if (policy == Policy.MEDIA_PLAYBACK) {
      // 맞은 접두를 잘라 낸 토큰만 쓴다 — 드라이브·녹음 토큰이 같은 규칙으로 갈린다.
      String uri = request.getRequestURI();
      String token = uri.substring(mediaPlaybackPrefix(uri).length());
      return policy.name() + ":" + ip + ":" + CapabilityTokens.sha256Hex(token).substring(0, 16);
    }
    return policy.name() + ":" + ip;
  }

  /** 주소가 시작하는 미디어 재생 접두, 아니면 null. */
  private static String mediaPlaybackPrefix(String uri) {
    for (String prefix : MEDIA_PLAYBACK_PREFIXES) {
      if (uri.startsWith(prefix)) {
        return prefix;
      }
    }
    return null;
  }

  private static boolean isLoopback(String ip) {
    try {
      return isIpLiteral(ip) && InetAddress.getByName(ip).isLoopbackAddress();
    } catch (UnknownHostException e) {
      return false;
    }
  }

  /** 숫자·점(IPv4) 또는 콜론이 든(IPv6) 문자열만 IP 로 본다 — getByName 이 DNS 조회를 하지 않게. */
  private static boolean isIpLiteral(String s) {
    return s.contains(":") || s.matches("[0-9.]+");
  }

  private static void reject(
      HttpServletRequest request, HttpServletResponse response, long retryAfter)
      throws IOException {
    response.setHeader("Retry-After", Long.toString(retryAfter));
    writeError(request, response, HttpStatus.TOO_MANY_REQUESTS, MESSAGE);
  }

  /**
   * 깨진 쿼리(InvalidParameterException)를 전역 핸들러와 같은 상태·문구로 직접 거절한다(WP-1949). 속도 제한이 아니므로 Retry-After 는
   * 없고 chain 은 부르지 않는다.
   */
  private static void rejectInvalidParameter(
      HttpServletRequest request, HttpServletResponse response, InvalidParameterException ex)
      throws IOException {
    InvalidParameterResponses.Cause c =
        InvalidParameterResponses.reject(log, "공개 경로 필터", request, ex);
    writeError(request, response, c.status(), c.message());
  }

  /** 앱 공통 형식({@link ErrorResponse})의 한국어 JSON 오류 본문을 쓴다. */
  private static void writeError(
      HttpServletRequest request, HttpServletResponse response, HttpStatus status, String message)
      throws IOException {
    response.setStatus(status.value());
    response.setContentType(MediaType.APPLICATION_JSON_VALUE);
    response.setCharacterEncoding(StandardCharsets.UTF_8.name());
    JsonMappers.writeTo(
        response.getWriter(),
        new ErrorResponse(
            status.value(),
            status.getReasonPhrase(),
            message,
            null,
            Instant.now().toString(),
            request.getRequestURI()));
  }
}
