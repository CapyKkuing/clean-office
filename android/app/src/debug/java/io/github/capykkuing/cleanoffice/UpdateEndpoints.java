package io.github.capykkuing.cleanoffice;

import android.content.Context;
import java.io.File;
import java.net.URI;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;

/**
 * 디버그 빌드 전용: 시험 서버로 업데이트를 흉내 낼 수 있게 주소를 바꿀 수 있다.
 * 앱 내부 폴더의 update-test-base.txt 에 "http://10.0.2.2:8787" 같은 주소 한 줄이 있으면
 *   버전 확인: <주소>/repos/CapyKkuing/clean-office/releases/latest
 *   내려받기: 그 주소(같은 scheme·host·port)에서 오는 파일도 허용
 * 이 파일은 `adb shell run-as <패키지>` 로만 쓸 수 있고, run-as 는 디버그(debuggable) 앱에서만 동작.
 * 릴리스 빌드에는 src/release 의 고정 주소 판이 들어가므로 이 코드는 없다.
 */
final class UpdateEndpoints {
    private UpdateEndpoints() {}

    private static String testBase(Context ctx) {
        try {
            File f = new File(ctx.getFilesDir(), "update-test-base.txt");
            if (!f.isFile() || f.length() > 200) return null;
            byte[] buf = new byte[(int) f.length()];
            int n = 0;
            try (FileInputStream in = new FileInputStream(f)) {
                int r;
                while (n < buf.length && (r = in.read(buf, n, buf.length - n)) > 0) n += r;
            }
            String s = new String(buf, 0, n, StandardCharsets.UTF_8).trim();
            URI u = new URI(s);
            if (u.getHost() == null || !("http".equals(u.getScheme()) || "https".equals(u.getScheme()))) return null;
            return u.getScheme() + "://" + u.getHost() + (u.getPort() == -1 ? "" : ":" + u.getPort());
        } catch (Exception e) {
            return null;
        }
    }

    private static boolean sameOrigin(String base, String url) {
        if (base == null || url == null) return false;
        try {
            URI u = new URI(url);
            String o = u.getScheme() + "://" + u.getHost() + (u.getPort() == -1 ? "" : ":" + u.getPort());
            return base.equals(o) && u.getRawUserInfo() == null;
        } catch (Exception e) {
            return false;
        }
    }

    /** 시험 서버 주소(scheme://host:port). 화면 쪽이 이 주소의 파일도 받도록 허용할 때 씀 */
    static String testOrigin(Context ctx) {
        return testBase(ctx);
    }

    static String apiUrl(Context ctx) {
        String b = testBase(ctx);
        return b == null ? UpdateUrls.API_LATEST : b + "/repos/CapyKkuing/clean-office/releases/latest";
    }

    static boolean isAllowedApi(Context ctx, String url) {
        return UpdateUrls.isAllowedApi(url) || url.equals(apiUrl(ctx));
    }

    static boolean isAllowedStart(Context ctx, String url) {
        return UpdateUrls.isAllowedStart(url) || sameOrigin(testBase(ctx), url);
    }

    static boolean isAllowedHop(Context ctx, String url) {
        return UpdateUrls.isAllowedHop(url) || sameOrigin(testBase(ctx), url);
    }
}
