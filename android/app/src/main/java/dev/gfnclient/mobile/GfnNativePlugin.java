package dev.gfnclient.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.view.Window;
import android.view.WindowManager;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

/**
 * Ponte nativa do app: HTTP e WebSocket com cabeçalhos livres (Origin, User-Agent, subprotocolo),
 * cofre de tokens no Android Keystore, tela cheia e vibração.
 * HTTP só fala com domínios da NVIDIA (lista fixa abaixo); WebSocket só com wss://.
 */
@CapacitorPlugin(name = "GfnNative")
public class GfnNativePlugin extends Plugin {
    private static final String[] ALLOWED_SUFFIXES = {"nvidia.com", "nvidiagrid.net", "geforcenow.com", "geforce.com"};
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "gfn_tokens_key";
    private static final String PREFS = "gfn_secure";

    private final OkHttpClient client = new OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build();
    private final Map<String, WebSocket> sockets = new ConcurrentHashMap<>();

    static boolean hostAllowed(String url, String scheme) {
        try {
            Uri u = Uri.parse(url);
            String host = u.getHost();
            if (host == null || !scheme.equals(u.getScheme()) || u.getUserInfo() != null) return false;
            host = host.toLowerCase(Locale.ROOT);
            for (String s : ALLOWED_SUFFIXES) {
                if (host.equals(s) || host.endsWith("." + s)) return true;
            }
        } catch (Exception ignored) { }
        return false;
    }

    /** O endereço de signaling vem da resposta do CloudMatch (às vezes um IP): exige só wss:// sem credenciais. */
    static boolean wssAllowed(String url) {
        try {
            Uri u = Uri.parse(url);
            return "wss".equals(u.getScheme()) && u.getHost() != null && u.getUserInfo() == null && u.getFragment() == null;
        } catch (Exception e) { return false; }
    }

    // ---------------------------------------------------------------- HTTP

    @PluginMethod
    public void http(final PluginCall call) {
        String url = call.getString("url");
        if (url == null || !hostAllowed(url, "https")) { call.reject("blocked host"); return; }
        String method = call.getString("method", "GET").toUpperCase(Locale.ROOT);
        JSObject headers = call.getObject("headers", new JSObject());
        String body = call.getString("body");
        int timeout = call.getInt("timeoutMs", 30000);

        Request.Builder rb = new Request.Builder().url(url);
        String contentType = null;
        Iterator<String> keys = headers.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            String v = headers.getString(k);
            if (v == null) continue;
            String lk = k.toLowerCase(Locale.ROOT);
            if (lk.equals("content-type")) { contentType = v; continue; }
            // O OkHttp cuida disto sozinho (e só descomprime se ele mesmo pediu a compressão).
            if (lk.equals("accept-encoding") || lk.equals("host") || lk.equals("content-length") || lk.equals("connection")) continue;
            rb.header(k, v);
        }
        boolean hasBody = !(method.equals("GET") || method.equals("HEAD"));
        RequestBody rbody = null;
        if (hasBody) {
            MediaType mt = contentType != null ? MediaType.parse(contentType) : null;
            rbody = RequestBody.create(body != null ? body.getBytes(StandardCharsets.UTF_8) : new byte[0], mt);
        }
        rb.method(method, rbody);

