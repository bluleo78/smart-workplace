package com.workplace.drive.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.drive.service.DriveSpaceTransferTestSupport;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 공간을 넘는 이동 API 계약(WP-3316) — 상태 코드·응답 모양·기존 호출 호환. */
class DriveSpaceTransferApiTest extends DriveSpaceTransferTestSupport {
  @Autowired MockMvc mockMvc;
  @Autowired JwtTokenProvider jwt;
  @Autowired ObjectMapper objectMapper;

  @Test
  void crossSpaceMovesReturn200WithRevokedCounts() throws Exception {
    long f = file(source, null, "a.txt");
    long d = folder(source, null, "D");
    long g = file(source, null, "g.txt");
    shareFile(f, "EXTERNAL");
    shareFolder(d, "INTERNAL");
    shareFile(g, "EXTERNAL");

    call(
            post("/api/v1/drive/spaces/" + source + "/items/link-count"),
            "{\"fileIds\":[%d,%d],\"folderIds\":[%d]}".formatted(f, g, d))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.external").value(2))
        .andExpect(jsonPath("$.internal").value(1));
    call(
            patch("/api/v1/drive/files/" + f + "/move"),
            "{\"targetFolderId\":null,\"targetSpaceId\":%d}".formatted(target))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.revokedExternalLinks").value(1))
        .andExpect(jsonPath("$.revokedInternalLinks").value(0));
    call(patch("/api/v1/drive/folders/" + d + "/move"), "{\"targetSpaceId\":%d}".formatted(target))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.revokedExternalLinks").value(0))
        .andExpect(jsonPath("$.revokedInternalLinks").value(1));
    call(
            patch("/api/v1/drive/spaces/" + source + "/items/move"),
            "{\"fileIds\":[%d],\"targetFolderId\":%d,\"targetSpaceId\":%d}".formatted(g, d, target))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.revokedExternalLinks").value(1));
    assertThat(filePlace(f)).isEqualTo(new Place(target, null));
    assertThat(folderPlace(d)).isEqualTo(new Place(target, null));
    assertThat(filePlace(g)).isEqualTo(new Place(target, d));
  }

  @Test
  void existingCallWithoutTargetSpaceReturns204() throws Exception {
    long f = file(source, null, "a.txt");
    long d = folder(source, null, "D");
    long e = folder(source, null, "E");
    call(patch("/api/v1/drive/files/" + f + "/move"), "{\"targetFolderId\":%d}".formatted(d))
        .andExpect(status().isNoContent())
        .andExpect(content().string(""));
    assertThat(filePlace(f)).isEqualTo(new Place(source, d));
    call(patch("/api/v1/drive/folders/" + d + "/move"), "{\"targetParentId\":%d}".formatted(e))
        .andExpect(status().isNoContent())
        .andExpect(content().string(""));
    assertThat(folderPlace(d)).isEqualTo(new Place(source, e));
    call(
            patch("/api/v1/drive/spaces/" + source + "/items/move"),
            "{\"fileIds\":[%d],\"folderIds\":[],\"targetFolderId\":null}".formatted(f))
        .andExpect(status().isNoContent())
        .andExpect(content().string(""));
    assertThat(filePlace(f)).isEqualTo(new Place(source, null));
    // 원본과 같은 공간을 줘도 같다
    call(
            patch("/api/v1/drive/files/" + f + "/move"),
            "{\"targetFolderId\":%d,\"targetSpaceId\":%d}".formatted(e, source))
        .andExpect(status().isNoContent());
    assertThat(filePlace(f)).isEqualTo(new Place(source, e));
  }

  /** 이 공간을 대상으로 준 일괄 이동은 다른 공간 항목을 없는 항목과 같은 404 로 거절한다 — 안 주면 전처럼 그 공간 안에서 옮긴다. */
  @Test
  void bulkWithinSpaceRejectsForeignItems() throws Exception {
    String url = "/api/v1/drive/spaces/" + source + "/items/move";
    long mine = file(source, null, "mine.txt");
    long box = folder(source, null, "Box");
    long parent = folder(target, null, "P");
    long foreignFile = file(target, parent, "f.txt");
    long foreignFolder = folder(target, parent, "F");

    call(
            patch(url),
            "{\"fileIds\":[%d,%d],\"targetFolderId\":null,\"targetSpaceId\":%d}"
                .formatted(mine, foreignFile, source))
        .andExpect(status().isNotFound());
    call(
            patch(url),
            "{\"folderIds\":[%d,%d],\"targetFolderId\":null,\"targetSpaceId\":%d}"
                .formatted(box, foreignFolder, source))
        .andExpect(status().isNotFound());
    assertThat(filePlace(foreignFile)).isEqualTo(new Place(target, parent));
    assertThat(folderPlace(foreignFolder)).isEqualTo(new Place(target, parent));

    call(
            patch(url),
            "{\"fileIds\":[%d],\"targetFolderId\":%d,\"targetSpaceId\":%d}"
                .formatted(mine, box, source))
        .andExpect(status().isNoContent());
    assertThat(filePlace(mine)).isEqualTo(new Place(source, box));
    call(
            patch(url),
            "{\"fileIds\":[%d],\"folderIds\":[%d],\"targetFolderId\":null}"
                .formatted(foreignFile, foreignFolder))
        .andExpect(status().isNoContent());
    assertThat(filePlace(foreignFile)).isEqualTo(new Place(target, null));
    assertThat(folderPlace(foreignFolder)).isEqualTo(new Place(target, null));
  }

