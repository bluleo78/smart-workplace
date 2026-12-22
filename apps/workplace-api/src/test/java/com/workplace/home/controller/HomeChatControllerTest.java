package com.workplace.home.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.repository.AgentApiKeyRepository;
import com.workplace.auth.repository.UserApiTokenRepository;
import com.workplace.global.security.JwtProperties;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.home.dto.AiScreenContext;
import com.workplace.home.dto.HomeChatActiveResponse;
import com.workplace.home.dto.HomeChatRequest;
import com.workplace.home.dto.HomeChatStartedResponse;
import com.workplace.home.exception.HomeChatConcurrencyLimitException;
import com.workplace.home.exception.HomeChatSessionBusyException;
import com.workplace.home.service.HomeChatService;
import com.workplace.home.service.HomeQueryOrigin;
import com.workplace.permission.service.PermissionService;
import com.workplace.support.PermissionMocks;
import com.workplace.support.WebMvcSliceTestBase;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.repository.UserRepository;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

/**
 * HomeChatController @WebMvcTest(#593 편입) — POST 가 correlationId 를 즉시 반환하고, DELETE 가 서비스의
 * cancelChat 에 위임하는지 검증한다.
 */
@SuppressWarnings("null")
class HomeChatControllerTest extends WebMvcSliceTestBase {

  @Autowired MockMvc mockMvc;
  @Autowired ObjectMapper om;
  @Autowired HomeChatService chatService;
  @Autowired JwtTokenProvider jwt;
  @Autowired JwtProperties jwtProps;
  @Autowired PermissionService permissionService;

  /** WP-420: JWT tenant 경로가 기존 getUserPermissions 스텁을 따르게 한다(PermissionMocks 참고). */
  @BeforeEach
  void mirrorActiveMemberPermissions() {
    PermissionMocks.mirrorActiveMember(permissionService);
  }

  @Autowired MembershipRepository membershipRepository;

  @Autowired AgentApiKeyRepository agentApiKeyRepository;
  @Autowired UserApiTokenRepository userApiTokenRepository;
  @Autowired UserRepository userRepository;

