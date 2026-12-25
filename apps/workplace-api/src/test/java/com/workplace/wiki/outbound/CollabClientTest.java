package com.workplace.wiki.outbound;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.jsonPath;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withException;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import com.workplace.wiki.exception.CollabBodyRejectedException;
import com.workplace.wiki.exception.CollabMergeFailedException;
import com.workplace.wiki.exception.CollabRequestRejectedException;
import com.workplace.wiki.exception.CollabUnavailableException;
import com.workplace.wiki.exception.WikiAccessChangingException;
import com.workplace.wiki.exception.WikiEditPermissionLostException;
import com.workplace.wiki.exception.WikiPageEditLockedException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.outbound.CollabClient.MergeBase;
import java.io.IOException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

/**
 * CollabClient 의 동기화 서버 응답 → API 예외 매핑. 페이지가 없어진 것(404·410)은 일시 장애(503)가 아니라 not-found(404) 여야 호출자가
 * 재시도하지 않고, 400(본문 거부 — 빈 본문·해석 불가)은 호출자 오류라 400, 그 밖의 4xx 는 서버 버그라 500, 병합 계산 실패(500)는 502, 503 은
 * 연결 실패·타임아웃·그 밖의 5xx 에만 남긴다(WP-289 Task 2 계약).
 */
class CollabClientTest {
  private static final String URL = "http://collab.test/internal/docs/7/apply-markdown";

  private MockRestServiceServer server;
  private CollabClient client;

  @BeforeEach
  void setUp() {
    RestClient.Builder builder = RestClient.builder().baseUrl("http://collab.test");
    // CollabClient 생성자가 build() 하므로 목 서버를 먼저 묶는다.
    server = MockRestServiceServer.bindTo(builder).build();
    client = new CollabClient(builder, "tok");
  }

  private void apply() {
    client.applyMarkdown(
        1L, 7L, new MergeBase("기준", null), "본문", 3L, "협업자", false, false, false, false, null);
  }

  @Test
  void 성공_응답을_파싱한다() {
    server
        .expect(requestTo(URL))
        .andExpect(method(HttpMethod.POST))
        .andRespond(withSuccess("{\"version\":4,\"body\":\"본문\"}", MediaType.APPLICATION_JSON));
    var res =
        client.applyMarkdown(
            1L, 7L, new MergeBase("기준", null), "본문", 3L, "협업자", false, false, false, false, null);
    assertThat(res.version()).isEqualTo(4);
    server.verify();
  }

  /** unchanged 키 — 저장 없이 답했을 때만 true, 키가 없으면(구버전 동기화 서버·저장한 답) false. */
  @Test
  void unchanged_키를_읽고_없으면_저장한_것으로_본다() {
    server
        .expect(requestTo(URL))
        .andRespond(
            withSuccess(
                "{\"version\":4,\"body\":\"본문\",\"unchanged\":true}", MediaType.APPLICATION_JSON));
    server
        .expect(requestTo(URL))
        .andRespond(withSuccess("{\"version\":4,\"body\":\"본문\"}", MediaType.APPLICATION_JSON));
    assertThat(client.replaceMarkdown(1L, 7L, "본문", 3L, "협업자", true, null).isUnchanged()).isTrue();
    assertThat(client.replaceMarkdown(1L, 7L, "본문", 3L, "협업자", true, null).isUnchanged()).isFalse();
  }

  /** persisted 키 — false 면 적용됐지만 저장 전, 키가 없으면(구버전 동기화 서버) 저장된 것으로 본다. */
  @Test
  void persisted_키를_읽고_없으면_저장된_것으로_본다() {
    server
        .expect(requestTo(URL))
        .andRespond(
            withSuccess(
                "{\"version\":4,\"body\":\"본문\",\"persisted\":false}", MediaType.APPLICATION_JSON));
    server
        .expect(requestTo(URL))
        .andRespond(withSuccess("{\"version\":4,\"body\":\"본문\"}", MediaType.APPLICATION_JSON));
    assertThat(
            client
                .applyMarkdown(
                    1L,
                    7L,
                    new MergeBase("기준", null),
                    "본문",
                    3L,
                    "협업자",
                    true,
                    true,
                    false,
                    false,
                    null)
                .isPersisted())
        .isFalse();
    assertThat(
            client
                .applyMarkdown(
                    1L,
                    7L,
                    new MergeBase("기준", null),
                    "본문",
                    3L,
                    "협업자",
                    true,
                    true,
                    false,
                    false,
                    null)
                .isPersisted())
        .isTrue();
  }

