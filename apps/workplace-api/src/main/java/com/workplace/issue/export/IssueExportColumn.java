package com.workplace.issue.export;

import com.workplace.issue.dto.IssueResponse;
import java.util.function.Function;

/** 내보내기 한 열 — 머리글과 이슈 한 건에서 셀 문자열을 뽑는 함수. 값은 항상 문자열(없으면 빈 문자열)이라 CSV·xlsx 가 같은 표기를 쓴다. */
public record IssueExportColumn(String header, Function<IssueResponse, String> value) {}
