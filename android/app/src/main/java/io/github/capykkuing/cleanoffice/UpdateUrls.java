package io.github.capykkuing.cleanoffice;

import java.net.URI;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * 앱 안 업데이트가 접속해도 되는 주소 검사 (안드로이드 API 없이 순수 자바라 단위 테스트 가능).
 * network_security_config 가 PC 연결 때문에 평문(http)을 전체 허용하므로, 업데이트 코드는 여기서 직접 https·호스트를 검사한다.
 */
final class UpdateUrls {
    private UpdateUrls() {}

    static final String REPO_PATH = "/CapyKkuing/clean-office";
    static final String API_LATEST = "https://api.github.com/repos" + REPO_PATH + "/releases/latest";
    static final String RELEASES_PAGE = "https://github.com" + REPO_PATH + "/releases/latest";
    static final String DOWNLOAD_PATH = REPO_PATH + "/releases/download/";

    // 깃허브가 릴리스 파일을 실제로 내려주는 곳 (github.com 의 302 리디렉션 목적지).
    // 2026-12-04 확인: release-assets.githubusercontent.com. objects.githubusercontent.com 은 깃허브가 예전에 쓰던 곳.
    // 끝 글자 비교(*.githubusercontent.com)는 하지 않고 정확한 이름만 허용.
    static final Set<String> ASSET_HOSTS = new HashSet<>(Arrays.asList(
        "release-assets.githubusercontent.com",
        "objects.githubusercontent.com"));

    private static URI parse(String url) {
        if (url == null || url.length() > 4096) return null;
        try {
            URI u = new URI(url);
            if (!u.isAbsolute() || u.isOpaque() || u.getHost() == null) return null;
            return u;
        } catch (Exception e) {
            return null;
        }
    }

    private static boolean httpsOn(URI u, String host) {
        return "https".equals(u.getScheme())
            && host.equals(u.getHost().toLowerCase(Locale.ROOT))
            && (u.getPort() == -1 || u.getPort() == 443)
            && u.getRawUserInfo() == null;
    }

    /** 처음 내려받기 시작 주소: https://github.com/CapyKkuing/clean-office/releases/download/<태그>/<이름>.apk */
    static boolean isAllowedStart(String url) {
        URI u = parse(url);
        if (u == null || !httpsOn(u, "github.com")) return false;
        if (u.getRawQuery() != null || u.getRawFragment() != null) return false;
        String p = u.getRawPath();
        if (p == null || !p.startsWith(DOWNLOAD_PATH)) return false;
        String rest = p.substring(DOWNLOAD_PATH.length());
        // <태그>/<파일>.apk 두 칸만, 점점(..)·인코딩된 글자 없음
        return rest.matches("v\\d{1,6}\\.\\d{1,6}\\.\\d{1,6}/[A-Za-z0-9._-]+\\.apk") && !rest.contains("..");
    }

    /** 리디렉션으로 넘어가는 주소: 시작 주소 규칙 또는 깃허브 파일 호스트(https)만 */
    static boolean isAllowedHop(String url) {
        if (isAllowedStart(url)) return true;
        URI u = parse(url);
        if (u == null) return false;
        String host = u.getHost().toLowerCase(Locale.ROOT);
        return ASSET_HOSTS.contains(host) && httpsOn(u, host);
    }

    /** 버전 확인 주소는 이것 하나 */
    static boolean isAllowedApi(String url) {
        return API_LATEST.equals(url);
    }
}
