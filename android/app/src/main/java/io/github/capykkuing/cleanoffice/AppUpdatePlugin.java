package io.github.capykkuing.cleanoffice;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.net.Uri;
import android.os.Build;
import android.os.StatFs;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 앱 안 업데이트: 깃허브 릴리스에서 새 APK 를 받아 PackageInstaller 세션 하나로 설치한다.
 *
 * 무엇이 보안 경계인가:
 *  - 진짜 경계는 안드로이드의 규칙 "이미 설치된 앱은 같은 서명 키로 만든 APK 로만 업데이트된다".
 *    다른 키로 서명된 파일은 시스템이 설치를 거부한다(STATUS_FAILURE_CONFLICT).
 *  - 여기서 하는 주소 검사(https·깃허브만), 크기·sha256 비교, 꾸러미 이름·버전·서명 미리 확인은
 *    "엉뚱한 곳에서 받거나 내려받다 손상된 파일"을 일찍 걸러 쉬운 안내를 하기 위한 손상·실수 검사다.
 *    sha256 은 같은 깃허브 API 응답에서 오므로, 깃허브 자체가 바뀐 경우를 막아 주지는 않는다.
 *
 * 깃허브에 보내는 것: 버전 확인 GET 1번(앱 켤 때 하루 최대 1번 + 사용자가 누를 때)과, 사용자가 '업데이트'를 누를 때의 파일 내려받기뿐.
 * 기기 식별자·통계는 보내지 않는다. 기본 User-Agent(기기 모델·빌드 번호가 들어감) 대신 고정 문자열을 쓴다.
 * 깃허브는 접속한 IP 주소를 보게 된다.
 */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {

    static final String USER_AGENT = "CleanOffice-Updater";
    private static final int MAX_HOPS = 5;
    private static final long MAX_APK_BYTES = 200L * 1024 * 1024;
    private static final int MAX_API_BYTES = 512 * 1024;
    private static final int TIMEOUT_MS = 15000;

    // 화면(Activity)이 다시 만들어져도 진행 중인 작업을 잃지 않게 프로세스 단위로 보관
    private static volatile AppUpdatePlugin instance;
    private static final AtomicBoolean working = new AtomicBoolean(false);
    private static volatile boolean cancelled = false;
    private static volatile File staged;
    private static volatile boolean cleanedThisProcess = false;

    private static class UpdateError extends Exception {
        final String code;

        UpdateError(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    @Override
    public void load() {
        instance = this;
        // 앱이 (업데이트·강제 종료 등으로) 새로 켜졌을 때 한 번만: 남은 임시 파일·중단된 설치 세션 정리
        if (!cleanedThisProcess) {
            cleanedThisProcess = true;
            new Thread(this::cleanupLeftovers, "update-cleanup").start();
        }
    }

    // ---------- 앱 정보 ----------
    @PluginMethod
    public void info(PluginCall call) {
        try {
            PackageInfo p = packageInfo(0);
            JSObject o = new JSObject();
            o.put("versionName", p.versionName);
            o.put("versionCode", versionCode(p));
            o.put("sdk", Build.VERSION.SDK_INT);
            o.put("canInstall", canInstall());
            o.put("staged", staged != null && staged.isFile());
            call.resolve(o);
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    // ---------- 버전 확인 (깃허브 API GET 1번) ----------
    // 실패해도 reject 하지 않고 status 0 으로 돌려줌 (화면 쪽은 조용히 넘어감)
    @PluginMethod
    public void fetchLatest(PluginCall call) {
        new Thread(() -> {
            JSObject o = new JSObject();
            HttpURLConnection c = null;
            try {
                String url = UpdateEndpoints.apiUrl(getContext());
                if (!UpdateEndpoints.isAllowedApi(getContext(), url)) throw new UpdateError("URL_BLOCKED", "허용되지 않은 주소");
                c = open(url);
                c.setRequestProperty("Accept", "application/vnd.github+json");
                int code = c.getResponseCode();
                o.put("status", code);
                // 디버그 빌드에서 시험 서버를 쓸 때만 값이 있음 (릴리스 판 UpdateEndpoints 는 항상 null)
                String testOrigin = UpdateEndpoints.testOrigin(getContext());
                if (testOrigin != null) o.put("testOrigin", testOrigin);
                if (code == 200) o.put("body", readLimited(c.getInputStream(), MAX_API_BYTES));
            } catch (Exception e) {
                o.put("status", 0);
            } finally {
                if (c != null) c.disconnect();
            }
            call.resolve(o);
        }, "update-check").start();
    }

    // ---------- 설치 허용 ----------
    @PluginMethod
    public void canInstall(PluginCall call) {
        JSObject o = new JSObject();
        o.put("canInstall", canInstall());
        call.resolve(o);
    }

    // 설치 허용 설정 화면을 열고, 돌아오면 다시 확인한 값을 돌려줌
    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        Intent i;
        if (Build.VERSION.SDK_INT >= 26) {
            i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
        } else {
            // 안드로이드 7.x: 앱별 허용이 없고 보안 설정의 '알 수 없는 출처' 하나
            i = new Intent(Settings.ACTION_SECURITY_SETTINGS);
        }
        try {
            startActivityForResult(call, i, "settingsResult");
        } catch (Exception e) {
            call.reject("설정 화면을 열 수 없습니다", "NO_SETTINGS");
        }
    }

    @ActivityCallback
    private void settingsResult(PluginCall call, ActivityResult result) {
        JSObject o = new JSObject();
        o.put("canInstall", canInstall());
        call.resolve(o);
    }

    // ---------- 내려받기 + 검사 ----------
    // url·size·sha256 은 화면 쪽이 깃허브 API 응답에서 꺼낸 값. 여기서 다시 검사함.
    @PluginMethod
    public void download(PluginCall call) {
        final String url = call.getString("url");
        // 숫자는 크기에 따라 Integer·Long 으로 올 수 있어 optLong 으로 받음
        final long size = call.getData().optLong("size", -1);
        final String sha = call.getString("sha256", "");
        if (url == null || sha == null || !sha.matches("[0-9a-f]{64}")) {
            call.reject("잘못된 요청", "INVALID");
            return;
        }
        if (size <= 0 || size > MAX_APK_BYTES) {
            call.reject("크기가 이상합니다", "INVALID");
            return;
        }
        if (!working.compareAndSet(false, true)) {
            call.reject("이미 업데이트 중", "BUSY");
            return;
        }
        cancelled = false;
        new Thread(() -> {
            try {
                call.resolve(doDownload(url, size, sha));
            } catch (UpdateError e) {
                call.reject(e.getMessage(), e.code);
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()), isNoSpace(e) ? "STORAGE" : "NETWORK");
            } finally {
                working.set(false);
            }
        }, "update-download").start();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        cancelled = true;
        call.resolve();
    }

    // 받은 파일 버리기 (사용자가 설치를 그만둠)
    @PluginMethod
    public void discard(PluginCall call) {
        cancelled = true;
        File f = staged;
        staged = null;
        if (f != null) f.delete();
        call.resolve();
    }

    private JSObject doDownload(String url, long size, String sha) throws Exception {
        Context ctx = getContext();
        File dir = updateDir();
        deleteDir(dir);
        staged = null;
        if (!dir.mkdirs() && !dir.isDirectory()) throw new UpdateError("STORAGE", "임시 폴더를 만들 수 없습니다");
        // 받은 파일 + 설치 세션 사본 + 여유
        if (new StatFs(dir.getPath()).getAvailableBytes() < size * 2 + 20L * 1024 * 1024) throw new UpdateError("STORAGE", "저장 공간 부족");
        File out = new File(dir, "update.apk");

        HttpURLConnection c = null;
        try {
            String cur = url;
            for (int hop = 0; ; hop++) {
                boolean ok = hop == 0 ? UpdateEndpoints.isAllowedStart(ctx, cur) : UpdateEndpoints.isAllowedHop(ctx, cur);
                if (!ok || hop > MAX_HOPS) throw new UpdateError("URL_BLOCKED", "허용되지 않은 주소");
                c = open(cur);
                int code = c.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String loc = c.getHeaderField("Location");
                    c.disconnect();
                    c = null;
                    if (loc == null) throw new UpdateError("NETWORK", "리디렉션 주소 없음");
                    cur = new URI(cur).resolve(loc).toString();
                    continue;
                }
                if (code != 200) throw new UpdateError("NETWORK", "HTTP " + code);
                break;
            }
            long declared = c.getContentLengthLong();
            if (declared >= 0 && declared != size) throw new UpdateError("VERIFY_FAILED", "크기가 다릅니다");

            MessageDigest md = MessageDigest.getInstance("SHA-256");
            long total = 0;
            long lastEmit = 0;
            try (InputStream in = c.getInputStream(); FileOutputStream os = new FileOutputStream(out)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    if (cancelled) throw new UpdateError("CANCELLED", "취소됨");
                    total += n;
                    if (total > size) throw new UpdateError("VERIFY_FAILED", "크기가 다릅니다");
                    md.update(buf, 0, n);
                    os.write(buf, 0, n);
                    long now = System.currentTimeMillis();
                    if (now - lastEmit >= 300) {
                        lastEmit = now;
                        JSObject p = new JSObject();
                        p.put("received", total);
                        p.put("total", size);
                        notifyListeners("updateProgress", p);
                    }
                }
                os.getFD().sync();
            }
            if (cancelled) throw new UpdateError("CANCELLED", "취소됨");
            if (total != size) throw new UpdateError("VERIFY_FAILED", "크기가 다릅니다");
            if (!hex(md.digest()).equals(sha)) throw new UpdateError("VERIFY_FAILED", "sha256 이 다릅니다");

            // 설치 전 미리 확인: 우리 앱인지, 더 새 버전인지, 같은 서명인지 (최종 판단은 안드로이드가 함)
            PackageManager pm = ctx.getPackageManager();
            PackageInfo a = pm.getPackageArchiveInfo(out.getPath(), signatureFlags());
            boolean signersRead = a != null;
            if (a == null) {
                // 방어적 처리: 서명 플래그를 주고 읽지 못한 경우에도 업데이트가 막히지 않게 플래그 없이 한 번 더 읽음.
                // 그때는 꾸러미 이름·versionCode 만 확인하고 서명 미리 확인은 건너뜀 (최종 판단은 안드로이드의 서명 검사)
                a = pm.getPackageArchiveInfo(out.getPath(), 0);
            }
            if (a == null) throw new UpdateError("INVALID", "APK 를 읽을 수 없습니다");
            if (!ctx.getPackageName().equals(a.packageName)) throw new UpdateError("INVALID", "다른 앱의 APK 입니다");
            long newCode = versionCode(a);
            if (newCode <= versionCode(packageInfo(0))) throw new UpdateError("NOT_NEWER", "더 새 버전이 아닙니다");
            if (signersRead && !sameSigner(packageInfo(signatureFlags()), a)) throw new UpdateError("SIGNATURE_MISMATCH", "서명이 다릅니다");

            staged = out;
            JSObject o = new JSObject();
            o.put("versionCode", newCode);
            o.put("versionName", a.versionName);
            return o;
        } catch (Exception e) {
            out.delete();
            throw e;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    // ---------- 설치 (PackageInstaller 세션) ----------
    @PluginMethod
    public void install(PluginCall call) {
        final File f = staged;
        if (f == null || !f.isFile()) {
            call.reject("받은 파일이 없습니다", "NOT_READY");
            return;
        }
        if (!working.compareAndSet(false, true)) {
            call.reject("이미 업데이트 중", "BUSY");
            return;
        }
        new Thread(() -> {
            Context ctx = getContext();
            PackageInstaller.Session session = null;
            try {
                PackageInstaller pi = ctx.getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                // 받은 APK 의 꾸러미 이름이 이것과 다르면 시스템이 설치를 실패시킴
                p.setAppPackageName(ctx.getPackageName());
                p.setSize(f.length());
                if (Build.VERSION.SDK_INT >= 31) {
                    // 자기 자신 업데이트 + UPDATE_PACKAGES_WITHOUT_USER_ACTION 선언 + target API 조건이 맞으면 확인 창 없이 진행.
                    // 조건이 안 맞으면 시스템이 STATUS_PENDING_USER_ACTION 을 보내고, 그때 확인 창을 띄움 (onInstallStatus)
                    p.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
                }
                int id = pi.createSession(p);
                session = pi.openSession(id);
                try (InputStream in = new FileInputStream(f); OutputStream o = session.openWrite("base.apk", 0, f.length())) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
                    session.fsync(o);
                }
                // 결과 받는 곳: 이 앱의 비공개 수신자를 직접 가리키는 명시적 인텐트 + 시스템이 결과를 채워 넣을 수 있게 MUTABLE
                Intent target = new Intent(ctx, UpdateStatusReceiver.class).setAction(UpdateStatusReceiver.ACTION).setPackage(ctx.getPackageName());
                int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
                PendingIntent pending = PendingIntent.getBroadcast(ctx, id, target, flags);
                session.commit(pending.getIntentSender());
                session.close();
                session = null;
                JSObject o = new JSObject();
                o.put("committed", true);
                call.resolve(o);
            } catch (Exception e) {
                if (session != null) {
                    try { session.abandon(); } catch (Exception ignored) { /* 이미 닫힘 */ }
                }
                call.reject(String.valueOf(e.getMessage()), isNoSpace(e) ? "STORAGE" : "INSTALL_FAILED");
            } finally {
                if (session != null) session.close();
                working.set(false);
            }
        }, "update-install").start();
    }

    // UpdateStatusReceiver 가 부름
    static void onInstallStatus(Context ctx, int status, String message, Intent confirm) {
        AppUpdatePlugin p = instance;
        JSObject o = new JSObject();
        o.put("status", status);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            // 확인 창(시스템 설치 화면)을 띄움. 문서: "Session owners should always be prepared to handle STATUS_PENDING_USER_ACTION."
            boolean shown = false;
            if (confirm != null) {
                Activity a = p != null ? p.getActivity() : null;
                try {
                    if (a != null && !a.isFinishing()) {
                        a.runOnUiThread(() -> {
                            try {
                                a.startActivity(confirm);
                            } catch (Exception e) {
                                emit(failed("CONFIRM_FAILED"));
                            }
                        });
                    } else {
                        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        ctx.startActivity(confirm);
                    }
                    shown = true;
                } catch (Exception ignored) {
                    shown = false;
                }
            }
            if (!shown) {
                emit(failed("CONFIRM_FAILED"));
                return;
            }
            o.put("state", "pendingUser");
            emit(o);
            return;
        }
        String code;
        switch (status) {
            case PackageInstaller.STATUS_SUCCESS: code = "SUCCESS"; break;
            case PackageInstaller.STATUS_FAILURE_ABORTED: code = "ABORTED"; break;
            case PackageInstaller.STATUS_FAILURE_CONFLICT: code = "CONFLICT"; break;
            case PackageInstaller.STATUS_FAILURE_STORAGE: code = "STORAGE"; break;
            case PackageInstaller.STATUS_FAILURE_INCOMPATIBLE: code = "INCOMPATIBLE"; break;
            case PackageInstaller.STATUS_FAILURE_BLOCKED: code = "BLOCKED"; break;
            case PackageInstaller.STATUS_FAILURE_INVALID: code = "INVALID"; break;
            default: code = "FAILED"; break;
        }
        if (status == PackageInstaller.STATUS_SUCCESS) {
            File f = staged;
            staged = null;
            if (f != null) f.delete();
        }
        o.put("state", status == PackageInstaller.STATUS_SUCCESS ? "success" : status == PackageInstaller.STATUS_FAILURE_ABORTED ? "aborted" : "failed");
        o.put("code", code);
        if (message != null) o.put("message", message.length() > 300 ? message.substring(0, 300) : message);
        emit(o);
    }

    private static JSObject failed(String code) {
        JSObject o = new JSObject();
        o.put("state", "failed");
        o.put("code", code);
        return o;
    }

    private static void emit(JSObject o) {
        AppUpdatePlugin p = instance;
        // 화면 쪽이 아직 듣고 있지 않으면 보관했다가 전달
        if (p != null) p.notifyListeners("updateStatus", o, true);
    }

    // ---------- 브라우저로 내려받기 페이지 열기 (실패했을 때) ----------
    @PluginMethod
    public void openReleasePage(PluginCall call) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(UpdateUrls.RELEASES_PAGE));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject("브라우저를 열 수 없습니다", "NO_BROWSER");
        }
    }

    // ---------- 내부 ----------
    private File updateDir() {
        return new File(getContext().getCacheDir(), "update");
    }

    private void cleanupLeftovers() {
        try {
            PackageInstaller pi = getContext().getPackageManager().getPackageInstaller();
            for (PackageInstaller.SessionInfo s : pi.getMySessions()) {
                try { pi.abandonSession(s.getSessionId()); } catch (Exception ignored) { /* 이미 끝남 */ }
            }
        } catch (Exception ignored) {
            // 정리 실패는 다음 실행 때 다시
        }
        if (!working.get()) deleteDir(updateDir());
    }

    private static void deleteDir(File d) {
        File[] fs = d.listFiles();
        if (fs != null) for (File f : fs) {
            if (f.isDirectory()) deleteDir(f);
            else f.delete();
        }
        d.delete();
    }

    private boolean canInstall() {
        if (Build.VERSION.SDK_INT >= 26) return getContext().getPackageManager().canRequestPackageInstalls();
        // 7.x 는 앱별 허용이 없음. 꺼져 있으면 설치 단계에서 시스템이 설정으로 안내함
        return true;
    }

    private static HttpURLConnection open(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        // 리디렉션은 직접 따라가며 한 칸마다 주소를 검사 (자동으로 따라가지 않게)
        c.setInstanceFollowRedirects(false);
        c.setUseCaches(false);
        c.setConnectTimeout(TIMEOUT_MS);
        c.setReadTimeout(TIMEOUT_MS);
        c.setRequestProperty("User-Agent", USER_AGENT);
        return c;
    }

    private static String readLimited(InputStream in, int max) throws IOException {
        try (InputStream s = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16 * 1024];
            int n;
            while ((n = s.read(buf)) > 0) {
                if (out.size() + n > max) throw new IOException("응답이 너무 큽니다");
                out.write(buf, 0, n);
            }
            return out.toString("UTF-8");
        }
    }

    private static boolean isNoSpace(Throwable e) {
        String m = String.valueOf(e.getMessage()).toLowerCase(Locale.ROOT);
        return m.contains("enospc") || m.contains("no space");
    }

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder(b.length * 2);
        for (byte x : b) s.append(String.format(Locale.ROOT, "%02x", x));
        return s.toString();
    }

    private PackageInfo packageInfo(int flags) throws PackageManager.NameNotFoundException {
        return getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), flags);
    }

    @SuppressWarnings("deprecation")
    private static long versionCode(PackageInfo p) {
        return Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode;
    }

    @SuppressWarnings("deprecation")
    private static int signatureFlags() {
        return Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
    }

    @SuppressWarnings("deprecation")
    private static Set<String> certHashes(PackageInfo p) {
        Set<String> out = new HashSet<>();
        Signature[] sigs = null;
        if (Build.VERSION.SDK_INT >= 28) {
            SigningInfo si = p.signingInfo;
            if (si != null) sigs = si.hasMultipleSigners() ? si.getApkContentsSigners() : si.getSigningCertificateHistory();
        } else {
            sigs = p.signatures;
        }
        if (sigs == null) return out;
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            for (Signature s : sigs) if (s != null) out.add(hex(md.digest(s.toByteArray())));
        } catch (Exception ignored) {
            // 비교 못 함 → 시스템 검사에 맡김
        }
        return out;
    }

    // 미리 확인용. 받은 파일의 서명을 읽지 못하면 통과시키고 안드로이드의 최종 검사(같은 키만 업데이트)에 맡긴다
    private static boolean sameSigner(PackageInfo installed, PackageInfo archive) {
        Set<String> theirs = certHashes(archive);
        Set<String> mine = certHashes(installed);
        if (theirs.isEmpty() || mine.isEmpty()) return true;
        for (String h : theirs) if (mine.contains(h)) return true;
        return false;
    }
}
