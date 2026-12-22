package com.workplace.approval.service;

import com.workplace.approval.dto.ApprovalSetting;
import com.workplace.approval.dto.ApprovalSettingRequest;
import com.workplace.approval.repository.ApprovalSettingRepository;
import java.time.ZoneId;
import java.util.Locale;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 결재 회사 설정(문서 번호 접두)과 문서 번호 발급(WP-3190). */
@Service
@RequiredArgsConstructor
public class ApprovalSettingService {

  /** 상신 연도 기준 시간대 — 회사 시간대 도우미가 따로 없어 서울로 고정한다. */
  public static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");

  /** slug 도 설정값도 없을 때의 접두. */
  static final String FALLBACK_PREFIX = "DOC";

  /** 접두 모양 — 영문·숫자·한글·하이픈 1~20자. */
  private static final Pattern PREFIX = Pattern.compile("^[A-Za-z0-9가-힣-]{1,20}$");

  private final ApprovalSettingRepository repository;

  /** 현재 설정(관리자 화면용). */
  @Transactional(readOnly = true)
  public ApprovalSetting get() {
    return new ApprovalSetting(repository.findDocPrefix().orElse(null), effectivePrefix());
  }

  /**
   * 접두를 바꾼다. 빈 값·null 은 설정을 지워 기본 접두로 되돌린다.
   *
   * @throws IllegalArgumentException 모양이 맞지 않음(400)
   */
  @Transactional
  public ApprovalSetting update(long actorId, ApprovalSettingRequest req) {
    String raw = req == null ? null : req.docPrefix();
    String prefix = raw == null || raw.isEmpty() ? null : raw;
    if (prefix != null && !PREFIX.matcher(prefix).matches()) {
      throw new IllegalArgumentException("문서 번호 접두는 영문·숫자·한글·하이픈 1~20자여야 합니다");
    }
    repository.upsertDocPrefix(actorId, prefix);
    return get();
  }

  /** 실제로 쓰는 접두 — 설정값, 없으면 회사 slug 대문자, slug 도 없으면 DOC. */
  @Transactional(readOnly = true)
  public String effectivePrefix() {
    return repository
        .findDocPrefix()
        .or(
            () ->
                repository
                    .findTenantSlug()
                    .filter(s -> !s.isBlank())
                    .map(s -> s.toUpperCase(Locale.ROOT)))
        .orElse(FALLBACK_PREFIX);
  }

  /**
   * 다음 문서 번호 `<접두>-<연도>-<순번>` 을 내준다. 순번은 연도별로 1 부터 0 채움 없이 늘고, 새해 첫 상신이 1 이다. 상신 트랜잭션 안에서 불러야 상신이
   * 실패할 때 번호도 함께 되돌아간다.
   */
  @Transactional
  public String nextDocNumber(int year) {
    return effectivePrefix() + "-" + year + "-" + repository.allocate(year);
  }
}
