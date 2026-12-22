package com.workplace.home.repository;

import static com.workplace.jooq.Tables.HOME_MESSAGE;
import static com.workplace.jooq.Tables.HOME_SESSION;

import com.workplace.global.json.JsonMappers;
import com.workplace.home.service.SharedSpace.SpaceKey;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.JsonNode;

/** home_message 접근. widgets 는 raw JSON 문자열로 입출력(상위에서 직렬화). */
@Repository
@RequiredArgsConstructor
public class HomeMessageRepository {
  private final DSLContext dsl;

  /**
   * 메시지 삽입 후 생성된 id(bigserial) 반환.
   *
   * @param widgetsJson 위젯 스펙 JSON(ASSISTANT 전용). null 이면 widgets 컬럼을 null 로 저장.
   * @param toolCallsJson AI 도구 호출/위임 단계 JSON(ASSISTANT 전용). null 이면 tool_calls 컬럼을 null 로 저장.
   * @param contentBlocksJson 표시 블록 순서 JSON(ASSISTANT 전용, WP-158). null 이면 content_blocks 컬럼을 null 로
   *     저장.
   * @param status COMPLETE·STOPPED·FAILED(WP-190)
   * @param webUrlsJson 가드가 확인한 웹 주소 [{url, kind}] JSON(ASSISTANT 전용, WP-3238). null 이면 web_urls 를
   *     null 로 저장.
   */
  public long insert(
      UUID sessionId,
      String role,
      String content,
      String widgetsJson,
      String toolCallsJson,
      String contentBlocksJson,
      String status,
      String webUrlsJson) {
    return insert(
        sessionId,
        role,
        content,
        widgetsJson,
        toolCallsJson,
        contentBlocksJson,
        status,
        webUrlsJson,
        null);
  }

  /** WP-3249: queryOrigin(USER 행의 SUGGESTION·RETRY, null = TYPED·그 밖의 행)까지 저장하는 본체. */
  public long insert(
      UUID sessionId,
      String role,
      String content,
      String widgetsJson,
      String toolCallsJson,
      String contentBlocksJson,
      String status,
      String webUrlsJson,
      String queryOrigin) {
    return dsl.insertInto(HOME_MESSAGE)
        .set(HOME_MESSAGE.SESSION_ID, sessionId)
        .set(HOME_MESSAGE.ROLE, role)
        .set(HOME_MESSAGE.CONTENT, content)
        .set(HOME_MESSAGE.WIDGETS, widgetsJson == null ? null : JSONB.valueOf(widgetsJson))
        .set(HOME_MESSAGE.TOOL_CALLS, toolCallsJson == null ? null : JSONB.valueOf(toolCallsJson))
        .set(
            HOME_MESSAGE.CONTENT_BLOCKS,
            contentBlocksJson == null ? null : JSONB.valueOf(contentBlocksJson))
        .set(HOME_MESSAGE.STATUS, status)
        .set(HOME_MESSAGE.WEB_URLS, webUrlsJson == null ? null : JSONB.valueOf(webUrlsJson))
        .set(HOME_MESSAGE.QUERY_ORIGIN, queryOrigin)
        .returning(HOME_MESSAGE.ID)
        .fetchOne()
        .getId();
  }

  /** 세션 내 메시지를 생성순(created_at asc, id asc)으로 전체 조회. */
  public List<Row> findBySession(UUID sessionId) {
    return dsl.select(
            HOME_MESSAGE.ID,
            HOME_MESSAGE.ROLE,
            HOME_MESSAGE.CONTENT,
            HOME_MESSAGE.WIDGETS,
            HOME_MESSAGE.TOOL_CALLS,
            HOME_MESSAGE.CONTENT_BLOCKS,
            HOME_MESSAGE.STATUS,
            HOME_MESSAGE.CREATED_AT,
            HOME_MESSAGE.FOLLOWUPS)
        .from(HOME_MESSAGE)
        .where(HOME_MESSAGE.SESSION_ID.eq(sessionId))
        .orderBy(HOME_MESSAGE.CREATED_AT.asc(), HOME_MESSAGE.ID.asc())
        .fetch(
            r ->
                new Row(
                    r.get(HOME_MESSAGE.ID),
                    r.get(HOME_MESSAGE.ROLE),
                    r.get(HOME_MESSAGE.CONTENT),
                    r.get(HOME_MESSAGE.WIDGETS) == null ? null : r.get(HOME_MESSAGE.WIDGETS).data(),
                    r.get(HOME_MESSAGE.TOOL_CALLS) == null
                        ? null
                        : r.get(HOME_MESSAGE.TOOL_CALLS).data(),
                    r.get(HOME_MESSAGE.CONTENT_BLOCKS) == null
                        ? null
                        : r.get(HOME_MESSAGE.CONTENT_BLOCKS).data(),
                    r.get(HOME_MESSAGE.STATUS),
                    r.get(HOME_MESSAGE.CREATED_AT).toInstant(),
                    r.get(HOME_MESSAGE.FOLLOWUPS) == null
                        ? null
                        : r.get(HOME_MESSAGE.FOLLOWUPS).data()));
  }

