package com.workplace.drive.m365;

import com.workplace.drive.m365.dto.SharePointCopyRequest;
import com.workplace.drive.m365.dto.SharePointFolderCreateRequest;
import com.workplace.drive.m365.dto.SharePointItem;
import com.workplace.drive.m365.dto.SharePointMoveRequest;
import com.workplace.drive.m365.dto.SharePointRenameRequest;
import com.workplace.drive.m365.exception.SharePointEditException;
import com.workplace.drive.m365.exception.SharePointEditException.Sent;
import com.workplace.drive.m365.exception.SharePointUploadException;
import com.workplace.global.util.UnicodeNames;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSyncException;
import com.workplace.mail.exception.SharePointWriteConsentRequiredException;
import com.workplace.mail.outbound.GraphApiClient;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.BiFunction;
import java.util.function.Function;
import java.util.function.Supplier;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;

/**
 * SharePoint 라이브러리 정리 — 새 폴더·이름 변경·삭제(WP-3356)·이동·복사(WP-3357). 요청에 적힌 계정의 위임 쓰기 토큰으로만 하고 다른 계정으로
 * 넘어가지 않는다. Graph 호출은 DB 트랜잭션 밖에서 하고 감사만 짧은 트랜잭션으로 남긴다.
 */
@Service
@RequiredArgsConstructor
class SharePointEditService {

  private static final String FOLDER_CREATE = "SHAREPOINT_FOLDER_CREATE";
  private static final String ITEM_RENAME = "SHAREPOINT_ITEM_RENAME";
  private static final String ITEM_DELETE = "SHAREPOINT_ITEM_DELETE";
  private static final String ITEM_MOVE = "SHAREPOINT_ITEM_MOVE";

  /** 접수는 여기서, 늦은 실패는 {@link SharePointCopyService} 가 같은 행위로 남긴다. */
  static final String ITEM_COPY = "SHAREPOINT_ITEM_COPY";

  /** 복사 결과를 확인할 수 있는 시간. */
  private static final int COPY_TOKEN_HOURS = 2;

  /** 감사에만 남기는 코드 — 쓰기 요청은 보냈는데 Microsoft 에서 됐는지 모른다. 응답에는 싣지 않는다. */
  private static final String OUTCOME_UNKNOWN = "SHAREPOINT_OUTCOME_UNKNOWN";

