package com.workplace.board;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.jooq.Tables.BOARD_POST;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.dto.IssueAgentKeyRequest;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.board.dto.PostRow;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** WP-3169 AI 키로 부르는 게시판 API — MCP 게시판 도구가 기대는 동작(목록·글 읽기, 필독 대상 아님, 사람이 확인할 초안 만들기)을 고정한다. */
@Transactional
class BoardAgentApiTest extends IntegrationTestBase {

  @Autowired private MockMvc mvc;
  @Autowired private ObjectMapper om;
  @Autowired private AgentApiKeyService agentKeys;
  @Autowired private JwtTokenProvider jwt;

  @Value("${workplace.public-base-url}")
  private String publicBaseUrl;

  private long person;
  private long boardId;
  private String aiKey;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    person = human(baseDsl);
    long agent = TestFixtures.createAgentNoToken(baseDsl);
    TestFixtures.activeMemberOfCurrentTenant(baseDsl, agent);
    TestFixtures.grantRole(baseDsl, agent, "AGENT");
    boardId = board(baseDsl, "공지 " + System.nanoTime(), "COMPANY", null);
    admin(baseDsl, boardId, person);
    aiKey =
        "Bearer "
            + agentKeys.issue(person, agent, new IssueAgentKeyRequest("board")).plaintextKey();
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void AI_키로_목록과_글을_읽고_목록_줄에도_글_주소가_실린다() throws Exception {
    long postId =
        json(
                asPerson(post("/api/v1/boards/" + boardId + "/posts"))
                    .content(write(Map.of("title", "점검 안내", "body", "본문"))),
                201)
            .get("id")
            .asLong();
    String url = publicBaseUrl.replaceAll("/+$", "") + "/board/posts/" + postId;

    assertThat(json(asAi(get("/api/v1/boards")), 200))
        .extracting(b -> b.get("id").asLong())
        .contains(boardId);
    for (String path :
        new String[] {
          "/api/v1/boards/" + boardId + "/posts", "/api/v1/board-posts/recent?size=50"
        }) {
      JsonNode rows = json(asAi(get(path)), 200).get("content");
      assertThat(rows)
          .filteredOn(r -> r.get("id").asLong() == postId)
          .singleElement()
          .satisfies(r -> assertThat(r.get("url").asString()).isEqualTo(url));
    }
    JsonNode detail = json(asAi(get("/api/v1/board-posts/" + postId)), 200);
    assertThat(detail.get("url").asString()).isEqualTo(url);
    // 읽기는 조회수를 올리지 않는다.
    assertThat(
            baseDsl
                .select(BOARD_POST.VIEW_COUNT)
                .from(BOARD_POST)
                .where(BOARD_POST.ID.eq(postId))
                .fetchSingle(BOARD_POST.VIEW_COUNT))
        .isZero();
    // AI 계정은 필독 대상이 아니다 — 서버는 빈 목록을 주고, 도구가 그 사정을 알린다.
    assertThat(json(asAi(get("/api/v1/board-posts/must-read")), 200).get("totalElements").asLong())
        .isZero();
  }

  @Test
  void AI_키의_초안은_확인할_사람이_있어야_하고_글은_생기지_않는다() throws Exception {
    MockHttpServletRequestBuilder noReviewer =
        asAi(post("/api/v1/boards/" + boardId + "/post-drafts"))
            .content(write(Map.of("title", "초안", "body", "@all 확인")));
    assertThat(json(noReviewer, 400).get("message").asString()).isEqualTo("확인할 사람을 지정해 주세요");

    String username =
        baseDsl
            .select(USER.USERNAME)
            .from(USER)
            .where(USER.ID.eq(person))
            .fetchSingle(USER.USERNAME);
    JsonNode draft =
        json(
            asAi(post("/api/v1/boards/" + boardId + "/post-drafts"))
                .content(write(Map.of("title", "초안", "body", "@all 확인", "reviewer", username))),
            201);
    assertThat(draft.get("reviewer").get("userId").asLong()).isEqualTo(person);
    assertThat(draft.get("body").asString()).isEqualTo("@all 확인");
    assertThat(draft.get("url").asString()).endsWith("/board/drafts/" + draft.get("id").asLong());
    assertThat(baseDsl.fetchCount(BOARD_POST, BOARD_POST.BOARD_ID.eq(boardId))).isZero();
  }

  /** 공개 웹 주소가 비면(url 이 null) 목록 줄에서 키를 뺀다 — AI 가 상대 주소를 받지 않는다. */
  @Test
  void 주소가_없으면_목록_줄에_url_키가_없다() {
    PostRow row =
        new PostRow(
            1L, 1L, "b", 1, "t", null, null, 0, 0, false, false, "", null, false, false, null, null,
            null, null);
    assertThat(om.valueToTree(row).has("url")).isFalse();
  }

  private MockHttpServletRequestBuilder asAi(MockHttpServletRequestBuilder request) {
    return request.header("Authorization", aiKey).contentType(MediaType.APPLICATION_JSON);
  }

  private MockHttpServletRequestBuilder asPerson(MockHttpServletRequestBuilder request) {
    return request
        .header("Authorization", "Bearer " + jwt.generateAccessToken(person, "u-" + person, 1L))
        .contentType(MediaType.APPLICATION_JSON);
  }

  private String write(Object body) {
    return om.writeValueAsString(body);
  }

  private JsonNode json(MockHttpServletRequestBuilder request, int expected) throws Exception {
    String body =
        mvc.perform(request)
            .andExpect(status().is(expected))
            .andReturn()
            .getResponse()
            .getContentAsString();
    // 요청 처리가 지우는 테넌트 문맥을 다시 심는다.
    TenantContext.set(1L);
    return om.readTree(body);
  }
}