  @Test
  void 동기화_서버_404는_페이지_없음이다() {
    server.expect(requestTo(URL)).andRespond(withStatus(HttpStatus.NOT_FOUND));
    assertThatThrownBy(this::apply).isInstanceOf(WikiPageNotFoundException.class);
  }

  @Test
  void 동기화_서버_410도_페이지_없음이다() {
    server.expect(requestTo(URL)).andRespond(withStatus(HttpStatus.GONE));
    assertThatThrownBy(this::apply).isInstanceOf(WikiPageNotFoundException.class);
  }

  /** 400 + 본문 거부 코드(빈 AI 본문) → 400. 문구는 깔끔한 한국어 — 동기화 서버의 원시 JSON 을 공개 메시지에 싣지 않는다. */
  @Test
  void 본문_거부_코드의_400은_본문_거부_400이고_원시_JSON을_싣지_않는다() {
    server
        .expect(requestTo(URL))
        .andRespond(
            withStatus(HttpStatus.BAD_REQUEST)
                .contentType(MediaType.APPLICATION_JSON)
                .body("{\"error\":\"empty body: refusing\",\"code\":\"empty_body\"}"));
    assertThatThrownBy(this::apply)
        .isInstanceOf(CollabBodyRejectedException.class)
        .hasMessageContaining("빈 본문")
        .hasMessageNotContaining("{")
        .hasMessageNotContaining("refusing");
  }

  @Test
  void 해석_불가_코드의_400도_본문_거부_400이다() {
    server
        .expect(requestTo(URL))
        .andRespond(
            withStatus(HttpStatus.BAD_REQUEST)
                .contentType(MediaType.APPLICATION_JSON)
                .body("{\"error\":\"unparseable body: x\",\"code\":\"unparseable_body\"}"));
    assertThatThrownBy(this::apply)
        .isInstanceOf(CollabBodyRejectedException.class)
        .hasMessageNotContaining("{");
  }

  /** 우리 계약 위반(잘못된 tenantId·mode 등) 400 은 호출자 잘못이 아니다 — 서버 버그로 500. */
  @Test
  void 계약_위반_코드의_400은_요청_거부_500이다() {
    server
        .expect(requestTo(URL))
        .andRespond(
            withStatus(HttpStatus.BAD_REQUEST)
                .contentType(MediaType.APPLICATION_JSON)
                .body("{\"error\":\"invalid tenantId\",\"code\":\"invalid_request\"}"));
    assertThatThrownBy(this::apply)
        .isInstanceOf(CollabRequestRejectedException.class)
        .isNotInstanceOf(CollabBodyRejectedException.class);
  }

  /** 코드가 없거나 JSON 이 아닌 400 도 본문 거부로 보지 않는다(500). */
  @Test
  void 코드_없는_400은_요청_거부_500이다() {
    server.expect(requestTo(URL)).andRespond(withStatus(HttpStatus.BAD_REQUEST).body("not json"));
    assertThatThrownBy(this::apply).isInstanceOf(CollabRequestRejectedException.class);
  }

  @Test
  void 그_밖의_4xx는_일시_장애가_아니라_요청_거부다() {
    server.expect(requestTo(URL)).andRespond(withStatus(HttpStatus.UNAUTHORIZED));
    assertThatThrownBy(this::apply)
        .isInstanceOf(CollabRequestRejectedException.class)
        .isNotInstanceOf(CollabUnavailableException.class);
  }