  private final SharePointTokenCall tokenCall;
  private final GraphApiClient graph;
  private final SharePointAudit audit;
  private final SharePointCopyTokens copyTokens;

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
                      Sent.NAME,
                      token -> sent(Sent.NAME, () -> graph.createFolder(token, path, name))));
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
          // 사전 조회 오류는 이름 문제가 아니라 OTHER 로 두고, 이름을 보내는 PATCH 의 오류만 따로 바꾼다
          return SharePointItemService.toItem(
              write(
                  userId,
                  req.accountId(),
                  Sent.OTHER,
                  token -> {
                    requireNotRoot(token, driveId, itemId, meta);
                    String path = SharePointItemService.itemPath(driveId, itemId);
                    return mutate(Sent.NAME, () -> graph.renameItem(token, path, name));
                  }));
        });
  }

  /** 이동 — 같은 라이브러리 안에서만. targetItemId 가 없으면 라이브러리 루트, 같은 이름이 있으면 409. */
  SharePointItem move(long userId, String driveId, String itemId, SharePointMoveRequest req) {
    String path = SharePointItemService.itemPath(driveId, itemId);
    return place(
            userId,
            req.accountId(),
            ITEM_MOVE,
            "SharePoint 이동",
            driveId,
            itemId,
            driveId,
            req.targetItemId(),
            meta(req.accountId(), driveId),
            (token, target) ->
                SharePointItemService.toItem(
                    mutate(Sent.PLACE, () -> graph.moveItem(token, path, target))))
        .result();
  }

  /** 복사 접수 — 다른 라이브러리·OneDrive 로도 된다. 결과를 확인할 토큰을 돌려준다. */
  String copy(long userId, String driveId, String itemId, SharePointCopyRequest req) {
    String path = SharePointItemService.itemPath(driveId, itemId);
    Map<String, Object> meta = meta(req.accountId(), driveId);
    meta.put("targetDriveId", req.targetDriveId());
    Placed<GraphApiClient.CopyMonitor> accepted =
        place(
            userId,
            req.accountId(),
            ITEM_COPY,
            "SharePoint 복사",
            driveId,
            itemId,
            req.targetDriveId(),
            req.targetItemId(),
            meta,
            (token, target) ->
                mutate(Sent.PLACE, () -> graph.copyItem(token, path, req.targetDriveId(), target)));
    // 토큰 만들기는 감사 밖 — 여기서 실패해도 접수된 복사의 SUCCESS 기록은 남는다
    return copyTokens.encode(
        new SharePointCopyTokens.Copy(
            userId,
            req.accountId(),
            driveId,
            itemId,
            accepted.itemName(),
            req.targetDriveId(),
            accepted.targetFolderId(),
            accepted.result().url(),
            OffsetDateTime.now().plusHours(COPY_TOKEN_HOURS)));
  }

  /** 이동·복사가 끝난 모습 — 원본 이름, 옮길 곳의 실제 폴더 id, 요청 결과. */
  private record Placed<T>(String itemName, String targetFolderId, T result) {}

  /**
   * 이동·복사의 공통 흐름 — 원본 읽기 → 옮길 곳 읽기 → 감사 메타 → 요청.
   *
   * @param meta 계정·라이브러리 등 앞서 담은 감사 메타 — 항목·대상·이름을 여기에 채운다
   * @param request 쓰기 토큰과 옮길 곳의 실제 폴더 id 로 보내는 요청
   */
  private <T> Placed<T> place(
      long userId,
      long accountId,
      String action,
      String label,
      String driveId,
      String itemId,
      String targetDriveId,
      String targetItemId,
      Map<String, Object> meta,
      BiFunction<String, String, T> request) {
    meta.put("itemId", itemId);
    // 옮길 곳을 읽기 전에 실패해도 요청받은 값은 감사에 남는다
    meta.put("targetItemId", targetItemId);
    return audited(
        userId,
        action,
        driveId,
        label,
        meta,
        () ->
            write(
                userId,
                accountId,
                Sent.OTHER,
                token -> {
                  String name = requireNotRoot(token, driveId, itemId, meta);
                  String target = targetFolderId(token, targetDriveId, targetItemId);
                  meta.put("targetItemId", target);
                  return new Placed<>(name, target, request.apply(token, target));
                }));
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
                Sent.OTHER,
                token -> {
                  requireNotRoot(token, driveId, itemId, meta);
                  return sent(
                      Sent.OTHER,
                      () -> {
                        graph.deleteItem(token, SharePointItemService.itemPath(driveId, itemId));
                        return null;
                      });
                }));
  }

  /**
   * 이름·위치를 보내는 요청(이름 변경·이동·복사) — 오류를 보낸 요청의 종류대로 바꾼다(이름 겹침·400). 401 만은 {@link SharePointTokenCall}
   * 이 다시 시도하게 그대로 올린다.
   */
  private <T> T mutate(Sent kind, Supplier<T> request) {
    try {
      return sent(kind, request);
    } catch (GraphHttpException e) {
      if (e.status() == 401) {
        throw e;
      }
      throw SharePointEditException.fromGraph(e, kind);
    }
  }

  /**
   * 쓰기 전에 항목을 읽는다 — 라이브러리 루트(id 든 {@code root} 별칭이든)면 거절하고, 감사에 남길 이름을 담아 돌려준다. 쓰기와 같은 토큰을 써 401
   * 재시도도 함께 탄다.
   */
  private String requireNotRoot(
      String token, String driveId, String itemId, Map<String, Object> meta) {
    JsonNode node = graph.getItem(token, SharePointItemService.itemUrl(driveId, itemId));
    String name = node.path("name").asString("");
    meta.put("itemName", name);
    // 부모 id 가 없는 것만으로는 루트로 보지 않는다 — 항목만 공유받으면 Graph 가 부모 id 를 빼고 줄 수 있다
    if (node.has("root")) {
      throw SharePointEditException.forbidden();
    }
    return name;
  }

  /**
   * 옮길 곳을 읽어 실제 폴더 id 를 돌려준다 — targetItemId 가 없으면 라이브러리 루트이며, Graph 의 위치 참조는 {@code root} 별칭이 아니라
   * id 를 받는다. 폴더도 루트도 아니면 거절한다.
   */
  private String targetFolderId(String token, String driveId, String targetItemId) {
    JsonNode node = graph.getItem(token, SharePointItemService.itemUrl(driveId, targetItemId));
    if (!node.has("folder") && !node.has("root")) {
      throw SharePointEditException.invalidTarget();
    }
    return node.path("id").asString("");
  }

  /**
   * 쓰기 요청 하나를 보낸다. 결과를 모르는 실패(시간 초과·연결 끊김·읽지 못한 응답·이유를 모르는 5xx)는 이미 됐을 수 있어 {@link OutcomeUnknown}
   * 으로 싸서 올린다. 쓰기 호출만 감싸므로 토큰 발급·사전 조회의 실패는 섞이지 않는다.
   *
   * @param kind 요청의 종류 — 이 요청의 오류를 {@code fromGraph} 로 바꿀 때 쓰는 값과 같아야 한다
   */
  private static <T> T sent(Sent kind, Supplier<T> request) {
    try {
      return request.get();
    } catch (GraphHttpException e) {
      // 공간 부족(507)처럼 정리 API 오류로 바뀌는 5xx 는 이유를 아는 거절이다
      if (e.status() >= 500 && SharePointEditException.fromGraph(e, kind) == e) {
        throw new OutcomeUnknown(e);
      }
      throw e;
    } catch (MailSyncException e) {
      throw new OutcomeUnknown(e);
    }
  }

  /** 결과를 모르는 실패의 표지 — {@link #audited} 가 감사를 남기고 원래 예외로 되돌린다. */
  private static final class OutcomeUnknown extends RuntimeException {
    private final MailSyncException failure;

    OutcomeUnknown(MailSyncException failure) {
      super(failure);
      this.failure = failure;
    }
  }

  /** 쓰기 토큰으로 Graph 를 부르고(401 한 번 재시도) 오류를 정리 API 오류로 바꾼다. */
  private <T> T write(long userId, long accountId, Sent kind, Function<String, T> action) {
    try {
      return tokenCall.callWrite(userId, accountId, action);
    } catch (GraphHttpException e) {
      throw SharePointEditException.fromGraph(e, kind);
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
   * 성공은 SUCCESS, 표의 거절은 FAILURE 로 남긴다. 쓰기를 보낸 뒤 결과를 모르는 실패도 이미 됐을 수 있어 FAILURE 로 남긴다. 그 밖의 404·쓰기 전
   * 조회 실패 등은 남기지 않는다.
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
    } catch (OutcomeUnknown e) {
      String description = label + " 결과를 모름: " + targetName(meta);
      audit.record(userId, action, driveId, description, OUTCOME_UNKNOWN, meta);
      throw e.failure;
    }
    audit.record(userId, action, driveId, label + ": " + targetName(meta), null, meta);
    return result;
  }

  /** 설명에 적을 대상 — 이름을 모르면(항목을 못 읽음) id. */
  private static Object targetName(Map<String, Object> meta) {
    return meta.getOrDefault("itemName", meta.get("itemId"));
  }
}