  /** ai-agent 가 받는 웹 주소 한 개의 최대 길이(routes/home.ts webFetchSeedUrls 의 zod 상한과 같은 값). */
  static final int WEB_URL_MAX_LENGTH = 2048;

  /**
   * WP-3238: 세션 ASSISTANT 메시지에 저장된 웹 주소를 최신(id 내림차순) 우선으로 펼쳐 url 원문 기준 중복 없이 limit 개까지 돌려준다. 저장 값의
   * 모양이 어긋나도(배열 아님·url 이 문자열 아님·빈 문자열) 그 항목만 건너뛰고 터지지 않는다. 상한(WEB_URL_MAX_LENGTH)을 넘는 주소도 건너뛴다.
   */
  public List<String> findWebUrls(UUID sessionId, int limit) {
    Set<String> urls = new LinkedHashSet<>();
    var rows =
        dsl.select(HOME_MESSAGE.WEB_URLS)
            .from(HOME_MESSAGE)
            .where(HOME_MESSAGE.SESSION_ID.eq(sessionId))
            .and(HOME_MESSAGE.ROLE.eq("ASSISTANT"))
            .and(HOME_MESSAGE.WEB_URLS.isNotNull())
            .orderBy(HOME_MESSAGE.ID.desc())
            // 행 상한: 최근 limit 개 답(행)만 읽는다 — 긴 세션 전체를 읽지 않으려는 절충. 행 수 상한이라 답끼리 주소가 겹치거나
            // 모양·길이로 버린 항목이 있으면 limit 개보다 적은 주소를 돌려줄 수 있다(그 앞 답의 주소는 시드에서 빠진다).
            .limit(limit)
            .fetch(HOME_MESSAGE.WEB_URLS);
    for (JSONB json : rows) {
      for (String url : extractUrls(json)) {
        urls.add(url);
        if (urls.size() >= limit) break;
      }
      if (urls.size() >= limit) break;
    }
    return new ArrayList<>(urls);
  }

  /**
   * web_urls JSON 한 건에서 쓸 수 있는 url 만 뽑는다. JSON 이 깨졌거나 배열이 아니면 빈 목록, url 이 문자열이 아니거나 비었거나 상한
   * (WEB_URL_MAX_LENGTH)을 넘는 항목은 건너뛴다 — 넘는 주소를 ai-agent 에 보내면 400 으로 세션이 계속 실패하기 때문이다.
   */
  private static List<String> extractUrls(JSONB json) {
    JsonNode arr;
    try {
      arr = JsonMappers.JACKSON2.readTree(json.data());
    } catch (RuntimeException e) {
      return List.of();
    }
    if (arr == null || !arr.isArray()) return List.of();
    List<String> out = new ArrayList<>();
    for (JsonNode item : arr) {
      JsonNode url = item.path("url");
      if (url.isString()
          && !url.asString().isEmpty()
          && url.asString().length() <= WEB_URL_MAX_LENGTH) {
        out.add(url.asString());
      }
    }
    return out;
  }

