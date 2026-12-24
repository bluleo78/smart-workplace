package com.workplace.drive.m365;

import com.workplace.drive.m365.dto.SharePointFolderCreateRequest;
import com.workplace.drive.m365.dto.SharePointItem;
import com.workplace.drive.m365.dto.SharePointRenameRequest;
import com.workplace.drive.m365.exception.SharePointEditException;
import com.workplace.drive.m365.exception.SharePointUploadException;
import com.workplace.global.util.UnicodeNames;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.SharePointWriteConsentRequiredException;
import com.workplace.mail.outbound.GraphApiClient;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.Function;
import java.util.function.Supplier;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;

/**
 * SharePoint 라이브러리 정리 — 새 폴더·이름 변경·삭제(WP-3356). 요청에 적힌 계정의 위임 쓰기 토큰으로만 하고 다른 계정으로 넘어가지 않는다. Graph
 * 호출은 DB 트랜잭션 밖에서 하고 감사만 짧은 트랜잭션으로 남긴다.
 */
@Service
@RequiredArgsConstructor
class SharePointEditService {

  private static final String FOLDER_CREATE = "SHAREPOINT_FOLDER_CREATE";
  private static final String ITEM_RENAME = "SHAREPOINT_ITEM_RENAME";
  private static final String ITEM_DELETE = "SHAREPOINT_ITEM_DELETE";

  private final SharePointTokenCall tokenCall;
  private final GraphApiClient graph;
  private final SharePointAudit audit;

  /** 새 폴더 — itemId 가 없으면 라이브러리 루트. 같은 이름이 있으면 409. */
  SharePointItem create(long userId, String driveId, SharePointFolderCreateRequest req) {
    String name = UnicodeNames.toNfc(req.name());
    Map<String, Object> meta = meta(req.accountId(), driveId);
    meta.put("parentItemId", req.itemId());
    meta.put("itemName", name);
    return audited(
        userId,
        FOLDER_CREATE,
        driveId,
        "SharePoint 폴더 만들기",
        meta,
        () -> {
          requireValidName(name);
          String path = SharePointItemService.itemPath(driveId, req.itemId()) + "/children";
          SharePointItem created =
              SharePointItemService.toItem(
                  write(
                      userId,
                      req.accountId(),
                      true,
                      token -> graph.createFolder(token, path, name)));
          meta.put("itemId", created.id());
          meta.put("itemName", created.name());
          return created;
        });
  }

  /** 이름 변경 — 라이브러리 루트는 거절한다. */
  SharePointItem rename(long userId, String driveId, String itemId, SharePointRenameRequest req) {
    String name = UnicodeNames.toNfc(req.name());
    Map<String, Object> meta = meta(req.accountId(), driveId);
    meta.put("itemId", itemId);
    meta.put("newName", name);
    return audited(
        userId,
        ITEM_RENAME,
        driveId,
        "SharePoint 이름 변경",
        meta,
        () -> {
          requireValidName(name);
          // 사전 조회 오류는 이름 문제가 아니라 naming=false 로 두고, 이름을 보내는 PATCH 의 오류만 따로 바꾼다
          return SharePointItemService.toItem(
              write(
                  userId,
                  req.accountId(),
                  false,
                  token -> {
                    requireNotRoot(token, driveId, itemId, meta);
                    return patchName(token, SharePointItemService.itemPath(driveId, itemId), name);
                  }));
        });
  }

  /** 삭제(Microsoft 휴지통) — 라이브러리 루트는 거절한다. */
  void delete(long userId, String driveId, String itemId, long accountId) {
    Map<String, Object> meta = meta(accountId, driveId);
    meta.put("itemId", itemId);
    audited(
        userId,
        ITEM_DELETE,
        driveId,
        "SharePoint 항목 삭제",
        meta,
        () ->
            write(
                userId,
                accountId,
                false,
                token -> {
                  requireNotRoot(token, driveId, itemId, meta);
                  graph.deleteItem(token, SharePointItemService.itemPath(driveId, itemId));
                  return null;
                }));
  }

  /**
   * 이름 변경 PATCH — 오류를 이름을 보낸 호출로 바꾼다(이름 겹침·400). 401 만은 {@link SharePointTokenCall} 이 다시 시도하게 그대로
   * 올린다.
   */
  private JsonNode patchName(String token, String path, String name) {
    try {
      return graph.renameItem(token, path, name);
    } catch (GraphHttpException e) {
      if (e.status() == 401) {
        throw e;
      }
      throw SharePointEditException.fromGraph(e, true);
    }
  }

  /**
   * 쓰기 전에 항목을 읽는다 — 라이브러리 루트(id 든 {@code root} 별칭이든)면 거절하고, 감사에 남길 이름을 담는다. 쓰기와 같은 토큰을 써 401 재시도도
   * 함께 탄다.
   */
  private void requireNotRoot(
      String token, String driveId, String itemId, Map<String, Object> meta) {
    JsonNode node = graph.getItem(token, SharePointItemService.itemUrl(driveId, itemId));
    meta.put("itemName", node.path("name").asString(""));
    // 부모 id 가 없는 것만으로는 루트로 보지 않는다 — 항목만 공유받으면 Graph 가 부모 id 를 빼고 줄 수 있다
    if (node.has("root")) {
      throw SharePointEditException.forbidden();
    }
  }

  /** 쓰기 토큰으로 Graph 를 부르고(401 한 번 재시도) 오류를 정리 API 오류로 바꾼다. */
  private <T> T write(long userId, long accountId, boolean naming, Function<String, T> action) {
    try {
      return tokenCall.callWrite(userId, accountId, action);
    } catch (GraphHttpException e) {
      throw SharePointEditException.fromGraph(e, naming);
    }
  }

  private static void requireValidName(String name) {
    if (!SharePointFileNames.isValid(name)) {
      throw SharePointUploadException.invalidName();
    }
  }

  private static Map<String, Object> meta(long accountId, String driveId) {
    Map<String, Object> meta = new LinkedHashMap<>();
    meta.put("accountId", accountId);
    meta.put("driveId", driveId);
    return meta;
  }

  /**
   * 성공은 SUCCESS, 표의 거절은 FAILURE 로 남긴다. 404·5xx 등은 남기지 않는다(업로드와 같은 범위).
   *
   * @param meta 실행 중에 채워지는 메타데이터 — 끝난 시점의 값을 남긴다
   */
  private <T> T audited(
      long userId,
      String action,
      String driveId,
      String label,
      Map<String, Object> meta,
      Supplier<T> work) {
    T result;
    try {
      result = work.get();
    } catch (SharePointEditException
        | SharePointUploadException
        | SharePointWriteConsentRequiredException e) {
      String code = e.errors().get("code");
      audit.record(userId, action, driveId, label + " 실패: " + targetName(meta), code, meta);
      throw e;
    }
    audit.record(userId, action, driveId, label + ": " + targetName(meta), null, meta);
    return result;
  }

  /** 설명에 적을 대상 — 이름을 모르면(항목을 못 읽음) id. */
  private static Object targetName(Map<String, Object> meta) {
    return meta.getOrDefault("itemName", meta.get("itemId"));
  }
}
