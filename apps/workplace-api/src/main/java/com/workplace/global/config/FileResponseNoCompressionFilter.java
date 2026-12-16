package com.workplace.global.config;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Locale;
import java.util.Set;
import org.springframework.http.HttpHeaders;
import org.springframework.lang.NonNull;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * 저장 파일·바이트를 내려주는 경로의 응답에는 압축을 걸지 않는다(WP-2936 리뷰 후속).
 *
 * <p>{@code server.compression.mime-types} 를 {@code application/json} 으로 좁힌 뒤에도, 저장 MIME 이 {@code
 * application/json} 인 파일(.json 등)의 다운로드는 여전히 gzip 으로 바뀌어 Content-Length 가 빠지고, Resource 본문에 Range 로
 * 요청한 206 의 바이트 위치와 실제 본문이 어긋난다(이어받기 손상). 첨부·공유 링크·내보내기 같은 파일 응답은 원본 그대로가 안전하다.
 *
 * <p>Tomcat 은 압축 여부를 <b>요청</b>의 {@code Accept-Encoding}(coyote 원시 헤더)과 응답 Content-Type·길이로만 정하므로,
 * 서블릿 필터에서 요청 헤더를 고쳐도 압축을 막을 수 없다. 대신 응답에 {@code Content-Encoding: identity}("압축 없음" 이라는 뜻의 표준 코딩)를
 * 미리 답해 두면 {@code org.apache.coyote.CompressionConfig} 가 이미 코딩이 정해진 응답으로 보고 압축을 건너뛴다.
 *
 * <p>매칭은 경로 조각으로 한다 — 파일·바이트를 내주는 경로(content·download·view·preview·첨부·내보내기 등)만 골라 이슈 목록 같은 API JSON
 * 조회({@code /api/v1/me/issues} 등)는 그대로 압축한다. 넓게 걸려도 잃는 것은 그 경로의 압축뿐이라(본문은 그대로 읽힌다) 과잉 매칭은 안전하다. 다만
 * 공유는 조각으로 넣지 않는다 — 공유 링크의 파일 라우트는 저마다 content·download·preview 조각을 갖고, 남은 공유 메타·폴더 목록 응답은 바이트가 아니라
 * JSON 이라 압축하지 않으면 대역폭만 늘어난다.
 */
@Component
public class FileResponseNoCompressionFilter extends OncePerRequestFilter {

  /** 파일·바이트 응답을 내주는 경로 조각 — 요청 경로에 하나라도 있으면 압축하지 않는다. */
  private static final Set<String> NO_COMPRESSION_SEGMENTS =
      Set.of(
          "content",
          "download",
          "download-zip",
          "view",
          "preview",
          "thumbnail",
          "attachments",
          "export",
          "avatar",
          "avatars",
          "transfer",
          "playback");

  /** 압축을 막을 경로가 아니면 필터를 건너뛴다 — 나머지 응답은 손대지 않는다. */
  @Override
  protected boolean shouldNotFilter(@NonNull HttpServletRequest request) {
    return !servesStoredFile(request.getRequestURI());
  }

  @Override
  protected void doFilterInternal(
      @NonNull HttpServletRequest request,
      @NonNull HttpServletResponse response,
      @NonNull FilterChain chain)
      throws ServletException, IOException {
    // Tomcat 이 이 헤더를 보고 압축을 포기하게 한다 — 본문은 그대로(원본 바이트) 흘러간다.
    if (!response.containsHeader(HttpHeaders.CONTENT_ENCODING)) {
      response.setHeader(HttpHeaders.CONTENT_ENCODING, "identity");
    }
    chain.doFilter(request, response);
  }

  /** 경로 조각 중 파일 응답을 가리키는 것이 있는지 본다(대소문자 무시 — 경로는 소문자지만 안전하게). */
  private static boolean servesStoredFile(String requestUri) {
    for (String raw : requestUri.split("/")) {
      if (NO_COMPRESSION_SEGMENTS.contains(raw.toLowerCase(Locale.ROOT))) {
        return true;
      }
    }
    return false;
  }
}
