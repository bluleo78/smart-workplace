package com.workplace.wiki.recording.minutes;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.jsonPath;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withServerError;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import com.workplace.airun.AiCallTimeouts;
import com.workplace.auth.service.AssistantSpec;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

/** MinutesAgentClient — /wiki/minutes 요청 모양·응답 해석·실패 전달, 그리고 읽기 상한(WP-3233). */
class MinutesAgentClientTest {

  private static final AssistantSpec SPEC =
      new AssistantSpec(7L, "claude-sonnet-4-6", "DEFAULT", 8, null);

  private MockRestServiceServer server;
  private MinutesAgentClient client;

  @BeforeEach
  void setUp() {
    RestClient.Builder builder = RestClient.builder().baseUrl("http://agent");
    server = MockRestServiceServer.bindTo(builder).build();
    client = new MinutesAgentClient(builder.build(), "tok", AiCallTimeouts.defaults());
  }

  @Test
  void extract_는_발화를_보내고_항목을_받는다() {
    server
        .expect(requestTo("http://agent/wiki/minutes"))
        .andExpect(method(HttpMethod.POST))
        .andExpect(header("Authorization", "Internal tok"))
        .andExpect(jsonPath("$.step").value("extract"))
        .andExpect(jsonPath("$.title").value("주간회의"))
        .andExpect(jsonPath("$.utterances[0].n").value(3))
        .andExpect(jsonPath("$.utterances[0].speaker").value("김"))
        // 쓰지 않는 쪽은 싣지 않는다 — null 이면 ai-agent 스키마가 400 으로 거절한다.
        .andExpect(jsonPath("$.items").doesNotHaveJsonPath())
        .andExpect(jsonPath("$.assistantAgentId").value(7))
        .andExpect(jsonPath("$.maxTurns").value(1))
        .andExpect(jsonPath("$.timeoutMs").value(180_000))
        .andRespond(
            withSuccess(
                "{\"items\":[{\"section\":\"decision\",\"text\":\"금요일 배포\",\"owner\":null,"
                    + "\"due\":null,\"refs\":[3]}]}",
                MediaType.APPLICATION_JSON));

    List<AgentItem> items =
        client.extract("주간회의", "본문", List.of(new NumberedUtterance(3, "김", "금요일 배포")), SPEC);

    assertThat(items).containsExactly(new AgentItem("decision", "금요일 배포", null, null, List.of(3)));
    server.verify();
  }

  @Test
  void merge_는_항목을_보낸다() {
    server
        .expect(requestTo("http://agent/wiki/minutes"))
        .andExpect(jsonPath("$.step").value("merge"))
        .andExpect(jsonPath("$.items[0].section").value("todo"))
        .andExpect(jsonPath("$.items[0].refs[0]").value(2))
        .andExpect(jsonPath("$.utterances").doesNotHaveJsonPath())
        .andRespond(withSuccess("{\"items\":[]}", MediaType.APPLICATION_JSON));

    List<AgentItem> items =
        client.merge("t", "n", List.of(new AgentItem("todo", "정리", "박", "금", List.of(2))), SPEC);

    assertThat(items).isEmpty();
  }

  @Test
  void 응답이_실패하면_예외를_그대로_올린다() {
    server.expect(requestTo("http://agent/wiki/minutes")).andRespond(withServerError());

    assertThatThrownBy(
            () -> client.extract("t", "n", List.of(new NumberedUtterance(1, null, "a")), SPEC))
        .isInstanceOf(RestClientException.class);
  }

  @Test
  void 읽기_상한은_한_번_더_묻는_것까지_실행_상한_두_번에_여유를_더한_값이다() {
    assertThat(MinutesAgentConfig.readTimeout(AiCallTimeouts.defaults()))
        .isEqualTo(Duration.ofSeconds(390));
  }
}