  @Test
  void 동기화_서버_500은_병합_실패_502다() {
    server.expect(requestTo(URL)).andRespond(withStatus(HttpStatus.INTERNAL_SERVER_ERROR));
    assertThatThrownBy(this::apply)
        .isInstanceOf(CollabMergeFailedException.class)
        .isNotInstanceOf(CollabUnavailableException.class);
  }

  @Test
  void 기준본이_있으면_merge_로_보내고_제출본은_altBaseBody_로_싣는다() {
    server
        .expect(requestTo(URL))
        .andExpect(jsonPath("$.mode").value("merge"))
        .andExpect(jsonPath("$.baseBody").value("기준"))
        .andExpect(jsonPath("$.altBaseBody").value("제출본"))
        .andExpect(jsonPath("$.body").value("본문"))
        .andRespond(withSuccess("{\"version\":4,\"body\":\"본문\"}", MediaType.APPLICATION_JSON));
    client.applyMarkdown(
        1L, 7L, new MergeBase("기준", "제출본"), "본문", 3L, "협업자", true, true, false, false, null);
    server.verify();
  }

  @Test
  void 제출본이_없으면_altBaseBody_키를_생략한다() {
    server
        .expect(requestTo(URL))
        .andExpect(jsonPath("$.mode").value("merge"))
        .andExpect(jsonPath("$.altBaseBody").doesNotExist())
        .andRespond(withSuccess("{\"version\":4,\"body\":\"본문\"}", MediaType.APPLICATION_JSON));
    client.applyMarkdown(
        1L, 7L, new MergeBase("기준", null), "본문", 3L, "협업자", true, true, false, false, null);
    server.verify();
  }

  /** snapshot 은 ai 와 따로 싣는다 — 사람(구버전 웹)의 명시 스냅샷 요청도 동기화 서버 저장이 리비전을 남기게. */
  @Test
  void snapshot_플래그를_싣는다() {
    server
        .expect(requestTo(URL))
        .andExpect(jsonPath("$.ai").value(false))
        .andExpect(jsonPath("$.snapshot").value(true))
        .andRespond(withSuccess("{\"version\":4,\"body\":\"본문\"}", MediaType.APPLICATION_JSON));
    client.applyMarkdown(
        1L, 7L, new MergeBase("기준", null), "본문", 3L, "협업자", false, true, false, false, null);
    server.verify();
  }

  @Test
  void 서버_5xx는_일시_장애_503이다() {
    server.expect(requestTo(URL)).andRespond(withStatus(HttpStatus.SERVICE_UNAVAILABLE));
    assertThatThrownBy(this::apply).isInstanceOf(CollabUnavailableException.class);
  }

  @Test
  void 연결_실패는_일시_장애_503이다() {
    server.expect(requestTo(URL)).andRespond(withException(new IOException("connection refused")));
    assertThatThrownBy(this::apply).isInstanceOf(CollabUnavailableException.class);
  }

  /** 버전 복원(WP-297) — replace 모드, 사람(ai=false)·snapshot=true, 기준본 키 없이 보낸다. 오류 매핑은 merge 와 공유한다. */
  @Test
  void 복원은_replace_로_기준본_없이_snapshot_을_싣는다() {
    server
        .expect(requestTo(URL))
        .andExpect(method(HttpMethod.POST))
        .andExpect(jsonPath("$.tenantId").value(1))
        .andExpect(jsonPath("$.mode").value("replace"))
        .andExpect(jsonPath("$.body").value("복원 본문"))
        .andExpect(jsonPath("$.actor.userId").value(3))
        .andExpect(jsonPath("$.actor.name").value("협업자"))
        .andExpect(jsonPath("$.ai").value(false))
        .andExpect(jsonPath("$.snapshot").value(true))
        .andExpect(jsonPath("$.baseBody").doesNotExist())
        .andExpect(jsonPath("$.altBaseBody").doesNotExist())
        .andRespond(withSuccess("{\"version\":12,\"body\":\"복원 본문\"}", MediaType.APPLICATION_JSON));
    var res = client.replaceMarkdown(1L, 7L, "복원 본문", 3L, "협업자", false, null);
    assertThat(res.version()).isEqualTo(12);
    server.verify();
  }

