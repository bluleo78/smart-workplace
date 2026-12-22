package com.workplace.wiki.recording.minutes;

import com.workplace.airun.AiCall;
import com.workplace.airun.AiCallTimeouts;
import com.workplace.airun.outbound.AiAgentHttp;
import com.workplace.global.outbound.AiAgentProperties;
import java.time.Duration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 회의록 항목 뽑기 전용 RestClient 빈(WikiAiAgentSummaryConfig 미러). read timeout 은 WIKI_MINUTES 실행 상한 두 번 +
 * 여유 — ai-agent 가 JSON 이 아닌 답에 한 번 더 묻고(run-wiki-minutes.ts) 그 두 번째 호출에도 실행 상한이 따로 걸리므로, 느리지만 성공한
 * 요청을 api 가 먼저 끊지 않게 한다.
 */
@Configuration
public class MinutesAgentConfig {

  /** 클라이언트의 read 상한 — 실행 상한 두 번(첫 호출 + 한 번 더 묻기) + 여유. */
  static Duration readTimeout(AiCallTimeouts timeouts) {
    return timeouts.readTimeoutFor(AiCall.WIKI_MINUTES).plus(timeouts.timeout(AiCall.WIKI_MINUTES));
  }

  @Bean
  public MinutesAgentClient minutesAgentClient(
      AiAgentProperties props, AiAgentHttp aiAgentHttp, AiCallTimeouts timeouts) {
    var restClient =
        aiAgentHttp
            .restClient(props.baseUrl(), Duration.ofSeconds(5), readTimeout(timeouts))
            .build();
    return new MinutesAgentClient(restClient, props.internalToken(), timeouts);
  }
}