  /** 복사 두 곳도 targetSpaceId 를 따른다 — 응답 모양·201 은 같은 공간 복사와 같다. */
  @Test
  void crossSpaceCopiesReturn201InTargetSpace() throws Exception {
    long f = file(source, null, "a.txt");
    long d = folder(source, null, "D");

    JsonNode copiedFile =
        error(
            call(
                    post("/api/v1/drive/files/" + f + "/copy"),
                    "{\"targetSpaceId\":%d}".formatted(target))
                .andExpect(status().isCreated()));
    JsonNode copiedFolder =
        error(
            call(
                    post("/api/v1/drive/folders/" + d + "/copy"),
                    "{\"targetSpaceId\":%d}".formatted(target))
                .andExpect(status().isCreated()));

    assertThat(filePlace(copiedFile.get("id").asLong())).isEqualTo(new Place(target, null));
    assertThat(folderPlace(copiedFolder.get("id").asLong())).isEqualTo(new Place(target, null));
    assertThat(filePlace(f)).isEqualTo(new Place(source, null));
  }

  /** 볼 수 없는 공간으로 옮기면 없는 공간과 상태·문구가 같다. */
  @Test
  void nonMemberTargetSameAsMissingSpace() throws Exception {
    long f = file(source, null, "a.txt");
    long d = folder(source, null, "D");
    long mover = user();
    spaceService.addMember(owner, source, mover, "EDITOR");
    String[] urls = {
      "/api/v1/drive/files/" + f + "/move",
      "/api/v1/drive/folders/" + d + "/move",
      "/api/v1/drive/spaces/" + source + "/items/move"
    };
    for (String url : urls) {
      String body = "{\"fileIds\":[%d],\"targetSpaceId\":%d}";
      JsonNode hidden = error(call(patch(url), body.formatted(f, target), mover));
      JsonNode absent = error(call(patch(url), body.formatted(f, 999_999_999L), mover));
      assertThat(hidden.get("status").asInt()).isEqualTo(404);
      for (String key : new String[] {"status", "error", "message", "errors"}) {
        assertThat(hidden.get(key)).as(key).isEqualTo(absent.get(key));
      }
    }
    assertThat(filePlace(f)).isEqualTo(new Place(source, null));
  }

  /**
   * targetSpaceId 없이(같은 공간 경로) 남의 폴더를 옮기거나 복사해도, 그 폴더가 있는 공간을 알아낼 수 없어야 한다 — 맞게 짚은 것과 틀리게 짚은 것, 없는
   * 폴더의 응답이 같다.
   */
  @Test
  void nonMemberCannotProbeFolderSpace() throws Exception {
    long d = folder(source, null, "D");
    long outsider = user();
    String move = "/api/v1/drive/folders/%d/move";
    String copy = "/api/v1/drive/folders/%d/copy";
    String[] bodies = {
      "{}", "{\"targetSpaceId\":%d}".formatted(source), "{\"targetSpaceId\":%d}".formatted(target)
    };
    for (boolean isCopy : new boolean[] {false, true}) {
      String url = isCopy ? copy : move;
      for (String body : bodies) {
        JsonNode hidden =
            error(call(isCopy ? post(url.formatted(d)) : patch(url.formatted(d)), body, outsider));
        JsonNode absent =
            error(
                call(
                    isCopy ? post(url.formatted(999_999_999L)) : patch(url.formatted(999_999_999L)),
                    body,
                    outsider));
        assertThat(hidden.get("status").asInt()).as(url + body).isEqualTo(404);
        for (String key : new String[] {"status", "error", "message", "errors"}) {
          assertThat(hidden.get(key)).as(url + body + key).isEqualTo(absent.get(key));
        }
      }
    }
    assertThat(folderPlace(d)).isEqualTo(new Place(source, null));
  }

  /** 목록의 null 원소는 400(WP-743 과 같은 규칙), 원본 편집 권한이 없으면 거절한다. */
  @Test
  void linkCountValidatesInputAndPermission() throws Exception {
    String url = "/api/v1/drive/spaces/" + source + "/items/link-count";
    call(post(url), "{\"fileIds\":[null]}").andExpect(status().isBadRequest());
    call(post(url), "{}").andExpect(status().isOk()).andExpect(jsonPath("$.external").value(0));
    long viewer = user();
    call(post(url), "{}", viewer).andExpect(status().isNotFound());
    spaceService.addMember(owner, source, viewer, "VIEWER");
    call(post(url), "{}", viewer).andExpect(status().isForbidden());
  }

  private ResultActions call(MockHttpServletRequestBuilder req, String body) throws Exception {
    return call(req, body, owner);
  }

  private ResultActions call(MockHttpServletRequestBuilder req, String body, long userId)
      throws Exception {
    ResultActions r =
        mockMvc.perform(
            req.header(
                    "Authorization", "Bearer " + jwt.generateAccessToken(userId, "u-" + userId, 1L))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body));
    TenantContext.set(1L); // 요청 필터가 비운 컨텍스트를 되돌린다.
    return r;
  }

  private JsonNode error(ResultActions r) throws Exception {
    return objectMapper.readTree(
        r.andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8));
  }
}
