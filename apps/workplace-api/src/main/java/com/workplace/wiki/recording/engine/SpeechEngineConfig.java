package com.workplace.wiki.recording.engine;

import com.workplace.global.net.InternalAddresses;
import com.workplace.wiki.recording.engine.SpeechEngineException.Reason;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Arrays;
import java.util.Locale;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;

/**
 * 음성 변환 엔진 선택(WP-3231) — {@code workplace.wiki.recording.engine.type}: none(없음)·http·fake(개발·테스트).
 * 잘못된 설정은 회의 소리가 새거나 가짜 전문이 저장되기 전에 기동에서 막는다.
 */
@Configuration
public class SpeechEngineConfig {

  /** 엔진이 없음을 뜻하는 종류. */
  public static final String NONE = "none";

  /** 접수 전체 시간 제한 — 접수 선점(30분)보다 짧아야 한다. */
  private static final Duration SUBMIT_TIMEOUT = Duration.ofMinutes(20);

  /** 조회 전체 시간 제한 — 조회 선점(2분)보다 짧아야 한다. */
  private static final Duration POLL_TIMEOUT = Duration.ofSeconds(30);

  /** 설정값을 비교할 모양으로 — 배포가 빈 문자열을 넣어도 none 으로 본다. */
  public static String normalizeType(String type) {
    return type == null || type.isBlank() ? NONE : type.strip().toLowerCase(Locale.ROOT);
  }

  @Bean
  public SpeechEngine speechEngine(
      @Value("${workplace.wiki.recording.engine.type:none}") String type,
      @Value("${workplace.wiki.recording.engine.base-url:}") String baseUrl,
      @Value("${workplace.wiki.recording.engine.api-key:}") String apiKey,
      Environment environment) {
    return switch (normalizeType(type)) {
      case NONE -> new NoSpeechEngine();
      case "fake" -> {
        if (environment.acceptsProfiles(Profiles.of("prod"))) {
          throw new IllegalStateException("운영에서는 가짜 음성 변환 엔진(WIKI_STT_TYPE=fake)을 쓸 수 없습니다");
        }
        yield new FakeSpeechEngine();
      }
      case "http" -> {
        requireSafeUrl(baseUrl.strip());
        if (apiKey.isBlank()) {
          throw new IllegalStateException("음성 변환 엔진 키(WIKI_STT_API_KEY)가 필요합니다");
        }
        yield new HttpSpeechEngine(baseUrl.strip(), apiKey.strip(), SUBMIT_TIMEOUT, POLL_TIMEOUT);
      }
      default -> throw new IllegalStateException("알 수 없는 음성 변환 엔진 종류(WIKI_STT_TYPE)입니다: " + type);
    };
  }

  /** https 이거나, http 면 호스트가 모두 내부 주소로 풀려야 한다 — 회의 소리와 키를 공인망에 평문으로 보내지 않게. */
  private static void requireSafeUrl(String baseUrl) {
    URI uri;
    try {
      uri = URI.create(baseUrl);
    } catch (IllegalArgumentException e) {
      throw new IllegalStateException("음성 변환 엔진 주소(WIKI_STT_BASE_URL)가 올바르지 않습니다");
    }
    boolean safe =
        uri.getHost() != null
            && ("https".equalsIgnoreCase(uri.getScheme())
                || ("http".equalsIgnoreCase(uri.getScheme()) && isInternal(uri.getHost())));
    if (!safe) {
      throw new IllegalStateException(
          "음성 변환 엔진 주소(WIKI_STT_BASE_URL)는 https 이거나 내부망 http 주소여야 합니다");
    }
  }

  private static boolean isInternal(String host) {
    try {
      return Arrays.stream(InetAddress.getAllByName(host)).allMatch(InternalAddresses::isInternal);
    } catch (UnknownHostException e) {
      return false; // 풀리지 않는 이름은 내부 주소인지 알 수 없다.
    }
  }

  /** 엔진 없음 — 올리기는 {@code RecordingAccess} 가 막는다. 엔진을 끄기 전에 시작한 녹음은 연결 불가와 같이 기다리다(24시간) 실패로 끝난다. */
  private static final class NoSpeechEngine implements SpeechEngine {

    @Override
    public String name() {
      return NONE;
    }

    @Override
    public String submit(String idempotencyKey, Path audio, SpeechRequest req) {
      throw new SpeechEngineException(Reason.UNREACHABLE, "음성 변환 엔진이 없습니다");
    }

    @Override
    public SpeechResult poll(String jobId) {
      throw new SpeechEngineException(Reason.UNREACHABLE, "음성 변환 엔진이 없습니다");
    }

    @Override
    public void discard(String jobId) {
      // 지울 엔진이 없다.
    }
  }
}
