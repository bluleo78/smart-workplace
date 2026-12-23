package com.workplace.home.controller;

import static com.workplace.jooq.Tables.ROLE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.tables.UserDashboard.USER_DASHBOARD;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.home.dto.DashboardUpdateRequest;
import com.workplace.home.dto.DashboardWidgetConfig;
import com.workplace.support.IntegrationTestBase;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

/**
 * GET/PUT /api/v1/me/dashboard 통합 테스트. 실 JWT 발급 + MockMvc 로 전체 보안 체인을 통과시켜 기본 레이아웃·객체 배열 라운드트립·검증
 * 거부(400)·레거시(문자열 배열) 읽기 호환을 검증한다. 테스트 프로파일은 connection-init 으로 app.tenant_id=1 이 주입되므로 tenant RLS
 * 하에서도 본인 행을 읽고 쓸 수 있다(별도 멤버십 시드 불필요).
 */
@Transactional
class DashboardEndpointTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwtTokenProvider;

  /** USER 역할이 부여된 사용자 시드. */
  private long createUser(String prefix) {
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    Long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, prefix + "-" + suffix)
            .set(USER.PASSWORD, "pw")
            .set(USER.NAME, prefix)
            .set(USER.EMAIL, prefix + "-" + suffix + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    Long roleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, id).set(USER_ROLE.ROLE_ID, roleId).execute();
    return id;
  }

  /** userId 용 access token 발급 (Bearer 헤더 본문). */
  private String tokenFor(long userId) {
    return jwtTokenProvider.generateAccessToken(userId, "user-" + userId);
  }

  @Test
  void get_returns_default_when_unset() throws Exception {
    // #브레인스토밍 2026-07-02: synthesis/quick_actions 를 기본 레이아웃 맨 앞에 추가
    // (DashboardService.DEFAULT_WIDGETS 8개, WP-3167 필독 위젯 포함) — 그리드 통합 아키텍처 전환. priority_quadrant 는
    // 화이트리스트엔 있지만 기본 레이아웃엔 없음(사용자가 "위젯 추가"로 직접 추가).
    long userId = createUser("d");
    mvc.perform(get("/api/v1/me/dashboard").header("Authorization", "Bearer " + tokenFor(userId)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets.length()").value(9))
        .andExpect(jsonPath("$.widgets[0].type").value("synthesis"))
        .andExpect(jsonPath("$.widgets[1].type").value("quick_actions"))
        .andExpect(jsonPath("$.widgets[2].type").value("must_read_posts"))
        .andExpect(jsonPath("$.widgets[3].type").value("approval_pending"))
        .andExpect(jsonPath("$.widgets[4].type").value("my_tasks"))
        .andExpect(jsonPath("$.widgets[4].count").value(5))
        .andExpect(jsonPath("$.widgets[4].hidden").value(false));
  }

  @Test
  void put_then_get_roundtrips() throws Exception {
    long userId = createUser("e");
    // 숨김 위젯 + count=10 위젯 포함한 객체 배열 라운드트립.
    String body =
        om.writeValueAsString(
            new DashboardUpdateRequest(
                List.of(
                    new DashboardWidgetConfig("calendar_today", 10, false),
                    new DashboardWidgetConfig("my_tasks", 5, true)),
                null));

    mvc.perform(
            put("/api/v1/me/dashboard")
                .header("Authorization", "Bearer " + tokenFor(userId))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets[0].type").value("calendar_today"))
        .andExpect(jsonPath("$.widgets[0].count").value(10));

    mvc.perform(get("/api/v1/me/dashboard").header("Authorization", "Bearer " + tokenFor(userId)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets.length()").value(2))
        .andExpect(jsonPath("$.widgets[0].type").value("calendar_today"))
        .andExpect(jsonPath("$.widgets[0].count").value(10))
        .andExpect(jsonPath("$.widgets[0].hidden").value(false))
        .andExpect(jsonPath("$.widgets[1].type").value("my_tasks"))
        .andExpect(jsonPath("$.widgets[1].count").value(5))
        .andExpect(jsonPath("$.widgets[1].hidden").value(true));
  }

  @Test
  void put_rejects_unknown_type() throws Exception {
    long userId = createUser("f");
    String body =
        om.writeValueAsString(
            new DashboardUpdateRequest(
                List.of(new DashboardWidgetConfig("bogus_widget", 5, false)), null));

    mvc.perform(
            put("/api/v1/me/dashboard")
                .header("Authorization", "Bearer " + tokenFor(userId))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isBadRequest());
  }

  @Test
  void put_rejects_invalid_count() throws Exception {
    long userId = createUser("g");
    String body =
        om.writeValueAsString(
            new DashboardUpdateRequest(
                List.of(new DashboardWidgetConfig("my_tasks", 7, false)), null));

    mvc.perform(
            put("/api/v1/me/dashboard")
                .header("Authorization", "Bearer " + tokenFor(userId))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isBadRequest());
  }

  @Test
  void put_rejects_duplicate_type() throws Exception {
    long userId = createUser("h");
    String body =
        om.writeValueAsString(
            new DashboardUpdateRequest(
                List.of(
                    new DashboardWidgetConfig("my_tasks", 5, false),
                    new DashboardWidgetConfig("my_tasks", 10, false)),
                null));

    mvc.perform(
            put("/api/v1/me/dashboard")
                .header("Authorization", "Bearer " + tokenFor(userId))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isBadRequest());
  }

  @Test
  void put_rejects_empty_list() throws Exception {
    long userId = createUser("j");
    String body = om.writeValueAsString(new DashboardUpdateRequest(List.of(), null));

    mvc.perform(
            put("/api/v1/me/dashboard")
                .header("Authorization", "Bearer " + tokenFor(userId))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isBadRequest());
  }

  @Test
  void put_coerces_zero_count_to_default() throws Exception {
    long userId = createUser("k");
    // count=0(미지정 의미)은 수용되고 기본값 5로 보정되어야 한다(designed behavior).
    String body =
        om.writeValueAsString(
            new DashboardUpdateRequest(
                List.of(new DashboardWidgetConfig("my_tasks", 0, false)), null));

    mvc.perform(
            put("/api/v1/me/dashboard")
                .header("Authorization", "Bearer " + tokenFor(userId))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets[0].count").value(5));

    mvc.perform(get("/api/v1/me/dashboard").header("Authorization", "Bearer " + tokenFor(userId)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets[0].type").value("my_tasks"))
        .andExpect(jsonPath("$.widgets[0].count").value(5));
  }

  @Test
  void get_converts_legacy_string_array() throws Exception {
    long userId = createUser("i");
    // 레거시 형태(문자열 배열)를 직접 시드 → GET 이 기본 설정 객체로 변환해야 한다.
    dsl.insertInto(USER_DASHBOARD)
        .set(USER_DASHBOARD.USER_ID, userId)
        .set(USER_DASHBOARD.WIDGETS, JSONB.valueOf("[\"calendar_today\",\"my_tasks\"]"))
        .execute();

    mvc.perform(get("/api/v1/me/dashboard").header("Authorization", "Bearer " + tokenFor(userId)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets.length()").value(2))
        .andExpect(jsonPath("$.widgets[0].type").value("calendar_today"))
        .andExpect(jsonPath("$.widgets[0].count").value(5))
        .andExpect(jsonPath("$.widgets[0].hidden").value(false))
        .andExpect(jsonPath("$.widgets[1].type").value("my_tasks"));
  }

  @Test
  void put_then_get_roundtrips_catalog_widget_multiple_instances() throws Exception {
    long userId = createUser("l");
    // 같은 카탈로그 타입(issue_list)을 필터가 다른 두 인스턴스로 추가.
    String body =
        om.writeValueAsString(
            new DashboardUpdateRequest(
                List.of(
                    new DashboardWidgetConfig(
                        "sec-1",
                        "issue_list",
                        0,
                        false,
                        om.readTree("{\"assignee\":\"all\"}"),
                        "보안팀 이슈",
                        false,
                        null),
                    new DashboardWidgetConfig(
                        "mkt-1",
                        "issue_list",
                        0,
                        false,
                        om.readTree("{\"assignee\":\"me\"}"),
                        "마케팅팀 이슈",
                        false,
                        null),
                    new DashboardWidgetConfig("my_tasks", 5, false)),
                null));

    mvc.perform(
            put("/api/v1/me/dashboard")
                .header("Authorization", "Bearer " + tokenFor(userId))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets.length()").value(3))
        .andExpect(jsonPath("$.widgets[0].id").value("sec-1"))
        .andExpect(jsonPath("$.widgets[0].label").value("보안팀 이슈"))
        .andExpect(jsonPath("$.widgets[0].params.assignee").value("all"))
        .andExpect(jsonPath("$.widgets[1].id").value("mkt-1"))
        .andExpect(jsonPath("$.widgets[1].params.assignee").value("me"))
        .andExpect(jsonPath("$.widgets[2].id").value("my_tasks"));

    mvc.perform(get("/api/v1/me/dashboard").header("Authorization", "Bearer " + tokenFor(userId)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets.length()").value(3))
        .andExpect(jsonPath("$.widgets[0].type").value("issue_list"))
        .andExpect(jsonPath("$.widgets[1].type").value("issue_list"))
        .andExpect(jsonPath("$.widgets[1].label").value("마케팅팀 이슈"));
  }

  @Test
  void put_generates_id_when_catalog_widget_id_missing() throws Exception {
    long userId = createUser("m");
    // id 미지정 카탈로그 위젯 — 서버가 UUID 를 생성해야 한다.
    String body =
        om.writeValueAsString(
            new DashboardUpdateRequest(
                List.of(
                    new DashboardWidgetConfig(
                        null, "mail_list", 0, false, null, null, false, null)),
                null));

    mvc.perform(
            put("/api/v1/me/dashboard")
                .header("Authorization", "Bearer " + tokenFor(userId))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets[0].id").isNotEmpty())
        .andExpect(jsonPath("$.widgets[0].type").value("mail_list"));
  }

  @Test
  void put_rejects_over_max_widgets() throws Exception {
    long userId = createUser("n");
    List<DashboardWidgetConfig> widgets = new java.util.ArrayList<>();
    for (int i = 0; i < 13; i++) {
      widgets.add(
          new DashboardWidgetConfig("chan-" + i, "channels", 0, false, null, null, false, null));
    }
    String body = om.writeValueAsString(new DashboardUpdateRequest(widgets, null));

    mvc.perform(
            put("/api/v1/me/dashboard")
                .header("Authorization", "Bearer " + tokenFor(userId))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isBadRequest());
  }

  @Test
  void put_rejects_non_object_params() throws Exception {
    long userId = createUser("o");
    String body =
        om.writeValueAsString(
            new DashboardUpdateRequest(
                List.of(
                    new DashboardWidgetConfig(
                        "act-1", "activity", 0, false, om.readTree("[1,2,3]"), null, false, null)),
                null));

    mvc.perform(
            put("/api/v1/me/dashboard")
                .header("Authorization", "Bearer " + tokenFor(userId))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isBadRequest());
  }

  @Test
  void put_allows_duplicate_catalog_type_but_rejects_duplicate_id() throws Exception {
    long userId = createUser("p");
    String body =
        om.writeValueAsString(
            new DashboardUpdateRequest(
                List.of(
                    new DashboardWidgetConfig("dup-1", "wiki", 0, false, null, null, false, null),
                    new DashboardWidgetConfig("dup-1", "wiki", 0, false, null, null, false, null)),
                null));

    mvc.perform(
            put("/api/v1/me/dashboard")
                .header("Authorization", "Bearer " + tokenFor(userId))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isBadRequest());
  }

  @Test
  void put_then_get_roundtrips_chromeless() throws Exception {
    long userId = createUser("q");
    // chromeless(테두리·제목 헤더 숨김)는 위젯 종류 무관 공통 boolean — PUT→GET 라운드트립만 검증.
    String body =
        om.writeValueAsString(
            new DashboardUpdateRequest(
                List.of(
                    new DashboardWidgetConfig(
                        "quick_actions", "quick_actions", 5, false, null, null, true, null)),
                null));

    mvc.perform(
            put("/api/v1/me/dashboard")
                .header("Authorization", "Bearer " + tokenFor(userId))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets[0].chromeless").value(true));

    mvc.perform(get("/api/v1/me/dashboard").header("Authorization", "Bearer " + tokenFor(userId)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets[0].chromeless").value(true));
  }

  @Test
  void get_defaults_chromeless_false_for_legacy_stored_row_missing_field() throws Exception {
    long userId = createUser("r");
    // chromeless 필드가 아예 없는 구버전 저장본(이번 기능 이전 데이터)을 직접 시드 — Jackson 레코드
    // 역직렬화 시 boolean 프리미티브는 누락 시 자동으로 false 가 되어 파싱이 깨지지 않아야 한다.
    dsl.insertInto(USER_DASHBOARD)
        .set(USER_DASHBOARD.USER_ID, userId)
        .set(
            USER_DASHBOARD.WIDGETS,
            JSONB.valueOf(
                "[{\"id\":\"my_tasks\",\"type\":\"my_tasks\",\"count\":5,\"hidden\":false}]"))
        .execute();

    mvc.perform(get("/api/v1/me/dashboard").header("Authorization", "Bearer " + tokenFor(userId)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets[0].type").value("my_tasks"))
        .andExpect(jsonPath("$.widgets[0].chromeless").value(false));
  }

  /** device 쿼리를 붙인 GET 요청 빌더(테스트 가독성용). */
  private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder getDash(
      long userId, String device) {
    var b = get("/api/v1/me/dashboard").header("Authorization", "Bearer " + tokenFor(userId));
    return device == null ? b : b.param("device", device);
  }

  /** device 쿼리를 붙인 PUT 요청 빌더. */
  private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder putDash(
      long userId, String device, List<DashboardWidgetConfig> widgets) throws Exception {
    var b =
        put("/api/v1/me/dashboard")
            .header("Authorization", "Bearer " + tokenFor(userId))
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(new DashboardUpdateRequest(widgets, null)));
    return device == null ? b : b.param("device", device);
  }

  @Test
  void get_without_device_returns_desktop_layout() throws Exception {
    long userId = createUser("dv1");
    // desktop 으로 저장한 레이아웃을 device 생략 GET 이 그대로 돌려준다(기존 클라이언트 호환).
    mvc.perform(
            putDash(
                userId, "desktop", List.of(new DashboardWidgetConfig("calendar_today", 5, false))))
        .andExpect(status().isOk());
    mvc.perform(getDash(userId, null))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets.length()").value(1))
        .andExpect(jsonPath("$.widgets[0].type").value("calendar_today"));
  }

  @Test
  void blank_device_falls_back_to_desktop() throws Exception {
    long userId = createUser("dv2");
    // ?device= (빈 값)은 생략과 같다 — 400 이 아니라 데스크톱 기본 9종.
    mvc.perform(getDash(userId, ""))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets.length()").value(9));
  }

  @Test
  void get_mobile_returns_mobile_defaults_when_unset() throws Exception {
    long userId = createUser("dv3");
    mvc.perform(getDash(userId, "mobile"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets.length()").value(8))
        .andExpect(jsonPath("$.widgets[0].type").value("synthesis"))
        .andExpect(jsonPath("$.widgets[1].type").value("must_read_posts"))
        .andExpect(jsonPath("$.widgets[2].type").value("approval_pending"))
        .andExpect(jsonPath("$.widgets[3].type").value("my_tasks"))
        .andExpect(jsonPath("$.widgets[4].type").value("calendar_today"))
        .andExpect(jsonPath("$.widgets[5].type").value("notifications"))
        .andExpect(jsonPath("$.widgets[6].type").value("unread_mail"))
        .andExpect(jsonPath("$.widgets[7].type").value("recent_chats"))
        .andExpect(jsonPath("$.widgets[1].count").value(3))
        .andExpect(jsonPath("$.widgets[1].collapsed").value(false))
        .andExpect(jsonPath("$.widgets[1].hidden").value(false));
  }

  @Test
  void device_is_case_insensitive() throws Exception {
    long userId = createUser("dv4");
    mvc.perform(getDash(userId, "MOBILE"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets.length()").value(8));
  }

  @Test
  void mobile_and_desktop_layouts_are_independent() throws Exception {
    long userId = createUser("dv5");
    // 모바일 PUT 은 데스크톱 행을 만들거나 바꾸지 않는다 → 데스크톱은 여전히 기본 9종.
    mvc.perform(putDash(userId, "mobile", List.of(new DashboardWidgetConfig("my_tasks", 3, false))))
        .andExpect(status().isOk());
    mvc.perform(getDash(userId, "desktop")).andExpect(jsonPath("$.widgets.length()").value(9));
    // 반대로 데스크톱 PUT 은 모바일 행을 건드리지 않는다.
    mvc.perform(
            putDash(userId, "desktop", List.of(new DashboardWidgetConfig("unread_mail", 5, false))))
        .andExpect(status().isOk());
    mvc.perform(getDash(userId, "mobile"))
        .andExpect(jsonPath("$.widgets.length()").value(1))
        .andExpect(jsonPath("$.widgets[0].type").value("my_tasks"))
        .andExpect(jsonPath("$.widgets[0].count").value(3));
    mvc.perform(getDash(userId, "desktop"))
        .andExpect(jsonPath("$.widgets.length()").value(1))
        .andExpect(jsonPath("$.widgets[0].type").value("unread_mail"));
  }

  @Test
  void put_then_get_roundtrips_collapsed_on_mobile() throws Exception {
    long userId = createUser("dv6");
    // collapsed 는 nullable — true/false/미지정(null) 세 상태가 Jackson 레코드 역직렬화(8번째 컴포넌트,
    // 7인자 보조 생성자 공존)를 거쳐 그대로 왕복해야 한다.
    List<DashboardWidgetConfig> widgets =
        List.of(
            new DashboardWidgetConfig("my_tasks", "my_tasks", 3, false, null, null, false, true),
            new DashboardWidgetConfig(
                "unread_mail", "unread_mail", 3, false, null, null, false, false),
            new DashboardWidgetConfig("recent_chats", 3, false));
    mvc.perform(putDash(userId, "mobile", widgets))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets[0].collapsed").value(true));
    mvc.perform(getDash(userId, "mobile"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets[0].collapsed").value(true))
        .andExpect(jsonPath("$.widgets[1].collapsed").value(false))
        .andExpect(jsonPath("$.widgets[2].collapsed").doesNotExist());
  }

  @Test
  void collapsed_json_body_is_deserialized() throws Exception {
    long userId = createUser("dv7");
    // 웹이 보내는 원시 JSON 그대로 — 레코드 보조 생성자가 있어도 정규 생성자로 collapsed 를 받는지.
    String raw =
        "{\"widgets\":[{\"id\":\"my_tasks\",\"type\":\"my_tasks\",\"count\":3,\"hidden\":false,\"collapsed\":true}]}";
    mvc.perform(
            put("/api/v1/me/dashboard")
                .param("device", "mobile")
                .header("Authorization", "Bearer " + tokenFor(userId))
                .contentType(MediaType.APPLICATION_JSON)
                .content(raw))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets[0].collapsed").value(true));
  }

  @Test
  void rejects_unknown_device_with_400() throws Exception {
    long userId = createUser("dv8");
    mvc.perform(getDash(userId, "tablet")).andExpect(status().isBadRequest());
    mvc.perform(putDash(userId, "tablet", List.of(new DashboardWidgetConfig("my_tasks", 3, false))))
        .andExpect(status().isBadRequest());
  }

  @Test
  void mobile_get_ignores_legacy_desktop_row_and_cleans_mobile_row() throws Exception {
    long userId = createUser("dv9");
    // V146 이전 레거시 행(device 미지정 → DEFAULT 'DESKTOP', 문자열 배열)은 모바일 GET 으로 새지 않는다.
    dsl.insertInto(USER_DASHBOARD)
        .set(USER_DASHBOARD.USER_ID, userId)
        .set(USER_DASHBOARD.WIDGETS, JSONB.valueOf("[\"calendar_today\"]"))
        .execute();
    mvc.perform(getDash(userId, "mobile"))
        .andExpect(jsonPath("$.widgets.length()").value(8))
        .andExpect(jsonPath("$.widgets[0].type").value("synthesis"));
    // 모바일 행 안의 미등록 타입·시스템 위젯 중복은 GET 이 관용적으로 정리한다(PUT 은 400 — 기존 정책 공통).
    dsl.insertInto(USER_DASHBOARD)
        .set(USER_DASHBOARD.USER_ID, userId)
        .set(USER_DASHBOARD.DEVICE, "MOBILE")
        .set(
            USER_DASHBOARD.WIDGETS,
            JSONB.valueOf(
                "[{\"id\":\"x\",\"type\":\"bogus\",\"count\":3,\"hidden\":false},"
                    + "{\"id\":\"my_tasks\",\"type\":\"my_tasks\",\"count\":3,\"hidden\":false},"
                    + "{\"id\":\"my_tasks2\",\"type\":\"my_tasks\",\"count\":3,\"hidden\":false}]"))
        .execute();
    mvc.perform(getDash(userId, "mobile"))
        .andExpect(jsonPath("$.widgets.length()").value(1))
        .andExpect(jsonPath("$.widgets[0].type").value("my_tasks"))
        .andExpect(jsonPath("$.widgets[0].collapsed").doesNotExist());
    // 데스크톱 레거시 행은 그대로 데스크톱에서 읽힌다.
    mvc.perform(getDash(userId, null))
        .andExpect(jsonPath("$.widgets.length()").value(1))
        .andExpect(jsonPath("$.widgets[0].type").value("calendar_today"));
  }

  /** 카탈로그 위젯(issue_list) 하나로 PUT 한다(WP-519 크기 상한 검증용). */
  private org.springframework.test.web.servlet.ResultActions putCatalog(
      long userId, String id, String type, tools.jackson.databind.JsonNode params, String label)
      throws Exception {
    String body =
        om.writeValueAsString(
            new DashboardUpdateRequest(
                List.of(new DashboardWidgetConfig(id, type, 0, false, params, label, false, null)),
                null));
    return mvc.perform(
        put("/api/v1/me/dashboard")
            .header("Authorization", "Bearer " + tokenFor(userId))
            .contentType(MediaType.APPLICATION_JSON)
            .content(body));
  }

  @Test
  void put_limits_label_length_to_40() throws Exception {
    long userId = createUser("lbl");
    // 40자는 저장된다(앞뒤 공백은 잘라 저장).
    putCatalog(userId, "w1", "issue_list", null, "  " + "가".repeat(40) + "  ")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets[0].label").value("가".repeat(40)));
    // 41자는 한국어 사유와 함께 거부된다.
    putCatalog(userId, "w1", "issue_list", null, "가".repeat(41))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("위젯 표시 이름은 40자까지 입력할 수 있습니다."));
  }

  @Test
  void put_rejects_oversized_params_and_id() throws Exception {
    long userId = createUser("big");
    var params = om.createObjectNode().put("status", "x".repeat(5000));
    putCatalog(userId, "w1", "issue_list", params, null)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("위젯 설정(params)이 너무 큽니다."));
    putCatalog(userId, "w".repeat(65), "issue_list", null, null)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("위젯 id 는 64자까지 쓸 수 있습니다."));
  }

  @Test
  void put_blank_type_is_rejected_in_korean() throws Exception {
    long userId = createUser("blank");
    putCatalog(userId, "w1", "", null, null)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("알 수 없는 위젯 타입입니다: "));
  }

  /** widgets 배열의 null 원소는 500(NPE) 이 아니라 한국어 400 으로 거절한다(WP-742). 정상 위젯이 섞여 있어도 같다. */
  @Test
  void put_rejects_null_widget_element_with_400() throws Exception {
    long userId = createUser("nw");
    // 본문 → null 원소 자리
    Map<String, String> cases =
        Map.of(
            "{\"widgets\":[null]}", "widgets[0]",
            "{\"widgets\":[{\"type\":\"synthesis\"},null]}", "widgets[1]");
    for (Map.Entry<String, String> c : cases.entrySet()) {
      mvc.perform(
              put("/api/v1/me/dashboard")
                  .header("Authorization", "Bearer " + tokenFor(userId))
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(c.getKey()))
          .andExpect(status().isBadRequest())
          .andExpect(jsonPath("$.errors['" + c.getValue() + "']").value("값이 필요합니다"));
    }
  }

  /** 저장된 JSON 에 null 원소가 섞여 있어도 GET 이 500 없이 그 원소만 건너뛴다(WP-742). */
  @Test
  void get_skips_null_element_in_stored_row() throws Exception {
    long userId = createUser("ns");
    dsl.insertInto(USER_DASHBOARD)
        .set(USER_DASHBOARD.USER_ID, userId)
        .set(USER_DASHBOARD.WIDGETS, JSONB.valueOf("[null,{\"type\":\"my_tasks\",\"count\":5}]"))
        .execute();

    mvc.perform(get("/api/v1/me/dashboard").header("Authorization", "Bearer " + tokenFor(userId)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.widgets.length()").value(1))
        .andExpect(jsonPath("$.widgets[0].type").value("my_tasks"));
  }

  /** WP-1953 — GET/PUT 응답에 version 이 실리고, 옛 version 의 PUT 은 409 와 한국어 문구를 받는다. */
  @Test
  void put_with_stale_version_returns_409_with_message() throws Exception {
    long userId = createUser("v");
    String auth = "Bearer " + tokenFor(userId);
    mvc.perform(get("/api/v1/me/dashboard").header("Authorization", auth))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.version").value(0));

    String body =
        om.writeValueAsString(
            new DashboardUpdateRequest(
                List.of(new DashboardWidgetConfig("my_tasks", 5, false)), 0L));
    mvc.perform(
            put("/api/v1/me/dashboard")
                .header("Authorization", auth)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.version").value(1));

    // 같은 version 0 으로 다시 저장 — 이미 1 이라 거절.
    mvc.perform(
            put("/api/v1/me/dashboard")
                .header("Authorization", auth)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isConflict())
        .andExpect(
            jsonPath("$.message")
                .value("다른 곳에서 대시보드 레이아웃이 바뀌었습니다. 최신 레이아웃을 불러왔으니 확인한 뒤 다시 저장해 주세요."));
  }
}
