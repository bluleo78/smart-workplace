package com.workplace.drive.m365;

import com.workplace.drive.m365.dto.SharePointCopyStatusResponse;
import com.workplace.drive.m365.exception.SharePointEditException;
import com.workplace.global.exception.CodedException;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.outbound.GraphApiClient;
import java.util.LinkedHashMap;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/**
 * 접수한 복사의 결과 확인(WP-3357). 토큰에 담긴 확인 주소만 쓰고 Microsoft 토큰은 받지 않는다. 늦게 드러난 실패는 감사 FAILURE 로 남긴다 — 화면이
 * 확인을 그만두면 남지 않는다.
 */
@Service
@RequiredArgsConstructor
class SharePointCopyService {

  private final SharePointCopyTokens copyTokens;
  private final GraphApiClient graph;
  private final SharePointAudit audit;

  /** 복사 상태 — 확인 주소가 사라졌으면 404, 그 밖의 확인 실패는 5xx 로 나가 화면이 다시 묻는다. */
  SharePointCopyStatusResponse status(long userId, String token) {
    SharePointCopyTokens.Copy copy = copyTokens.decode(token, userId);
    GraphApiClient.CopyStatus status = monitor(copy.monitorUrl());
    return switch (status.state()) {
      case RUNNING -> SharePointCopyStatusResponse.of("IN_PROGRESS");
      case DONE -> SharePointCopyStatusResponse.of("COMPLETED");
      case FAILED -> failed(userId, copy, status.errorCode());
    };
  }

  /** 확인 주소에 묻고, 다시 물어도 같은 응답(408·429 를 뺀 4xx)은 만료로 바꾼다. */
  private GraphApiClient.CopyStatus monitor(String monitorUrl) {
    try {
      return graph.copyStatus(monitorUrl);
    } catch (GraphHttpException e) {
      // 인증 없는 주소라 401·403 은 주소가 낡은 것이다. 408·429 는 잠시 뒤 풀린다
      int status = e.status();
      if (status >= 400 && status < 500 && status != 408 && status != 429) {
        throw SharePointEditException.copyExpired();
      }
      throw e;
    }
  }

  /** 실패를 감사에 남기고 사유 코드·문구를 담아 돌려준다. */
  private SharePointCopyStatusResponse failed(
      long userId, SharePointCopyTokens.Copy copy, String graphCode) {
    RuntimeException reason = SharePointEditException.fromCopyFailure(graphCode);
    String code = ((CodedException) reason).errors().get("code");
    Map<String, Object> meta = new LinkedHashMap<>();
    meta.put("accountId", copy.accountId());
    meta.put("driveId", copy.driveId());
    meta.put("itemId", copy.itemId());
    meta.put("itemName", copy.itemName());
    meta.put("targetDriveId", copy.targetDriveId());
    meta.put("targetItemId", copy.targetItemId());
    audit.record(
        userId,
        SharePointEditService.ITEM_COPY,
        copy.driveId(),
        "SharePoint 복사 실패: " + copy.itemName(),
        code,
        meta);
    return new SharePointCopyStatusResponse("FAILED", code, reason.getMessage());
  }
}