  @BeforeEach
  void auth() {
    when(jwt.validateAccessToken("v")).thenReturn(true);
    when(jwt.getUserIdFromToken("v")).thenReturn(1L);
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("project:read"));
  }

  private static final UUID SID = UUID.fromString("00000000-0000-0000-0000-0000000000a1");

  @Test
  void chat_시작하면_correlationId_와_sessionId_를_즉시_반환() throws Exception {
    when(chatService.startChat(
            eq(1L),
            isNull(),
            eq("내 할 일"),
            isNull(),
            eq(List.of()),
            isNull(),
            isNull(),
            isNull(),
            any()))
        .thenReturn(new HomeChatStartedResponse("corr-1", SID));
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"query\":\"내 할 일\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.correlationId").value("corr-1"))
        .andExpect(jsonPath("$.sessionId").value(SID.toString()));
  }

  /** 요청 본문 queryOrigin 이 서비스에 넘어가는 출처 — SUGGESTION 은 그대로, 모르는 값·없음은 TYPED. */
  private HomeQueryOrigin originPassedFor(String bodyJson) throws Exception {
    when(chatService.startChat(
            eq(1L), any(), any(), any(), any(), any(), any(), any(), any(HomeQueryOrigin.class)))
        .thenReturn(new HomeChatStartedResponse("corr-1", SID));
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(bodyJson))
        .andExpect(status().isOk());
    ArgumentCaptor<HomeQueryOrigin> origin = ArgumentCaptor.forClass(HomeQueryOrigin.class);
    verify(chatService)
        .startChat(eq(1L), any(), any(), any(), any(), any(), any(), any(), origin.capture());
    return origin.getValue();
  }

  @Test
  void queryOrigin_SUGGESTION_은_서비스에_SUGGESTION_으로_넘어간다() throws Exception {
    assertThat(originPassedFor("{\"query\":\"q\",\"queryOrigin\":\"SUGGESTION\"}"))
        .isEqualTo(HomeQueryOrigin.SUGGESTION);
  }

  @Test
  void queryOrigin_모르는_값은_400_없이_TYPED() throws Exception {
    assertThat(originPassedFor("{\"query\":\"q\",\"queryOrigin\":\"FOO\"}"))
        .isEqualTo(HomeQueryOrigin.TYPED);
  }

  @Test
  void queryOrigin_없으면_TYPED() throws Exception {
    assertThat(originPassedFor("{\"query\":\"q\"}")).isEqualTo(HomeQueryOrigin.TYPED);
  }

  /** WP-190: 생성 중 목록 + 상한. */
  @Test
  void active_는_상한과_생성_중_목록을_돌려준다() throws Exception {
    when(chatService.active(1L))
        .thenReturn(
            new HomeChatActiveResponse(
                3,
                List.of(
                    new HomeChatActiveResponse.Item(
                        SID, "corr-1", Instant.parse("2026-10-05T00:00:00Z")))));
    mockMvc
        .perform(get("/api/v1/ai/chat/active").header("Authorization", "Bearer v"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.limit").value(3))
        .andExpect(jsonPath("$.items[0].sessionId").value(SID.toString()))
        .andExpect(jsonPath("$.items[0].correlationId").value("corr-1"));
  }

  @Test
  void 같은_대화가_생성_중이면_409_CHAT_SESSION_BUSY() throws Exception {
    when(chatService.startChat(eq(1L), any(), any(), any(), any(), any(), any(), any(), any()))
        .thenThrow(new HomeChatSessionBusyException());
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"query\":\"q\",\"sessionId\":\"" + SID + "\"}"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("CHAT_SESSION_BUSY"));
  }

  @Test
  void 동시_생성_상한이면_429_CHAT_CONCURRENCY_LIMIT() throws Exception {
    when(chatService.startChat(eq(1L), any(), any(), any(), any(), any(), any(), any(), any()))
        .thenThrow(new HomeChatConcurrencyLimitException(3));
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"query\":\"q\"}"))
        .andExpect(status().isTooManyRequests())
        .andExpect(jsonPath("$.errors.code").value("CHAT_CONCURRENCY_LIMIT"));
  }

  /** WP-54: 화면 컨텍스트가 역직렬화돼 서비스로 전달된다. */
  @Test
  void chat_화면_컨텍스트를_서비스로_전달한다() throws Exception {
    when(chatService.startChat(
            eq(1L),
            isNull(),
            eq("이거 요약"),
            any(),
            eq(List.of()),
            isNull(),
            isNull(),
            isNull(),
            any()))
        .thenReturn(new HomeChatStartedResponse("corr-2", SID));
    String body =
        """
        {"query":"이거 요약","screenContext":{"view":"이슈 상세",
          "focus":{"type":"이슈","label":"WP-12 버그","refs":{"issueKey":"WP-12"},
                   "facts":[{"label":"상태","value":"진행 중"}]},
          "scope":{"label":"프로젝트 WP","refs":{"projectKey":"WP"},"count":3,"hasMore":false}}}
        """;
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isOk());
    var captor = org.mockito.ArgumentCaptor.forClass(AiScreenContext.class);
    verify(chatService)
        .startChat(
            eq(1L),
            isNull(),
            eq("이거 요약"),
            captor.capture(),
            eq(List.of()),
            isNull(),
            isNull(),
            isNull(),
            any());
    assertThat(captor.getValue().focus().refs()).containsEntry("issueKey", "WP-12");
    assertThat(captor.getValue().scope().count()).isEqualTo(3);
  }

  /** WP-54: 상한 초과(label 201자)는 400. */
  @Test
  void chat_화면_컨텍스트_상한_초과는_400() throws Exception {
    String longLabel = "x".repeat(201);
    String body =
        "{\"query\":\"q\",\"screenContext\":{\"view\":\"v\",\"scope\":{\"label\":\""
            + longLabel
            + "\"}}}";
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isBadRequest());
  }

  /** WP-54: fact value · refs 값이 null 이면 400 — ai-agent zod(string 필수)로 넘어가 실패하지 않게 api 에서 거른다. */
  @Test
  void chat_화면_컨텍스트_null_값은_400() throws Exception {
    for (String ctx :
        new String[] {
          "{\"view\":\"v\",\"scope\":{\"label\":\"l\",\"facts\":[{\"label\":\"상태\",\"value\":null}]}}",
          "{\"view\":\"v\",\"focus\":{\"type\":\"t\",\"label\":\"l\",\"refs\":{\"issueKey\":null}}}"
        }) {
      mockMvc
          .perform(
              post("/api/v1/ai/chat")
                  .header("Authorization", "Bearer v")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content("{\"query\":\"q\",\"screenContext\":" + ctx + "}"))
          .andExpect(status().isBadRequest());
    }
  }

  /** WP-1511: help 를 전부 채운 요청을 받아 그대로 서비스에 넘긴다. */
  @Test
  void helpScreenContext_accepted() throws Exception {
    when(chatService.startChat(
            eq(1L),
            isNull(),
            eq("이거 어떻게 해"),
            any(),
            eq(List.of()),
            isNull(),
            isNull(),
            isNull(),
            any()))
        .thenReturn(new HomeChatStartedResponse("corr-h", SID));
    String body =
        """
        {"query":"이거 어떻게 해","screenContext":{"view":"메일함",
          "help":{"section":{"id":"mail.rules","path":["메일","규칙"],"body":"본문"},
                  "focus":{"name":"제목","secret":true},
                  "dialog":"규칙 추가","query":"규칙",
                  "dialogs":[{"id":"rule-new","label":"규칙 추가"}]}}}
        """;
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isOk());
    var captor = org.mockito.ArgumentCaptor.forClass(AiScreenContext.class);
    verify(chatService)
        .startChat(
            eq(1L),
            isNull(),
            eq("이거 어떻게 해"),
            captor.capture(),
            eq(List.of()),
            isNull(),
            isNull(),
            isNull(),
            any());
    assertThat(captor.getValue().help().section().id()).isEqualTo("mail.rules");
    assertThat(captor.getValue().help().dialogs()).hasSize(1);
  }

  /** WP-1511: help.section.body 2001자는 400. */
  @Test
  void helpBodyOver2000_rejected400() throws Exception {
    String ctx =
        "{\"view\":\"v\",\"help\":{\"section\":{\"id\":\"a\",\"path\":[],\"body\":\""
            + "x".repeat(2001)
            + "\"}}}";
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"query\":\"q\",\"screenContext\":" + ctx + "}"))
        .andExpect(status().isBadRequest());
  }

  /** WP-1511: help.section.path 누락은 400 — ai-agent zod 와 같이 필수다(비어 있는 배열은 허용). */
  @Test
  void helpSectionPathMissing_rejected400() throws Exception {
    String ctx = "{\"view\":\"v\",\"help\":{\"section\":{\"id\":\"a\",\"body\":\"b\"}}}";
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"query\":\"q\",\"screenContext\":" + ctx + "}"))
        .andExpect(status().isBadRequest());
  }

  /** WP-1511: help.dialogs 6개(상한 5)는 400. */
  @Test
  void helpDialogsOver5_rejected400() throws Exception {
    String one = "{\"id\":\"d\",\"label\":\"l\"}";
    String ctx =
        "{\"view\":\"v\",\"help\":{\"dialogs\":["
            + String.join(",", java.util.Collections.nCopies(6, one))
            + "]}}";
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"query\":\"q\",\"screenContext\":" + ctx + "}"))
        .andExpect(status().isBadRequest());
  }

  /** WP-54: refs 6개(상한 5) · view 누락은 400. */
  @Test
  void chat_화면_컨텍스트_refs_초과_view_누락은_400() throws Exception {
    String refs6 = "{\"a\":\"1\",\"b\":\"1\",\"c\":\"1\",\"d\":\"1\",\"e\":\"1\",\"f\":\"1\"}";
    for (String ctx :
        new String[] {
          "{\"view\":\"v\",\"focus\":{\"type\":\"t\",\"label\":\"l\",\"refs\":" + refs6 + "}}",
          "{\"scope\":{\"label\":\"l\"}}"
        }) {
      mockMvc
          .perform(
              post("/api/v1/ai/chat")
                  .header("Authorization", "Bearer v")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content("{\"query\":\"q\",\"screenContext\":" + ctx + "}"))
          .andExpect(status().isBadRequest());
    }
  }

  @Test
  void query_공백이면_400() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"query\":\"\"}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("메시지를 입력하거나 파일을 첨부해 주세요."));
  }

  /** WP-674: 본문이 10000자를 넘으면 저장·AI 호출 전에 한국어 문구로 400 — 서비스는 부르지 않는다. */
  @Test
  void query_10000자를_넘으면_400() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(om.writeValueAsString(java.util.Map.of("query", "가".repeat(10_001)))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("AI에게 보내는 글은 10000자 이하로 입력해 주세요."));
    org.mockito.Mockito.verifyNoInteractions(chatService);
  }

  /** WP-234: 본문이 비어도 fileIds 가 있으면 서비스로 넘긴다. */
  @Test
  void 첨부만_보내면_fileIds_를_서비스로_전달한다() throws Exception {
    when(chatService.startChat(
            eq(1L),
            isNull(),
            eq(""),
            isNull(),
            eq(List.of(7L, 8L)),
            isNull(),
            isNull(),
            isNull(),
            any()))
        .thenReturn(new HomeChatStartedResponse("corr-3", SID));
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"query\":\"\",\"fileIds\":[7,8]}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.correlationId").value("corr-3"));
  }

  /** WP-267: 웹이 정한 correlationId 를 서비스로 넘긴다. */
  @Test
  void chat_웹이_정한_correlationId_를_서비스로_전달한다() throws Exception {
    UUID cid = UUID.fromString("00000000-0000-0000-0000-0000000000c1");
    when(chatService.startChat(
            eq(1L), isNull(), eq("q"), isNull(), eq(List.of()), eq(cid), isNull(), isNull(), any()))
        .thenReturn(new HomeChatStartedResponse(cid.toString(), SID));
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"query\":\"q\",\"correlationId\":\"" + cid + "\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.correlationId").value(cid.toString()));
  }

  /** WP-267: UUID 가 아닌 correlationId 는 400 — 서비스까지 가지 않는다. */
  @Test
  void chat_correlationId_가_UUID_가_아니면_400() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"query\":\"q\",\"correlationId\":\"not-a-uuid\"}"))
        .andExpect(status().isBadRequest());
    verify(chatService, org.mockito.Mockito.never())
        .startChat(any(Long.class), any(), any(), any(), any(), any(), any(), any(), any());
  }

  @Test
  void cancel_은_서비스의_cancelChat_에_위임() throws Exception {
    mockMvc
        .perform(delete("/api/v1/ai/chat/corr-1").header("Authorization", "Bearer v"))
        .andExpect(status().isOk());

    verify(chatService).cancelChat("corr-1", 1L);
  }

  /** WP-379: 본문의 app(지금 화면 앱)을 그대로 서비스에 넘긴다. */
  @Test
  void 요청_본문의_app_을_서비스에_넘긴다() throws Exception {
    when(chatService.startChat(
            eq(1L),
            isNull(),
            eq("메일 정리"),
            isNull(),
            eq(List.of()),
            isNull(),
            eq("MAIL"),
            isNull(),
            any()))
        .thenReturn(new HomeChatStartedResponse("corr-1", SID));
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"query\":\"메일 정리\",\"app\":\"MAIL\"}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.correlationId").value("corr-1"));
  }

  /** WP-386: 본문의 space(화면 공간)를 그대로 서비스에 넘긴다 — 검증은 서비스가 한다. */
  @Test
  void 요청_본문의_space_를_서비스에_넘긴다() throws Exception {
    when(chatService.startChat(
            eq(1L),
            isNull(),
            eq("배포 순서"),
            isNull(),
            eq(List.of()),
            isNull(),
            isNull(),
            eq(new HomeChatRequest.Space("PROJECT", "WP", null)),
            any()))
        .thenReturn(new HomeChatStartedResponse("corr-1", SID));
    mockMvc
        .perform(
            post("/api/v1/ai/chat")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"query\":\"배포 순서\",\"space\":{\"type\":\"PROJECT\",\"key\":\"WP\"}}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.correlationId").value("corr-1"));
  }
}
