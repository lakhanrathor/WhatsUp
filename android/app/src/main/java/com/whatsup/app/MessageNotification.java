package com.whatsup.app;

import android.app.ActivityManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import java.util.Map;
import org.json.JSONObject;

/**
 * A new chat or thread message pushed to a v1.0.6+ install. Shown here (unless the
 * app is open: then the web app posts it through CallActionsPlugin.showMessage,
 * v1.0.9+, since only it knows which chat is on screen) and reported "delivered"
 * to the server straight away, so the sender sees two ticks while this app is closed.
 */
final class MessageNotification {

    static final String EXTRA_CHAT_ID = "whatsup.openChatId";
    private static final String CHANNEL = "messages"; // same id the web app's push setup creates

    private MessageNotification() {}

    static void handle(Context context, Map<String, String> data) {
        if (!isAppInForeground()) show(context, data);
        reportDelivered(context, data);
    }

    /** Returns false when notifications are turned off, so the caller can fall back to its own pop-up. */
    static boolean show(Context context, Map<String, String> data) {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false;
        ensureChannel(context);
        String chatId = data.get("chatId");
        Intent open = new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(IncomingCall.EXTRA_ACTION, "chat")
            .putExtra(IncomingCall.EXTRA_CHAT_ID, chatId);
        // A private reply: the tap opens that thread, not just its group.
        if ("thread".equals(data.get("type")) && data.get("threadId") != null) {
            open.putExtra(IncomingCall.EXTRA_THREAD_ID, data.get("threadId"));
        }
        String tag = data.get("tag") != null ? data.get("tag") : "chat:" + chatId;
        PendingIntent tap = PendingIntent.getActivity(
            context,
            tag.hashCode(),
            open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_launcher_brand_foreground)
            .setLargeIcon(appLogo(context)) // the full-colour logo; the small icon must stay one colour
            .setColor(0xFF6366F1)
            .setContentTitle(data.get("title"))
            .setContentText(data.get("body"))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(tap);
        try {
            // Same tag replaces the chat's previous notification, as before.
            NotificationManagerCompat.from(context).notify(tag, 0, builder.build());
            return true;
        } catch (SecurityException ignored) {
            return false; // notifications turned off: delivery is still reported by handle()
        }
    }

    private static Bitmap logo;

    /** The round launcher icon drawn into a bitmap (it's an adaptive icon, not a plain image). */
    private static Bitmap appLogo(Context context) {
        if (logo != null) return logo;
        try {
            Drawable icon = ContextCompat.getDrawable(context, R.mipmap.ic_launcher_round);
            if (icon == null) return null;
            int size = Math.round(64 * context.getResources().getDisplayMetrics().density);
            Bitmap bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            icon.setBounds(0, 0, size, size);
            icon.draw(new Canvas(bitmap));
            logo = bitmap;
        } catch (RuntimeException ignored) {
            // No logo is better than no notification.
        }
        return logo;
    }

    private static void reportDelivered(Context context, Map<String, String> data) {
        try {
            JSONObject body = new JSONObject().put("messageId", data.get("messageId"));
            if ("thread".equals(data.get("type"))) {
                body.put("threadId", data.get("threadId"));
                WhatsUpServer.post(context, "/api/thread/delivered", body.toString());
            } else {
                body.put("chatId", data.get("chatId"));
                WhatsUpServer.post(context, "/api/chat/delivered", body.toString());
            }
        } catch (Exception ignored) {
            // The ticks catch up when the app next opens.
        }
    }

    /** The web app shows its own toast while it's on screen. */
    private static boolean isAppInForeground() {
        ActivityManager.RunningAppProcessInfo info = new ActivityManager.RunningAppProcessInfo();
        ActivityManager.getMyMemoryState(info);
        return info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND;
    }

    private static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL, "Messages", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("New messages");
        manager.createNotificationChannel(channel);
    }
}