  @Test
  void 복원도_같은_오류_매핑을_쓴다() {
    server.expect(requestTo(URL)).andRespond(withStatus(HttpStatus.NOT_FOUND));
    assertThatThrownBy(() -> client.replaceMarkdown(1L, 7L, "본문", 3L, "협업자", false, null))
        .isInstanceOf(WikiPageNotFoundException.class);
  }

  /** WP-3524 — 권한 확인이 필요한 적용은 requireEditor 와 공유 토큰을 싣는다(merge·replace 공통). */
  @Test
  void 권한_확인_요청은_requireEditor_와_shareToken_을_싣는다() {
    for (int i = 0; i < 2; i++) {
      server
          .expect(requestTo(URL))
          .andExpect(jsonPath("$.requireEditor").value(true))
          .andExpect(jsonPath("$.shareToken").value("공유토큰"))
          .andRespond(withSuccess("{\"version\":4,\"body\":\"본문\"}", MediaType.APPLICATION_JSON));
    }
    client.applyMarkdown(
        1L, 7L, new MergeBase("기준", null), "본문", 3L, "협업자", false, false, false, true, "공유토큰");
    client.replaceMarkdown(1L, 7L, "본문", 3L, "협업자", true, "공유토큰");
    server.verify();
  }

  /** 확인하지 않는 적용(서버 쓰기)은 두 키를 생략한다. */
  @Test
  void 확인하지_않는_요청은_두_키를_생략한다() {
    server
        .expect(requestTo(URL))
        .andExpect(jsonPath("$.requireEditor").doesNotExist())
        .andExpect(jsonPath("$.shareToken").doesNotExist())
        .andRespond(withSuccess("{\"version\":4,\"body\":\"본문\"}", MediaType.APPLICATION_JSON));
    apply();
    server.verify();
  }

  @Test
  void 편집_권한_상실_403은_권한_상실_예외다() {
    respondCode(HttpStatus.FORBIDDEN, "EDIT_PERMISSION_LOST");
    assertThatThrownBy(this::apply).isInstanceOf(WikiEditPermissionLostException.class);
  }

  @Test
  void 권한_변경_중_409는_권한_변경_중_예외다() {
    respondCode(HttpStatus.CONFLICT, "PAGE_ACCESS_CHANGING");
    assertThatThrownBy(this::apply).isInstanceOf(WikiAccessChangingException.class);
  }

  /** 노트가 잠겨 거절된 저장은 「권한 바뀌는 중」이 아니라 수정 잠금 예외다. */
  @Test
  void 수정_잠금_409는_수정_잠금_예외다() {
    respondCode(HttpStatus.CONFLICT, "PAGE_EDIT_LOCKED");
    assertThatThrownBy(this::apply).isInstanceOf(WikiPageEditLockedException.class);
  }

  /** 코드가 없거나 상태와 어긋난 403·409 는 우리 계약 위반 — 권한 오류로 둔갑시키지 않는다. */
  @Test
  void 코드가_없거나_어긋난_403_409는_서버_버그_500이다() {
    server.expect(requestTo(URL)).andRespond(withStatus(HttpStatus.FORBIDDEN));
    server.expect(requestTo(URL)).andRespond(withStatus(HttpStatus.CONFLICT));
    respondCode(HttpStatus.CONFLICT, "EDIT_PERMISSION_LOST");
    respondCode(HttpStatus.FORBIDDEN, "PAGE_EDIT_LOCKED");
    for (int i = 0; i < 4; i++) {
      assertThatThrownBy(this::apply).isInstanceOf(CollabRequestRejectedException.class);
    }
  }

  private void respondCode(HttpStatus status, String code) {
    server
        .expect(requestTo(URL))
        .andRespond(
            withStatus(status)
                .contentType(MediaType.APPLICATION_JSON)
                .body("{\"error\":\"rejected\",\"code\":\"" + code + "\"}"));
  }
}
