package dev.arco.recorder

import android.Manifest
import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File

@InvokeArg
class SharedFileArgs {
  lateinit var path: String
  var mimeType: String = "audio/wav"
}

/**
 * Android services for the Rust side (`src-tauri/src/commands/mobile.rs`): the RECORD_AUDIO
 * runtime permission (via the inherited `requestPermissions` command), the share sheet and
 * saving exports into the public Downloads folder.
 */
@TauriPlugin(
  permissions = [
    Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone")
  ]
)
class ArcoPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun shareFile(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(SharedFileArgs::class.java)
      val file = File(args.path)
      val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
      val send = Intent(Intent.ACTION_SEND).apply {
        type = args.mimeType
        putExtra(Intent.EXTRA_STREAM, uri)
        putExtra(Intent.EXTRA_TITLE, file.name)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      val chooser = Intent.createChooser(send, file.name).apply {
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      activity.runOnUiThread { activity.startActivity(chooser) }
      invoke.resolve()
    } catch (e: Exception) {
      invoke.reject("No se pudo compartir el archivo: ${e.message}")
    }
  }

  @Command
  fun saveToDownloads(invoke: Invoke) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      invoke.reject("Guardar en Descargas requiere Android 10 o superior; usa Compartir.")
      return
    }
    try {
      val args = invoke.parseArgs(SharedFileArgs::class.java)
      val file = File(args.path)
      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, file.name)
        put(MediaStore.MediaColumns.MIME_TYPE, args.mimeType)
        put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Arco")
      }
      val resolver = activity.contentResolver
      val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
        ?: throw IllegalStateException("MediaStore rechazó el archivo")
      val out = resolver.openOutputStream(uri)
        ?: throw IllegalStateException("No se pudo abrir el destino")
      out.use { dst -> file.inputStream().use { src -> src.copyTo(dst) } }
      invoke.resolve(JSObject().put("location", "Descargas/Arco/${file.name}"))
    } catch (e: Exception) {
      invoke.reject("No se pudo guardar en Descargas: ${e.message}")
    }
  }
}
