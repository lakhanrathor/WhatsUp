package com.whatsup.app;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PermissionState;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * Open or save a received document (v1.0.7+). The web app decrypts it and hands
 * over the bytes; a WebView can't download a blob on its own.
 *
 *   open — a private temporary copy, shown in whichever app the user picks
 *          (only that app is granted read access, and only to this file).
 *   save — photos in Pictures/WhatsNew and videos in Movies/WhatsNew, so the
 *          Gallery shows them; other files in Downloads/WhatsNew (Files app).
 */
@CapacitorPlugin(
    name = "Files",
    // Android 8–9 only: writing photos/videos to the shared Pictures/Movies folders.
    permissions = @Permission(alias = "storage", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE })
)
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
        String mime = mimeOf(call);
        boolean legacy = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q;
        if (legacy && galleryFolder(mime) != null && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storageAnswered");
            return;
        }
        try {
            String name = safeName(call.getString("name"));
            byte[] bytes = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
            String gallery = galleryFolder(mime);
            String where;

            if (!legacy) {
                Uri collection = mime.startsWith("video/") ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                    : mime.startsWith("image/") ? MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                    : MediaStore.Downloads.EXTERNAL_CONTENT_URI;
                where = (gallery != null ? gallery : Environment.DIRECTORY_DOWNLOADS) + "/WhatsNew";
                ContentResolver resolver = getContext().getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, name); // Android adds " (1)" on a clash
                values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, where);
                Uri uri = resolver.insert(collection, values);
                if (uri == null) throw new Exception("Couldn't create the file.");
                try (OutputStream out = resolver.openOutputStream(uri)) {
                    if (out == null) throw new Exception("Couldn't write the file.");
                    out.write(bytes);
                }
            } else if (gallery != null) {
                // Android 8–9: shared Pictures/Movies folder, then tell the Gallery about it.
                File dir = new File(Environment.getExternalStoragePublicDirectory(gallery), "WhatsNew");
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("Storage isn't available.");
                File file = uniqueFile(dir, name);
                try (FileOutputStream out = new FileOutputStream(file)) {
                    out.write(bytes);
                }
                MediaScannerConnection.scanFile(getContext(), new String[] { file.getAbsolutePath() }, new String[] { mime }, null);
                where = gallery + "/WhatsNew";
            } else {
                // Android 8–9 documents: the app's own Downloads folder (no storage permission needed).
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

    @PermissionCallback
    private void storageAnswered(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) save(call);
        else call.reject("Allow storage access to save photos and videos to the gallery.");
    }

    /** Pictures or Movies for media the Gallery should show; null for everything else. */
    private static String galleryFolder(String mime) {
        if (mime.startsWith("image/")) return Environment.DIRECTORY_PICTURES;
        if (mime.startsWith("video/")) return Environment.DIRECTORY_MOVIES;
        return null;
    }

    /** "photo.jpg" → "photo (1).jpg" if taken, so a second save never overwrites the first. */
    private static File uniqueFile(File dir, String name) {
        File file = new File(dir, name);
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int n = 1; file.exists(); n++) file = new File(dir, base + " (" + n + ")" + ext);
        return file;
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