  /**
   * 후속 질문 저장(WP-139) — 그 세션의 ASSISTANT 메시지에만. 갱신 행 수 반환(0 = 그사이 대화가 지워졌거나 다른 세션의 id).
   *
   * @param followupsJson JSON 문자열 배열
   */
  public int updateFollowups(UUID sessionId, long messageId, String followupsJson) {
    return dsl.update(HOME_MESSAGE)
        .set(HOME_MESSAGE.FOLLOWUPS, JSONB.valueOf(followupsJson))
        .where(HOME_MESSAGE.ID.eq(messageId))
        .and(HOME_MESSAGE.SESSION_ID.eq(sessionId))
        .and(HOME_MESSAGE.ROLE.eq("ASSISTANT"))
        .execute();
  }

  /**
   * 되돌리기 대상(WP-55) — 호출자 소유 세션의 ASSISTANT 메시지를 행 잠금(FOR UPDATE OF home_message)으로 읽는다. 같은 결과 줄의 동시
   * 되돌리기가 이 잠금에서 줄을 서 두 번째가 첫 번째의 undone=true 를 본다. 다른 사용자·없는 id·USER 메시지는 empty(→ 404).
   */
  public Optional<OwnedBlocks> lockOwnedAssistant(long messageId, long userId) {
    return dsl.select(HOME_MESSAGE.CONTENT_BLOCKS)
        .from(HOME_MESSAGE)
        .join(HOME_SESSION)
        .on(HOME_SESSION.ID.eq(HOME_MESSAGE.SESSION_ID))
        .where(HOME_MESSAGE.ID.eq(messageId))
        .and(HOME_SESSION.USER_ID.eq(userId))
        .and(HOME_MESSAGE.ROLE.eq("ASSISTANT"))
        .forUpdate()
        .of(HOME_MESSAGE)
        .fetchOptional(r -> new OwnedBlocks(r.value1() == null ? null : r.value1().data()));
  }

  /** content_blocks 갱신(WP-55 되돌림 표시). lockOwnedAssistant 로 잠근 같은 트랜잭션에서만 부른다. */
  public int updateContentBlocks(long messageId, String contentBlocksJson) {
    return dsl.update(HOME_MESSAGE)
        .set(HOME_MESSAGE.CONTENT_BLOCKS, JSONB.valueOf(contentBlocksJson))
        .where(HOME_MESSAGE.ID.eq(messageId))
        .execute();
  }

  /** WP-386: 사용자 메시지의 확인된 화면 공간을 남긴다 — 그 대화의 메시지일 때만(소유 확인은 대화 단위라 메시지 소속도 함께 본다). */
  public int setSpace(UUID sessionId, long messageId, SpaceKey k) {
    return dsl.update(HOME_MESSAGE)
        .set(HOME_MESSAGE.SPACE_TYPE, k.type())
        .set(HOME_MESSAGE.SPACE_ID, k.id())
        .where(HOME_MESSAGE.ID.eq(messageId))
        .and(HOME_MESSAGE.SESSION_ID.eq(sessionId))
        .and(HOME_MESSAGE.ROLE.eq("USER"))
        .execute();
  }

  /** WP-386: 메시지 id → 공간(공간이 없는 메시지는 빠진다) — 배경 추출이 발화를 공간별로 묶는다. */
  public Map<Long, SpaceKey> spacesOf(Collection<Long> messageIds) {
    Map<Long, SpaceKey> out = new HashMap<>();
    if (messageIds.isEmpty()) return out;
    dsl.select(HOME_MESSAGE.ID, HOME_MESSAGE.SPACE_TYPE, HOME_MESSAGE.SPACE_ID)
        .from(HOME_MESSAGE)
        .where(HOME_MESSAGE.ID.in(messageIds))
        .and(HOME_MESSAGE.SPACE_TYPE.isNotNull())
        .forEach(
            r -> {
              SpaceKey k = SpaceKey.of(r.value2(), r.value3());
              if (k != null) out.put(r.value1(), k);
            });
    return out;
  }

  /** WP-386: 대화의 마지막 사용자 메시지 공간(없으면 empty) — 공용 메모리 요청 도구의 「지금 공간」. */
  public Optional<SpaceKey> latestUserSpace(UUID sessionId) {
    return dsl.select(HOME_MESSAGE.SPACE_TYPE, HOME_MESSAGE.SPACE_ID)
        .from(HOME_MESSAGE)
        .where(HOME_MESSAGE.SESSION_ID.eq(sessionId))
        .and(HOME_MESSAGE.ROLE.eq("USER"))
        .orderBy(HOME_MESSAGE.ID.desc())
        .limit(1)
        .fetchOptional()
        .map(r -> r.value1() == null ? null : SpaceKey.of(r.value1(), r.value2()));
  }

