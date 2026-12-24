package com.workplace.drive.controller;

import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.springframework.test.web.servlet.ResultActions;

/** 볼 수 없는 대상과 없는 대상의 404 응답이 통째로 같은지 비교할 때 쓰는 도우미(WP-3317·WP-3341). */
final class DriveNotFoundBody {

  private DriveNotFoundBody() {}

  /** 404 인지 확인하고, 응답 본문에서 요청마다 다른 칸(시각·경로)을 뺀 나머지를 준다. */
  static Map<String, Object> of(ResultActions result) throws Exception {
    result.andExpect(status().isNotFound());
    Map<String, Object> body =
        JsonPath.read(
            result.andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8), "$");
    for (String volatileKey : List.of("timestamp", "path", "traceId")) {
      body.remove(volatileKey);
    }
    return body;
  }
}
