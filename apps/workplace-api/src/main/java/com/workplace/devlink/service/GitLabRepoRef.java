package com.workplace.devlink.service;

import com.workplace.agentruntime.service.RepoHosts;
import java.util.Optional;

/**
 * 프로젝트에 연결된 저장소 주소를 GitLab API 호출에 쓰는 값으로 풀어 낸 결과(WP-2340).
 *
 * <p>지원하지 않는 것: 하위 경로에 설치한 GitLab(예: {@code https://host/gitlab/group/repo}). 저장소 주소만으로는 경로의 어디까지가
 * 설치 경로이고 어디부터 그룹인지 알 수 없어 기준 주소를 호스트까지만 잡는다 — 이런 설치는 API 가 404 를 주며, 동기화 오류 문구가 그 사실을 알린다.
 *
 * @param baseUrl API 호출 기준 주소(스킴+호스트[+http 포트]) — 예: {@code https://gl.example.com}
 * @param projectPath 그룹/하위그룹/저장소 경로(.git 제외) — 예: {@code team/sub/repo}
 * @param host 소문자 호스트 이름(포트 제외) — 토큰 조회 키
 */
public record GitLabRepoRef(String baseUrl, String projectPath, String host) {

  /**
   * 저장소 URL 을 해석한다. {@code https}·{@code http} 는 스킴과 포트를 유지하고, {@code ssh://}·{@code
   * git@host:path}(scp) 는 SSH 포트가 API 포트가 아니므로 {@code https://host} 로 바꾼다. 호스트 추출은 {@link
   * RepoHosts#hostOf} 를 쓴다.
   *
   * @return 해석 결과, 호스트·경로를 읽을 수 없으면 empty
   */
  public static Optional<GitLabRepoRef> parse(String repositoryUrl) {
    String host = RepoHosts.hostOf(repositoryUrl);
    if (host == null) return Optional.empty();
    String url = repositoryUrl.trim();
    String baseUrl;
    String rawPath;
    int scheme = url.indexOf("://");
    if (scheme < 0) {
      // scp 문법 git@host:owner/repo — 경로는 첫 ':' 뒤
      baseUrl = "https://" + host;
      rawPath = url.substring(url.indexOf(':') + 1);
    } else {
      String proto = url.substring(0, scheme).toLowerCase();
      String rest = url.substring(scheme + 3);
      int slash = rest.indexOf('/');
      if (slash < 0) return Optional.empty();
      String authority = rest.substring(0, slash);
      rawPath = rest.substring(slash + 1);
      // userinfo(user:pw@, oauth2:토큰@)는 먼저 떼어 낸다 — 포트 파싱을 흐리고 토큰이 baseUrl 로 새는 걸 막는다
      authority = authority.substring(authority.lastIndexOf('@') + 1);
      int colon = authority.lastIndexOf(':');
      String port = colon >= 0 ? authority.substring(colon + 1) : "";
      if (!port.matches("\\d*")) return Optional.empty();
      // http·https 는 포트를 유지하고, ssh 의 포트는 API 와 무관하므로 버리고 https 로 바꾼다
      String apiScheme = proto.equals("http") ? "http" : "https";
      boolean keepPort = !port.isEmpty() && !proto.equals("ssh");
      baseUrl = apiScheme + "://" + host + (keepPort ? ":" + port : "");
    }
    // 쿼리·프래그먼트 제거 → 앞뒤 슬래시 제거 → .git 접미사 제거
    int cut = rawPath.length();
    for (char c : new char[] {'?', '#'}) {
      int i = rawPath.indexOf(c);
      if (i >= 0 && i < cut) cut = i;
    }
    String path = rawPath.substring(0, cut).replaceAll("^/+|/+$", "");
    if (path.endsWith(".git")) path = path.substring(0, path.length() - 4);
    if (path.isEmpty()) return Optional.empty();
    return Optional.of(new GitLabRepoRef(baseUrl, path, host));
  }
}
