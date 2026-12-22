package com.workplace.wiki.recording.minutes;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.workplace.airun.AiCall;
import com.workplace.airun.AiCallTimeouts;
import com.workplace.auth.service.AssistantSpec;
import java.util.List;
import org.springframework.http.MediaType;
import org.springframework.web.client.RestClient;

/**
 * api → ai-agent 회의록 항목 뽑기·합치기 동기 호출(WP-3233, WikiAiAgentSummaryClient 미러).
 *
 * <p>무재시도 단발 호출이다. 실패는 {@link org.springframework.web.client.RestClientException} 을 그대로 올려, 호출부의 사용
 * 한도 대기 판정(AssistantLimitGuard)이 응답 본문을 볼 수 있게 한다. 회의 내용(발화·본문)은 로그에 남기지 않는다. DB 트랜잭션을 잡은 채 부르지
 * 않는다.
 */
public class MinutesAgentClient {

  /** 도구 없는 1턴 텍스트 실행이라 1턴이면 된다. */
  static final int MAX_TURNS = 1;

  private final RestClient restClient;
  private final String internalToken;
  private final AiCallTimeouts timeouts;

  public MinutesAgentClient(RestClient restClient, String internalToken, AiCallTimeouts timeouts) {
    this.restClient = restClient;
    this.internalToken = internalToken;
    this.timeouts = timeouts;
  }

  /**
   * 전문 한 구간에서 근거가 붙은 항목을 뽑는다.
   *
   * @param notes 지금 노트 본문 — 참고용(여기에만 있는 내용은 항목이 되지 않는다)
   * @param part 번호를 붙인 발화 구간
   */
  public List<AgentItem> extract(
      String title, String notes, List<NumberedUtterance> part, AssistantSpec spec) {
    return post(Req.of("extract", title, notes, part, null, spec, timeouts));
  }

  /** 구간별로 뽑은 항목의 중복을 합친다 — 새 내용은 만들지 않고 근거 번호를 모은다. */
  public List<AgentItem> merge(
      String title, String notes, List<AgentItem> items, AssistantSpec spec) {
    return post(Req.of("merge", title, notes, null, items, spec, timeouts));
  }

  private List<AgentItem> post(Req req) {
    Res res =
        restClient
            .post()
            .uri("/wiki/minutes")
            .header("Authorization", "Internal " + internalToken)
            .contentType(MediaType.APPLICATION_JSON)
            .body(req)
            .retrieve()
            .body(Res.class);
    return res == null || res.items() == null ? List.of() : res.items();
  }

  /**
   * 요청 페이로드 — ai-agent zod 스키마(wikiMinutesSchema)와 1:1. 쓰지 않는 쪽(utterances·items)은 싣지 않는다 — 스키마가
   * nullish 라 null 도 받지만, 빈 값임을 분명히 하고 페이로드를 줄이려고 뺀다. 단계에 쓰는 쪽(extract 의 utterances·merge 의 items)이
   * 비면 스키마가 400 (empty_input)으로 거절한다.
   */
  @JsonInclude(JsonInclude.Include.NON_NULL)
  record Req(
      String step,
      String title,
      String notes,
      List<NumberedUtterance> utterances,
      List<AgentItem> items,
      long assistantAgentId,
      String model,
      int maxTurns,
      long timeoutMs) {

    /** 비서 사양과 실행 상한으로 채운다. */
    static Req of(
        String step,
        String title,
        String notes,
        List<NumberedUtterance> utterances,
        List<AgentItem> items,
        AssistantSpec spec,
        AiCallTimeouts timeouts) {
      return new Req(
          step,
          title,
          notes,
          utterances,
          items,
          spec.agentUserId(),
          spec.model(),
          MAX_TURNS,
          timeouts.timeoutMs(AiCall.WIKI_MINUTES));
    }
  }

  /** 응답 페이로드. */
  record Res(List<AgentItem> items) {}
}
