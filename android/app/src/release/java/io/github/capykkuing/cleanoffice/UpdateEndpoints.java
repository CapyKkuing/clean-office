package io.github.capykkuing.cleanoffice;

import android.content.Context;

/**
 * 릴리스 빌드: 업데이트 주소는 깃허브로 고정. 시험용 주소 바꾸기 코드는 이 빌드에 들어가지 않는다
 * (디버그 빌드는 src/debug 의 같은 이름 파일을 씀).
 */
final class UpdateEndpoints {
    private UpdateEndpoints() {}

    /** 시험 서버 주소: 릴리스 빌드에는 없음 (항상 null) */
    static String testOrigin(Context ctx) {
        return null;
    }

    static String apiUrl(Context ctx) {
        return UpdateUrls.API_LATEST;
    }

    static boolean isAllowedApi(Context ctx, String url) {
        return UpdateUrls.isAllowedApi(url);
    }

    static boolean isAllowedStart(Context ctx, String url) {
        return UpdateUrls.isAllowedStart(url);
    }

    static boolean isAllowedHop(Context ctx, String url) {
        return UpdateUrls.isAllowedHop(url);
    }
}