  /** 잠근 메시지의 표시 블록 JSON(null 가능). */
  public record OwnedBlocks(String contentBlocksJson) {}

  /**
   * 채팅 맥락용 경량 조회(WP-232) — 경계(uptoId) 이후 메시지의 id·role·content 만 생성순(findBySession 과 동일 정렬)으로 읽는다.
   * 맥락 구성은 위젯·도구단계·표시블록 JSON 이 필요 없고 요약 경계 이전 메시지는 버리므로, 전체 조회(findBySession) 대신 쓴다.
   *
   * @param uptoId 누적 요약이 덮은 마지막 메시지 id. null 이면(요약 없음) 경계 필터 없이 전체.
   */
  public List<ContextRow> findContextAfter(UUID sessionId, Long uptoId) {
    var cond = HOME_MESSAGE.SESSION_ID.eq(sessionId);
    if (uptoId != null) cond = cond.and(HOME_MESSAGE.ID.gt(uptoId));
    // WP-55: 텍스트 전에 중단·오류로 끝났지만 메모리 결과 줄 때문에 저장된 빈 답(STOPPED·FAILED + 빈 본문)은 맥락에서 뺀다 — 빈 "AI:" 줄이
    // 실리거나, ai-agent 가 그 빈 답을 "마지막 AI 답" 으로 보아 앞선 미확인 승인 결과를 본 것으로 치지 않게. 채팅 이력·요약 입력이 모두
    // 이 조회를 거치므로 한 곳에서 거른다(COMPLETE 빈 답은 기존대로 둔다). 빈 답의 정의는 HomeChatTurn.persistPartial 참조.
    cond =
        cond.andNot(
            HOME_MESSAGE
                .ROLE
                .eq("ASSISTANT")
                .and(HOME_MESSAGE.CONTENT.eq(""))
                .and(HOME_MESSAGE.STATUS.ne("COMPLETE")));
    return dsl.select(
            HOME_MESSAGE.ID, HOME_MESSAGE.ROLE, HOME_MESSAGE.CONTENT, HOME_MESSAGE.QUERY_ORIGIN)
        .from(HOME_MESSAGE)
        .where(cond)
        // 경계 필터(ID > upto)와 같은 기준인 id 순으로만 정렬한다 — created_at 은 트랜잭션 시작 시각이라 겹친 트랜잭션에서 id 와 순서가
        // 뒤바뀔 수 있고, 그러면 경계 앞뒤가 엇갈려 어떤 메시지는 요약에도 원문에도 실리지 않는다.
        .orderBy(HOME_MESSAGE.ID.asc())
        .fetch(r -> new ContextRow(r.value1(), r.value2(), r.value3(), r.value4()));
  }

  /** 채팅 맥락용 메시지 row(WP-232) — 맥락 구성에 필요한 필드만. */
  public record ContextRow(long id, String role, String content, String queryOrigin) {
    /** 출처 없음(WP-3249 이전 형태). */
    public ContextRow(long id, String role, String content) {
      this(id, role, content, null);
    }
  }

  /**
   * 메시지 단건 row.
   *
   * @param widgetsJson null 이거나 JSON 배열 문자열(위젯 스펙)
   * @param toolCallsJson null 이거나 JSON 배열 문자열(AI 도구 호출/위임 단계)
   * @param contentBlocksJson null 이거나 JSON 배열 문자열(표시 블록 순서, WP-158)
   * @param status 답변 종결 상태 — COMPLETE·STOPPED·FAILED(WP-190)
   * @param followupsJson null 이거나 JSON 문자열 배열(후속 질문, WP-139)
   */
  public record Row(
      long id,
      String role,
      String content,
      String widgetsJson,
      String toolCallsJson,
      String contentBlocksJson,
      String status,
      java.time.Instant createdAt,
      String followupsJson) {}
}
