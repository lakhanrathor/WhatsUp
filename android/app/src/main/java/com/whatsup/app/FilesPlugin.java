package com.whatsup.app;

import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * Open or save a received document (v1.0.7+). The web app decrypts it and hands
 * over the bytes; a WebView can't download a blob on its own.
 *
 *   open — a private temporary copy, shown in whichever app the user picks
 *          (only that app is granted read access, and only to this file).
 *   save — a copy in Downloads/WhatsNew, visible in the Files app.
 */
@CapacitorPlugin(name = "Files")
public class FilesPlugin extends Plugin {

    private static final String OPEN_DIR = "opened"; // inside the app's private cache

    @PluginMethod
    public void open(PluginCall call) {
        try {
            String name = safeName(call.getString("name"));
            String mime = mimeOf(call);
            byte[] bytes = Base64.decode(call.getString("data", ""), Base64.DEFAULT);

            // Keep only the file being opened: older decrypted copies are removed.
            File dir = new File(getContext().getCacheDir(), OPEN_DIR);
            File[] old = dir.listFiles();
            if (old != null) for (File file : old) file.delete();
            if (!dir.exists() && !dir.mkdirs()) throw new Exception("Couldn't prepare the file.");

            File file = new File(dir, name);
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(bytes);
            }

            Context context = getContext();
            Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", file);
            Intent view = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, mime)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                getActivity().startActivity(view); // Android asks which app if there's more than one
            } catch (ActivityNotFoundException none) {
                call.reject("No app on this phone can open this kind of file. Save it instead.");
                return;
            }
            call.resolve();
        } catch (Exception error) {
            call.reject(error.getMessage() != null ? error.getMessage() : "Couldn't open the file.");
        }
    }

    @PluginMethod
    public void save(PluginCall call) {
        try {
            String name = safeName(call.getString("name"));
            String mime = mimeOf(call);
            byte[] bytes = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
            String where;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = getContext().getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, name); // Android adds " (1)" on a clash
                values.put(MediaStore.Downloads.MIME_TYPE, mime);
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/WhatsNew");
                Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) throw new Exception("Couldn't create the file in Downloads.");
                try (OutputStream out = resolver.openOutputStream(uri)) {
                    if (out == null) throw new Exception("Couldn't write to Downloads.");
                    out.write(bytes);
                }
                where = "Downloads/WhatsNew";
            } else {
                // Android 8–9: the app's own Downloads folder (no storage permission needed).
                File dir = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (dir == null) throw new Exception("Storage isn't available.");
                try (FileOutputStream out = new FileOutputStream(new File(dir, name))) {
                    out.write(bytes);
                }
                where = "Android/data/" + getContext().getPackageName() + "/files/Download";
            }

            JSObject result = new JSObject();
            result.put("folder", where);
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage() != null ? error.getMessage() : "Couldn't save the file.");
        }
    }

    private static String mimeOf(PluginCall call) {
        String mime = call.getString("mimeType");
        return mime == null || mime.isEmpty() ? "application/octet-stream" : mime;
    }

    /** A plain file name: no folders, nothing that could escape the target directory. */
    private static String safeName(String raw) {
        String name = raw == null ? "" : raw.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        if (name.isEmpty() || name.equals(".") || name.equals("..")) name = "file";
        return name.length() > 120 ? name.substring(name.length() - 120) : name;
    }
}
