package com.whatsup.app;

import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.service.notification.StatusBarNotification;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * The ringing incoming-call notification (Android's call style: full screen on the
 * lock screen, Answer / Decline buttons, rings until handled) and the missed-call
 * notification that replaces it when the caller gives up.
 */
final class IncomingCall {

    static final String EXTRA_ACTION = "whatsup.callAction"; // "answer" | "open"
    static final String EXTRA_CALL_ID = "whatsup.callId";
    static final String EXTRA_CALLER = "whatsup.caller";
    static final String EXTRA_CHAT_ID = "whatsup.chatId";
    static final String EXTRA_THREAD_ID = "whatsup.threadId"; // a private-thread message notification (v1.0.7+)

    // New ids: a channel's sound can't change after it's created.
    private static final String RING_CHANNEL = "incoming_calls";
    private static final String MISSED_CHANNEL = "missed_calls";
    private static final long RING_MS = 45_000; // matches the caller's ring timeout
    private static final long[] VIBRATION = { 0, 900, 700, 900, 700 };

    /** Calls already answered or declined here, so a late push doesn't ring again. */
    private static final Set<String> handled = Collections.synchronizedSet(new LinkedHashSet<>());

    private IncomingCall() {}

    static int notificationId(String callId) {
        return ("call:" + callId).hashCode();
    }

    static void markHandled(String callId) {
        if (callId == null) return;
        handled.add(callId);
        if (handled.size() > 50) handled.remove(handled.iterator().next());
    }

    static void ensureChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);

        NotificationChannel ring = new NotificationChannel(RING_CHANNEL, "Incoming calls", NotificationManager.IMPORTANCE_HIGH);
        ring.setDescription("Rings for incoming voice and video calls");
        Uri ringtone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        ring.setSound(
            ringtone,
            new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
        );
        ring.enableVibration(true);
        ring.setVibrationPattern(VIBRATION);
        ring.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(ring);

        NotificationChannel missed = new NotificationChannel(MISSED_CHANNEL, "Missed calls", NotificationManager.IMPORTANCE_DEFAULT);
        manager.createNotificationChannel(missed);
    }

    static void show(Context context, String callId, String caller, String chatId, boolean video) {
        if (callId == null || handled.contains(callId)) return;
        ensureChannels(context);
        String name = caller == null || caller.isEmpty() ? "Someone" : caller;
        int id = notificationId(callId);

        PendingIntent open = activityIntent(context, "open", callId, name, chatId, id);
        PendingIntent answer = activityIntent(context, "answer", callId, name, chatId, id + 1);
        Intent declineIntent = new Intent(context, CallDeclineReceiver.class)
            .putExtra(EXTRA_CALL_ID, callId)
            .putExtra(EXTRA_CALLER, name);
        PendingIntent decline = PendingIntent.getBroadcast(
            context,
            id + 2,
            declineIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Person person = new Person.Builder().setName(name).setImportant(true).build();
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, RING_CHANNEL)
            .setSmallIcon(R.drawable.ic_launcher_brand_foreground)
            .setColor(0xFF6366F1)
            .setContentTitle(name)
            .setContentText(video ? "Incoming video call" : "Incoming voice call")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setTimeoutAfter(RING_MS)
            .setContentIntent(open)
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(person, decline, answer).setIsVideo(video))
            // Pre-channel Android versions take sound and vibration from the notification.
            .setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE))
            .setVibrate(VIBRATION);
        /* Full screen only when the phone is locked or asleep. Android 10+ already shows a
           banner instead while the phone is in use, but older versions would open the app
           over whatever the user is doing. (Android 12+ requires it for this call style.) */
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q || !inUse(context)) {
            builder.setFullScreenIntent(open, true);
        }
        Notification notification = builder.build();
        notification.flags |= Notification.FLAG_INSISTENT; // keep ringing until handled

        try {
            NotificationManagerCompat.from(context).notify(id, notification);
        } catch (SecurityException ignored) {
            // Notification permission not granted: nothing we can show.
        }
    }

    /** The phone is awake and unlocked, i.e. someone is using it. */
    private static boolean inUse(Context context) {
        PowerManager power = context.getSystemService(PowerManager.class);
        KeyguardManager keyguard = context.getSystemService(KeyguardManager.class);
        return power != null && power.isInteractive() && (keyguard == null || !keyguard.isKeyguardLocked());
    }

    /** Stop ringing. Returns true if it was still ringing (so the call was missed if nobody answered). */
    static boolean cancel(Context context, String callId) {
        if (callId == null) return false;
        int id = notificationId(callId);
        boolean wasRinging = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            for (StatusBarNotification active : context.getSystemService(NotificationManager.class).getActiveNotifications()) {
                if (active.getId() == id) wasRinging = true;
            }
        }
        NotificationManagerCompat.from(context).cancel(id);
        return wasRinging;
    }

    static void showMissed(Context context, String callId, String caller, String chatId, boolean video) {
        ensureChannels(context);
        String name = caller == null || caller.isEmpty() ? "Someone" : caller;
        PendingIntent open = activityIntent(context, "open", callId, name, chatId, notificationId(callId) + 3);
        Notification notification = new NotificationCompat.Builder(context, MISSED_CHANNEL)
            .setSmallIcon(R.drawable.ic_launcher_brand_foreground)
            .setColor(0xFF6366F1)
            .setContentTitle(video ? "Missed video call" : "Missed voice call")
            .setContentText(name)
            .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
            .setAutoCancel(true)
            .setContentIntent(open)
            .build();
        try {
            NotificationManagerCompat.from(context).notify(("missed:" + callId).hashCode(), notification);
        } catch (SecurityException ignored) {
            // Notification permission not granted.
        }
    }

    private static PendingIntent activityIntent(Context context, String action, String callId, String caller, String chatId, int requestCode) {
        Intent intent = new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(EXTRA_ACTION, action)
            .putExtra(EXTRA_CALL_ID, callId)
            .putExtra(EXTRA_CALLER, caller)
            .putExtra(EXTRA_CHAT_ID, chatId);
        return PendingIntent.getActivity(context, requestCode, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