        OkHttpClient c = client.newBuilder().callTimeout(timeout, TimeUnit.MILLISECONDS).build();
        c.newCall(rb.build()).enqueue(new Callback() {
            @Override public void onFailure(Call c2, IOException e) { call.reject("network error: " + e.getMessage()); }
            @Override public void onResponse(Call c2, Response r) {
                try (Response resp = r) {
                    JSObject out = new JSObject();
                    out.put("status", resp.code());
                    JSObject h = new JSObject();
                    for (String name : resp.headers().names()) h.put(name.toLowerCase(Locale.ROOT), resp.header(name));
                    out.put("headers", h);
                    out.put("body", resp.body() != null ? resp.body().string() : "");
                    call.resolve(out);
                } catch (IOException e) {
                    call.reject("read error: " + e.getMessage());
                }
            }
        });
    }

    // ---------------------------------------------------------------- WebSocket

    @PluginMethod
    public void wsOpen(final PluginCall call) {
        final String id = call.getString("id");
        String url = call.getString("url");
        if (id == null || url == null || !wssAllowed(url)) { call.reject("blocked host"); return; }
        JSObject headers = call.getObject("headers", new JSObject());
        int timeout = call.getInt("timeoutMs", 5000);

        Request.Builder rb = new Request.Builder().url(url);
        Iterator<String> keys = headers.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            String v = headers.getString(k);
            if (v != null && !k.toLowerCase(Locale.ROOT).startsWith("sec-websocket")) rb.header(k, v);
        }
        try {
            JSArray protos = call.getArray("protocols");
            if (protos != null) {
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < protos.length(); i++) { if (i > 0) sb.append(", "); sb.append(protos.getString(i)); }
                if (sb.length() > 0) rb.header("Sec-WebSocket-Protocol", sb.toString());
            }
        } catch (JSONException ignored) { }

        OkHttpClient wsClient = client.newBuilder()
            .connectTimeout(timeout, TimeUnit.MILLISECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .build();
        final AtomicBoolean opened = new AtomicBoolean(false);
        final AtomicBoolean closedSent = new AtomicBoolean(false);

        WebSocket ws = wsClient.newWebSocket(rb.build(), new WebSocketListener() {
            @Override public void onOpen(WebSocket w, Response r) { opened.set(true); call.resolve(); }
            @Override public void onMessage(WebSocket w, String text) { emitMessage(id, text); }
            @Override public void onMessage(WebSocket w, ByteString bytes) { emitMessage(id, bytes.utf8()); }
            @Override public void onClosing(WebSocket w, int code, String reason) { w.close(code, null); }
            @Override public void onClosed(WebSocket w, int code, String reason) { sockets.remove(id); emitClose(id, code, closedSent); }
            @Override public void onFailure(WebSocket w, Throwable t, Response r) {
                sockets.remove(id);
                if (!opened.get()) { call.reject(t.getMessage() != null ? t.getMessage() : "connect failed"); }
                else emitClose(id, 1006, closedSent);
            }
        });
        sockets.put(id, ws);
    }

    private void emitMessage(String id, String text) {
        JSObject o = new JSObject();
        o.put("id", id);
        o.put("text", text);
        notifyListeners("wsMessage", o);
    }

    private void emitClose(String id, int code, AtomicBoolean sent) {
        if (!sent.compareAndSet(false, true)) return;
        JSObject o = new JSObject();
        o.put("id", id);
        o.put("code", code);
        notifyListeners("wsClose", o);
    }

    @PluginMethod
    public void wsSend(PluginCall call) {
        WebSocket ws = sockets.get(call.getString("id", ""));
        String text = call.getString("text");
        if (ws == null || text == null) { call.reject("socket closed"); return; }
        if (ws.send(text)) call.resolve(); else call.reject("send failed");
    }

    @PluginMethod
    public void wsClose(PluginCall call) {
        WebSocket ws = sockets.remove(call.getString("id", ""));
        if (ws != null) ws.close(1000, "bye");
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        for (WebSocket ws : sockets.values()) ws.cancel();
        sockets.clear();
        stopLink();
    }

    // ---------------------------------------------------------------- cofre (Keystore, AES-GCM)

    private SecretKey secretKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        if (!ks.containsAlias(KEY_ALIAS)) {
            KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
            kg.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
            return kg.generateKey();
        }
        return (SecretKey) ks.getKey(KEY_ALIAS, null);
    }

    private SharedPreferences prefs() { return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    @PluginMethod
    public void secureSet(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || value == null) { call.reject("missing args"); return; }
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, secretKey());
            byte[] ct = c.doFinal(value.getBytes(StandardCharsets.UTF_8));
            String packed = Base64.encodeToString(c.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
            prefs().edit().putString(key, packed).apply();
            call.resolve();
        } catch (Exception e) {
            call.reject("secure store unavailable");
        }
    }

    @PluginMethod
    public void secureGet(PluginCall call) {
        String key = call.getString("key");
        JSObject out = new JSObject();
        String packed = key == null ? null : prefs().getString(key, null);
        if (packed == null) { out.put("value", JSObject.NULL); call.resolve(out); return; }
        try {
            String[] parts = packed.split(":", 2);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, secretKey(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
            out.put("value", new String(c.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8));
        } catch (Exception e) {
            // Chave perdida/dado corrompido: apaga e pede login de novo.
            prefs().edit().remove(key).apply();
            out.put("value", JSObject.NULL);
        }
        call.resolve(out);
    }

    @PluginMethod
    public void secureRemove(PluginCall call) {
        String key = call.getString("key");
        if (key != null) prefs().edit().remove(key).apply();
        call.resolve();
    }

    // ---------------------------------------------------------------- sistema

    @PluginMethod
    public void openExternal(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !hostAllowed(url, "https")) { call.reject("blocked url"); return; }
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject("no browser");
        }
    }

    // ---------------------------------------------------------------- vínculo de contas (retorno do login da loja)

    private ServerSocket linkServer;

    /** Abre o login de uma loja (Epic, Ubisoft, GOG...). A URL vem do serviço de vínculo da NVIDIA; só exige https. */
    @PluginMethod
    public void openLoginPage(PluginCall call) {
        String url = call.getString("url");
        try {
            Uri u = Uri.parse(url == null ? "" : url);
            if (!"https".equals(u.getScheme()) || u.getHost() == null || u.getUserInfo() != null) { call.reject("blocked url"); return; }
            Intent i = new Intent(Intent.ACTION_VIEW, u);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject("no browser");
        }
    }

    @PluginMethod
    public synchronized void linkListen(PluginCall call) {
        stopLink();
        JSArray ports = call.getArray("ports");
        if (ports == null) { call.reject("no ports"); return; }
        for (int i = 0; i < ports.length(); i++) {
            int port;
            try { port = ports.getInt(i); } catch (JSONException e) { continue; }
            if (port < 1024 || port > 65535) continue;
            try {
                final ServerSocket server = new ServerSocket(port, 4, InetAddress.getByName("127.0.0.1"));
                server.setSoTimeout(1000);
                linkServer = server;
                final long deadline = System.currentTimeMillis() + 5 * 60_000L;
                Thread t = new Thread(() -> serveLink(server, deadline), "gfn-link-callback");
                t.setDaemon(true);
                t.start();
                JSObject out = new JSObject();
                out.put("port", port);
                call.resolve(out);
                return;
            } catch (IOException ignored) { /* porta ocupada: tenta a próxima */ }
        }
        call.reject("no free callback port");
    }

    private void serveLink(ServerSocket server, long deadline) {
        while (!server.isClosed() && System.currentTimeMillis() < deadline) {
            try (Socket c = server.accept()) {
                c.setSoTimeout(2000);
                BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.ISO_8859_1));
                String line = r.readLine();
                String[] parts = line == null ? new String[0] : line.split(" ");
                OutputStream out = c.getOutputStream();
                Uri u = Uri.parse("http://localhost" + (parts.length > 1 ? parts[1] : "/"));
                String platform = u.getQueryParameter("platform");
                String error = u.getQueryParameter("error");
                if (platform == null && error == null && u.getQueryParameter("display_name") == null && u.getQueryParameter("expires_in") == null) {
                    out.write("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.ISO_8859_1));
                    continue;
                }
                String safe = platform != null && platform.matches("[A-Za-z0-9_]{1,32}") ? platform : "";
                String loc = "https://static-als.nvidia.com/result?platform=" + safe + "&ui_locales=en_US" + (error != null ? "&error=accountlink_fail" : "");
                out.write(("HTTP/1.1 302 Found\r\nLocation: " + loc + "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
                out.flush();
                JSObject ev = new JSObject();
                if (safe.length() > 0) ev.put("platform", safe);
                if (error != null) ev.put("error", error.length() > 64 ? error.substring(0, 64) : error);
                notifyListeners("linkCallback", ev);
            } catch (java.net.SocketTimeoutException ignored) {
                // sem conexão neste segundo: continua esperando
            } catch (IOException e) {
                if (server.isClosed()) return;
            }
        }
        try { server.close(); } catch (IOException ignored) { }
    }

    private synchronized void stopLink() {
        if (linkServer != null) { try { linkServer.close(); } catch (IOException ignored) { } linkServer = null; }
    }

    @PluginMethod
    public void linkStop(PluginCall call) { stopLink(); call.resolve(); }

    @PluginMethod
    public void setImmersive(final PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        if (getActivity() == null) { call.resolve(); return; }
        getActivity().runOnUiThread(() -> {
            Window w = getActivity().getWindow();
            WindowInsetsControllerCompat c = WindowCompat.getInsetsController(w, w.getDecorView());
            if (on) {
                c.hide(WindowInsetsCompat.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                if (Build.VERSION.SDK_INT >= 28) {
                    WindowManager.LayoutParams lp = w.getAttributes();
                    lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                    w.setAttributes(lp);
                }
            } else {
                c.hide(WindowInsetsCompat.Type.systemBars());   // o app inteiro fica em tela cheia
                w.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void vibrate(PluginCall call) {
        int ms = Math.max(1, Math.min(100, call.getInt("ms", 10)));
        try {
            Vibrator v = (Vibrator) getContext().getSystemService(Context.VIBRATOR_SERVICE);
            if (v != null && v.hasVibrator()) {
                if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
                else v.vibrate(ms);
            }
        } catch (Exception ignored) { }
        call.resolve();
    }
}
