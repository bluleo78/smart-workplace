package com.workplace.drive.m365;

import com.workplace.drive.m365.dto.PathSegment;
import com.workplace.drive.m365.dto.SharePointFolderResponse;
import com.workplace.drive.m365.dto.SharePointItem;
import com.workplace.drive.m365.dto.SharePointItemResponse;
import com.workplace.drive.m365.exception.M365NotConnectedException;
import com.workplace.drive.m365.exception.SharePointForbiddenException;
import com.workplace.drive.m365.exception.SharePointNotFoundException;
import com.workplace.mail.exception.EmailAccountNotFoundException;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSyncException;
import com.workplace.mail.exception.SharePointConsentRequiredException;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.outbound.GraphApiClient.GraphStream;
import com.workplace.mail.repository.EmailAccountRepository.GraphAccountRef;
import com.workplace.mail.service.SharePointTokenService;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.function.BiFunction;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;

/**
 * SharePoint 라이브러리의 폴더 목록·항목·내용을 호출자 본인의 위임 토큰으로 읽어 중계한다(WP-2991). 아무것도 저장하지 않으며 토큰·응답 본문은 로그에 남기지
 * 않는다(상태·코드만).
 *
 * <p>accountId 가 없으면 연결된 계정을 순서대로 시도해 처음 성공한 계정으로 응답하고, 있으면 그 계정(본인 소유가 아니면 404)만 쓴다.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class SharePointItemService {

  /** 항목 조회에 쓰는 Graph `$select` — 목록·단건·조상 조회가 같은 필드를 받는다. */
  private static final String SELECT =
      "id,name,folder,size,file,root,lastModifiedBy,lastModifiedDateTime,webUrl,parentReference";

  /** 한 쪽에 받을 항목 수. */
  private static final int PAGE_SIZE = 200;

  /** 조상 경로를 거슬러 오를 최대 단계. */
  private static final int MAX_DEPTH = 20;

  private final SharePointTokenService tokens;
  private final SharePointTokenCall tokenCall;
  private final GraphApiClient graph;

  /** 내용 응답 — 파일 이름(헤더용)과 열린 스트림. */
  public record ContentStream(String name, GraphStream stream) {}

  /** 폴더 목록 — itemId 가 없으면 라이브러리 루트. */
  public SharePointFolderResponse children(
      long userId, String driveId, String itemId, Long accountId) {
    return withAccount(userId, accountId, (token, id) -> loadChildren(token, id, driveId, itemId));
  }

  /** 폴더 메타·하위 항목(상한까지)·경로를 한 계정의 토큰으로 읽는다. */
  private SharePointFolderResponse loadChildren(
      String token, long accountId, String driveId, String itemId) {
    String base = itemPath(driveId, itemId);
    JsonNode folderNode = graph.get(token, base + "?$select=" + SELECT, JsonNode.class);
    SharePointItem folder = toItem(folderNode);
    // 하위 폴더는 추가 호출 없이 parentReference 의 드라이브 종류로 OneDrive 인지 안다
    String driveType = folderNode.path("parentReference").path("driveType").asString("");
    boolean oneDrive = isOneDrive(driveType);
    if (isRoot(folderNode)) {
      // 루트 항목의 이름은 Graph 가 "root" 로 주므로 라이브러리(드라이브) 이름으로 바꿔 보여 준다. 루트는 종류가 없을 수 있어 드라이브 메타도 본다
      DriveMeta drive = driveMeta(token, driveId, folder.name());
      folder = folder.withName(drive.name());
      oneDrive = oneDrive || drive.oneDrive();
    } else if (driveType.isEmpty() && parentId(folderNode).isEmpty()) {
      // 항목만 공유받은 폴더는 부모 참조와 함께 드라이브 종류도 빠질 수 있다 — 종류만 드라이브 메타로 확인한다
      oneDrive = driveMeta(token, driveId, folder.name()).oneDrive();
    }
    GraphPager.PagedValues page =
        GraphPager.collect(
            graph,
            token,
            base + "/children?$select=" + SELECT + "&$top=" + PAGE_SIZE,
            GraphPager.MAX_ITEMS);
    List<SharePointItem> items = page.values().stream().map(SharePointItemService::toItem).toList();
    return new SharePointFolderResponse(
        driveId,
        accountId,
        oneDrive,
        folder,
        path(token, driveId, folderNode),
        items,
        page.truncated());
  }

  /** 항목 한 개의 메타와 경로. */
  public SharePointItemResponse item(long userId, String driveId, String itemId, Long accountId) {
    return withAccount(
        userId,
        accountId,
        (token, id) -> {
          JsonNode node = graph.get(token, itemUrl(driveId, itemId), JsonNode.class);
          return new SharePointItemResponse(driveId, id, toItem(node), path(token, driveId, node));
        });
  }

  /**
   * 파일 내용을 연다. 이름은 응답 헤더에 필요하므로 내용 전에 항목 메타를 1회 조회한다. 스트림은 호출부가 닫는다.
   *
   * @param pdf true 면 Graph 의 PDF 변환({@code ?format=pdf})을 쓴다
   */
  public ContentStream content(
      long userId, String driveId, String itemId, Long accountId, boolean pdf) {
    return withAccount(
        userId,
        accountId,
        (token, id) -> {
          SharePointItem meta = toItem(graph.get(token, itemUrl(driveId, itemId), JsonNode.class));
          if (meta.folder()) {
            throw new SharePointNotFoundException();
          }
          String url = itemPath(driveId, itemId) + "/content" + (pdf ? "?format=pdf" : "");
          return new ContentStream(meta.name(), graph.openStream(token, url));
        });
  }

  // ───── 계정 선택 ─────

  /**
   * accountId 가 있으면 그 계정만, 없으면 계정을 순서대로 시도한다. 동의 없음·403·404 와 일시적 오류(Graph 5xx·429, 자격증명 복호화 실패, 동의
   * 외 AAD 오류)는 다음 계정으로 넘어가고, 모두 실패하면 403 이 있었으면 Forbidden, 동의 없음이 있었으면 동의 필요, 그 밖의 오류가 있었으면 마지막 오류,
   * 아니면 NotFound 를 던진다.
   */
  private <R> R withAccount(long userId, Long accountId, BiFunction<String, Long, R> action) {
    if (accountId != null) {
      // 본인 소유가 아니면 getAccessToken 이 EmailAccountNotFoundException(404)을 던진다
      return attempt(userId, accountId, action);
    }
    List<Long> candidates =
        tokens.listAccounts(userId).stream().map(GraphAccountRef::accountId).toList();
    if (candidates.isEmpty()) {
      throw new M365NotConnectedException();
    }
    SharePointConsentRequiredException consent = null;
    boolean forbidden = false;
    RuntimeException other = null;
    for (long id : candidates) {
      try {
        return attempt(userId, id, action);
      } catch (SharePointConsentRequiredException e) {
        consent = e;
      } catch (SharePointForbiddenException e) {
        forbidden = true;
      } catch (SharePointNotFoundException e) {
        // 다음 계정으로
      } catch (EmailAccountNotFoundException e) {
        // 목록 이후 삭제된 계정 — 건너뜀
      } catch (RuntimeException e) {
        // 한 계정의 일시 장애·자격증명 문제·예기치 못한 오류(파싱 등)로 다른 계정의 성공을 막지 않는다 — 기억해 두고 다음 계정으로
        log.warn(
            "SharePoint 계정 시도 실패, 다음 계정으로: accountId={}, type={}",
            id,
            e.getClass().getSimpleName());
        other = e;
      }
    }
    if (forbidden) {
      throw new SharePointForbiddenException();
    }
    if (consent != null) {
      // 다른 계정이 모두 NotFound 였어도 동의가 없던 계정이 있으면 동의를 안내한다
      throw consent;
    }
    if (other != null) {
      // 성공한 계정이 없고 일시 오류가 있었으면 NotFound 로 가리지 않고 그 오류를 드러낸다
      throw other;
    }
    throw new SharePointNotFoundException();
  }

  /** 한 계정으로 실행하고 Graph 오류를 API 오류로 바꾼다(401 재시도는 {@link SharePointTokenCall}). */
  private <R> R attempt(long userId, long accountId, BiFunction<String, Long, R> action) {
    try {
      return tokenCall.call(userId, accountId, token -> action.apply(token, accountId));
    } catch (GraphHttpException e) {
      log.warn("SharePoint 항목 조회 실패: accountId={}, status={}", accountId, e.status());
      throw mapGraph(e);
    }
  }

  /** Graph 상태 코드 → API 오류(401·403 은 Forbidden, 404 는 NotFound, 나머지는 그대로). 401 은 재시도 뒤에도 거부된 경우다. */
  private static RuntimeException mapGraph(GraphHttpException e) {
    if (e.status() == 401 || e.status() == 403) {
      return new SharePointForbiddenException();
    }
    if (e.status() == 404) {
      return new SharePointNotFoundException();
    }
    return e;
  }

  /** 드라이브 메타에서 쓰는 값 — 루트에 보일 이름과 OneDrive 여부. */
  private record DriveMeta(String name, boolean oneDrive) {}

  /**
   * 라이브러리(드라이브) 이름과 종류 — 못 읽으면(드라이브 메타 403·404·429·5xx·네트워크 오류) fallback 이름과 OneDrive 아님을 쓴다. 꾸밈용
   * 값이라 이 조회 하나로 루트 목록 전체를 실패시키지 않는다(WP-2991 리뷰 후속). 401 만은 {@link SharePointTokenCall} 이 다시 시도하게
   * 올린다.
   */
  private DriveMeta driveMeta(String token, String driveId, String fallback) {
    JsonNode d;
    try {
      d =
          graph.get(
              token,
              "/drives/" + GraphPager.enc(driveId) + "?$select=name,driveType",
              JsonNode.class);
    } catch (MailSyncException e) {
      if (SharePointTokenCall.isUnauthorized(e)) {
        throw e;
      }
      log.warn("SharePoint 드라이브 조회 실패, 기본 이름 사용: {}", SharePointTokenCall.describe(e));
      return new DriveMeta(fallback, false);
    }
    if (d == null) {
      return new DriveMeta(fallback, false);
    }
    String name = d.path("name").asString("");
    return new DriveMeta(
        name.isEmpty() ? fallback : name, isOneDrive(d.path("driveType").asString("")));
  }

  /**
   * Graph driveType 이 OneDrive 인지 — 회사·학교(business)와 개인(personal). SharePoint 는 documentLibrary.
   */
  private static boolean isOneDrive(String driveType) {
    return "business".equals(driveType) || "personal".equals(driveType);
  }

  // ───── Graph 변환 ─────

  /** 항목의 Graph 주소 — itemId 가 없으면 라이브러리 루트. 조회·올리기·정리가 같은 인코딩 규칙을 쓴다. */
  static String itemPath(String driveId, String itemId) {
    return "/drives/"
        + GraphPager.enc(driveId)
        + (itemId == null ? "/root" : "/items/" + GraphPager.enc(itemId));
  }

  static String itemUrl(String driveId, String itemId) {
    return itemPath(driveId, itemId) + "?$select=" + SELECT;
  }

  /**
   * 항목의 경로(루트 제외, 위에서 아래). Graph 의 parentReference.path 는 id 가 아니라 이름이라 {@code parentReference.id}
   * 로 조상을 한 단계씩 올라가 모은다(최대 {@value #MAX_DEPTH} 단계). 루트 항목 자체면 빈 목록.
   */
  private List<PathSegment> path(String token, String driveId, JsonNode node) {
    List<PathSegment> up = new ArrayList<>();
    JsonNode cur = node;
    for (int depth = 0; depth < MAX_DEPTH; depth++) {
      if (isRoot(cur)) {
        break;
      }
      up.add(new PathSegment(cur.path("id").asString(""), cur.path("name").asString("")));
      String parentId = parentId(cur);
      if (parentId.isEmpty()) {
        break;
      }
      try {
        cur = graph.get(token, itemUrl(driveId, parentId), JsonNode.class);
      } catch (GraphHttpException e) {
        if (e.status() == 403 || e.status() == 404) {
          // 조상을 볼 권한이 없거나 사라졌으면 닿은 데까지의 경로만 돌려준다(목록·항목 자체는 실패시키지 않는다)
          log.warn("SharePoint 조상 조회 불가, 부분 경로 사용: status={}", e.status());
          break;
        }
        throw e;
      }
    }
    Collections.reverse(up);
    return up;
  }

  /**
   * 라이브러리 루트인지 — root 패싯으로만 본다. 항목만 공유받은 폴더는 부모 id 가 없을 수 있어, 부모 참조가 없다고 루트로 보면 그 폴더의 경로가 비어 이동·복사
   * 창이 라이브러리 맨 위에서 열린다.
   */
  private static boolean isRoot(JsonNode n) {
    return n.has("root");
  }

  /** 부모 폴더의 id — 없으면 빈 문자열(루트이거나 항목만 공유받은 것). */
  private static String parentId(JsonNode n) {
    return n.path("parentReference").path("id").asString("");
  }

  /** Graph driveItem → DTO. 업로드 결과({@link SharePointUploadService})도 같은 모양으로 바꾼다. */
  static SharePointItem toItem(JsonNode n) {
    boolean folder = n.has("folder");
    OffsetDateTime modified = parseDate(n.path("lastModifiedDateTime").asString(""));
    return new SharePointItem(
        n.path("id").asString(""),
        n.path("name").asString(""),
        folder,
        folder && n.path("folder").has("childCount")
            ? n.path("folder").path("childCount").asInt(0)
            : null,
        n.has("size") ? n.path("size").asLong(0) : null,
        n.path("file").has("mimeType") ? n.path("file").path("mimeType").asString("") : null,
        n.path("lastModifiedBy").path("user").has("displayName")
            ? n.path("lastModifiedBy").path("user").path("displayName").asString("")
            : null,
        modified,
        n.path("webUrl").asString(null));
  }

  /** 수정 시각 파싱 — 비었거나 형식이 틀리면 null(한 항목의 이상한 날짜가 목록 전체를 깨지 않게). */
  private static OffsetDateTime parseDate(String s) {
    if (s.isEmpty()) {
      return null;
    }
    try {
      return OffsetDateTime.parse(s);
    } catch (java.time.format.DateTimeParseException e) {
      return null;
    }
  }
}
