package com.cleancut.mobile;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.webkit.*;
import android.widget.*;
import android.view.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.json.JSONObject;

/** Local asset shell. Speech processing remains on the explicitly selected backend. */
public class MainActivity extends Activity {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private WebView web;
    private PermissionRequest microphone;
    private ValueCallback<Uri[]> chooser;
    private String backend;
    private String pairing;
    private TextView status;
    private File exportFile;
    private boolean exportPicking;
    private OutputStream exportStream;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        backend = getPreferences(MODE_PRIVATE).getString("backend", "http://10.0.2.2:8001");
        pairing = getPreferences(MODE_PRIVATE).getString("pairing", "");
        LinearLayout root = new LinearLayout(this); root.setOrientation(LinearLayout.VERTICAL); root.setBackgroundColor(0xff090b1d);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        LinearLayout bar = new LinearLayout(this); bar.setGravity(Gravity.CENTER_VERTICAL);
        status = new TextView(this); status.setTextColor(0xffb9d6ed); status.setTextSize(12); status.setPadding(16, 8, 8, 8); status.setText("CleanCut · 手机离线");
        bar.addView(status, new LinearLayout.LayoutParams(0, 52, 1));
        Button settings = new Button(this); settings.setText("模式"); settings.setOnClickListener(v -> new AlertDialog.Builder(this).setItems(new String[]{"手机离线工作台", "电脑高级功能（需连接）"}, (d,w) -> { if (w == 0) { status.setText("CleanCut · 手机离线"); web.loadUrl(ORIGIN + "/offline.html"); } else connection(); }).show()); bar.addView(settings);
        root.addView(bar, new LinearLayout.LayoutParams(-1, -2));
        web = new WebView(this); root.addView(web, new LinearLayout.LayoutParams(-1, 0, 1)); setContentView(root);
        WebSettings options = web.getSettings(); options.setJavaScriptEnabled(true); options.setDomStorageEnabled(true);
        options.setAllowFileAccess(false); options.setAllowContentAccess(true); options.setMediaPlaybackRequiresUserGesture(false);
        options.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        web.setBackgroundColor(0xff090b1d);
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if ((ORIGIN + "/offline.html").equals(request.getUrl().toString()) || (ORIGIN + "/index.html").equals(request.getUrl().toString())) {
                    try {
                        String html;
                        try (InputStream input = getAssets().open(request.getUrl().getPath().endsWith("offline.html") ? "offline.html" : "index.html")) { html = new String(read(input, 5 * 1024 * 1024), StandardCharsets.UTF_8); }
                        String script = "<script>window.__CLEANCUT_API_BASE__=" + JSONObject.quote(apiBase()).replace("</", "<\\/") + ";window.__CLEANCUT_MOBILE__=true;</script>";
                        html = html.replace("<head>", "<head>" + script);
                        return new WebResourceResponse("text/html", "UTF-8", new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8)));
                    } catch (IOException error) { return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream("页面资源缺失".getBytes(StandardCharsets.UTF_8))); }
                }
                return null;
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!request.isForMainFrame()) return false;
                if (uri.toString().startsWith(ORIGIN + "/")) return false;
                if (uri.toString().startsWith(apiBase() + "/api/") && uri.getPath() != null && (uri.getPath().endsWith("/export") || "true".equals(uri.getQueryParameter("download")))) {
                    download(uri.toString(), "application/octet-stream", null); return true;
                }
                if ("http".equals(uri.getScheme()) || "https".equals(uri.getScheme())) {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> {
                    if (!ORIGIN.equals(request.getOrigin().toString().replaceAll("/$", "")) || !Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) { request.deny(); return; }
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    else { if (microphone != null) microphone.deny(); microphone = request; requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 100); }
                });
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest request) { if (microphone == request) microphone = null; }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (chooser != null) chooser.onReceiveValue(null); chooser = callback;
                try { startActivityForResult(params.createIntent(), 101); } catch (Exception error) { chooser.onReceiveValue(null); chooser = null; Toast.makeText(MainActivity.this, "没有可用的文件选择器", Toast.LENGTH_LONG).show(); }
                return true;
            }
            @Override public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this).setMessage(message).setPositiveButton("确定", (d,w) -> result.confirm()).setNegativeButton("取消", (d,w) -> result.cancel()).setOnCancelListener(d -> result.cancel()).show(); return true;
            }
            @Override public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this).setMessage(message).setPositiveButton("确定", (d,w) -> result.confirm()).setOnCancelListener(d -> result.cancel()).show(); return true;
            }
        });
        web.setDownloadListener((url, agent, disposition, mime, size) -> download(url, mime, disposition));
        web.addJavascriptInterface(new LocalFiles(), "CleanCutFiles");
        web.loadUrl(ORIGIN + "/offline.html");
    }
    /** Only bundled pages execute in this WebView; exports use the system document picker. */
    public class LocalFiles {
        @JavascriptInterface public synchronized void begin() throws IOException {
            if (exportPicking) throw new IOException("请先完成上一次导出");
            if (exportStream != null) exportStream.close();
            if (exportFile != null) exportFile.delete();
            exportFile = File.createTempFile("export-", ".wav", getCacheDir());
            exportStream = new FileOutputStream(exportFile);
        }
        @JavascriptInterface public synchronized void append(String encoded) throws IOException {
            if (exportStream == null || encoded.length() > 262144) throw new IOException("无效导出块");
            exportStream.write(android.util.Base64.decode(encoded, android.util.Base64.DEFAULT));
        }
        @JavascriptInterface public synchronized void save(String name) throws IOException {
            if (exportStream == null) throw new IOException("没有待导出的音频");
            exportStream.close(); exportStream = null; exportPicking = true;
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).setType("audio/wav");
                intent.addCategory(Intent.CATEGORY_OPENABLE); intent.putExtra(Intent.EXTRA_TITLE, name.replaceAll("[^\\p{L}\\p{N}._-]", "_"));
                try { startActivityForResult(intent, 102); } catch (Exception error) { Toast.makeText(MainActivity.this, "无法打开保存位置", Toast.LENGTH_LONG).show(); exportPicking = false; }
            });
        }
    }
    private static byte[] read(InputStream input, int limit) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream(); byte[] buffer = new byte[8192];
        while (bytes.size() < limit) { int count = input.read(buffer, 0, Math.min(buffer.length, limit - bytes.size())); if (count < 0) break; bytes.write(buffer, 0, count); }
        return bytes.toByteArray();
    }
    private String validated(String raw) throws Exception {
        String value = raw.trim().replaceAll("/+$", ""); URI uri = new URI(value);
        if (!("http".equals(uri.getScheme()) || "https".equals(uri.getScheme())) || uri.getHost() == null || uri.getUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null || (uri.getPath() != null && !uri.getPath().isEmpty()) || uri.getPort() == 0 || uri.getPort() > 65535) throw new Exception("请输入完整的服务器根地址，例如 http://192.168.1.10:8001");
        return value;
    }
    /** The backend requires its pairing code as a path prefix (see backend/app/pairing.py). */
    private static String apiBase(String root, String code) { return code.isEmpty() ? root : root + "/p/" + code; }
    private String apiBase() { return apiBase(backend, pairing); }
    private static String validatedCode(String raw) throws Exception {
        String value = raw.trim();
        if (!value.isEmpty() && !value.matches("[A-Za-z0-9]{6,64}")) throw new Exception("配对码是电脑终端显示的 6 位以上字母或数字");
        return value;
    }
    private void connection() {
        EditText address = new EditText(this); address.setSingleLine(true); address.setText(backend); address.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        LinearLayout panel = new LinearLayout(this); panel.setOrientation(LinearLayout.VERTICAL); panel.setPadding(32, 12, 32, 12);
        TextView help = new TextView(this); help.setText("手机与电脑需连接同一网络，电脑运行 mobile/start-backend.sh。填写电脑的局域网地址和终端里显示的配对码。模拟器用 10.0.2.2；USB adb reverse 可用 127.0.0.1。\n修改连接会重新载入页面，请先停止录音。声音处理在该电脑执行。"); panel.addView(help); panel.addView(address);
        EditText code = new EditText(this); code.setSingleLine(true); code.setHint("配对码（电脑终端里显示）"); code.setText(pairing); code.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD); panel.addView(code);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("连接 CleanCut 后端").setView(panel).setPositiveButton("检测并连接", null).setNegativeButton("稍后", null).create();
        dialog.setOnShowListener(d -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            final String selected, selectedCode;
            try { selected = validated(address.getText().toString()); } catch (Exception error) { address.setError(error.getMessage()); return; }
            try { selectedCode = validatedCode(code.getText().toString()); } catch (Exception error) { code.setError(error.getMessage()); return; }
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false); status.setText("检测连接…");
            new Thread(() -> {
                String failure = null; HttpURLConnection connection = null;
                try {
                    connection = (HttpURLConnection) new URL(apiBase(selected, selectedCode) + "/api/health").openConnection(); connection.setConnectTimeout(5000); connection.setReadTimeout(5000); connection.setInstanceFollowRedirects(false);
                    if (connection.getResponseCode() == 401) throw new IOException("配对码不对或没有填写");
                    if (connection.getResponseCode() != 200) throw new IOException("健康检查返回 " + connection.getResponseCode());
                    String content;
                    try (InputStream input = connection.getInputStream()) { content = new String(read(input, 4096), StandardCharsets.UTF_8); }
                    if (!"ok".equals(new JSONObject(content).optString("status"))) throw new IOException("不是有效的 CleanCut 后端");
                } catch (Exception error) { failure = error.getMessage(); } finally { if (connection != null) connection.disconnect(); }
                final String message = failure;
                runOnUiThread(() -> { if (isFinishing() || isDestroyed()) return; dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
                    if (message != null) { status.setText("未连接 · 请检查电脑后端"); address.setError("连接失败：" + message); }
                    else { backend = selected; pairing = selectedCode; getPreferences(MODE_PRIVATE).edit().putString("backend", selected).putString("pairing", selectedCode).apply(); status.setText("已连接 · " + Uri.parse(selected).getHost()); dialog.dismiss(); web.loadUrl(ORIGIN + "/index.html"); }
                });
            }, "cleancut-health").start();
        })); dialog.show();
    }
    private void download(String url, String mime, String disposition) {
        if (!url.startsWith(apiBase() + "/api/")) { Toast.makeText(this, "请使用电脑网页下载此文件", Toast.LENGTH_LONG).show(); return; }
        try {
            String name = URLUtil.guessFileName(url, disposition, mime);
            if (url.contains("format=zip")) name = "CleanCut-roles.zip";
            else if (url.contains("format=srt")) name = "CleanCut-subtitles.srt";
            else if (url.contains("/audio")) name = "CleanCut-audio.wav";
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
            request.setTitle(name).setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name); request.setMimeType(mime);
            ((DownloadManager) getSystemService(DOWNLOAD_SERVICE)).enqueue(request);
            Toast.makeText(this, "已加入系统下载", Toast.LENGTH_SHORT).show();
        } catch (Exception error) { Toast.makeText(this, "下载未开始：" + error.getMessage(), Toast.LENGTH_LONG).show(); }
    }
    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == 100 && microphone != null) { if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) microphone.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE}); else microphone.deny(); microphone = null; }
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == 102 && exportFile != null) {
            exportPicking = false;
            final File source = exportFile; exportFile = null;
            if (result == RESULT_OK && data != null && data.getData() != null) {
                final Uri destination = data.getData();
                new Thread(() -> {
                    String message = "WAV 已导出";
                    try (InputStream input = new FileInputStream(source); OutputStream output = getContentResolver().openOutputStream(destination)) {
                        if (output == null) throw new IOException("无法写入位置");
                        byte[] buffer = new byte[65536]; int count;
                        while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
                    } catch (Exception error) { message = "导出失败：" + error.getMessage(); }
                    finally { source.delete(); }
                    final String notice = message; runOnUiThread(() -> Toast.makeText(this, notice, Toast.LENGTH_LONG).show());
                }, "cleancut-export").start();
            } else source.delete();
        }
        if (request == 101 && chooser != null) { chooser.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data)); chooser = null; }
    }
    @Override public void onBackPressed() { if (web != null && web.canGoBack()) web.goBack(); else new AlertDialog.Builder(this).setMessage("离开前请停止并保存录音。要退出吗？").setPositiveButton("退出", (d,w) -> finish()).setNegativeButton("继续使用", null).show(); }
    @Override protected void onDestroy() { if (microphone != null) microphone.deny(); if (chooser != null) chooser.onReceiveValue(null); if (web != null) { web.destroy(); web = null; } super.onDestroy(); }
}
