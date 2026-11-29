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
  var subDir: String? = null
}

@InvokeArg
class RenderCellArgs {
  lateinit var videoPath: String
  var x: Int = 0
  var y: Int = 0
  var width: Int = 2
  var height: Int = 2
  var trimStartMs: Double = 0.0
  var padStartMs: Double = 0.0
  var mirrored: Boolean = false
  var label: String? = null
}

@InvokeArg
class RenderVideoArgs {
  lateinit var outputPath: String
  var width: Int = 1080
  var height: Int = 1920
  var fps: Int = 30
  var durationSecs: Double = 1.0
  var borderColor: String = "#111215"
  var audioWavPath: String? = null
  var cells: Array<RenderCellArgs> = emptyArray()
}

/**
 * Android services for the Rust side (`src-tauri/src/commands/mobile.rs`):
 * - Runtime RECORD_AUDIO & CAMERA permissions (via inherited `requestPermissions`),
 * - Share sheet and Downloads saving for WAV & MP4 exports,
 * - Hardware-accelerated MP4 collage / synchronized track rendering via MediaCodec + EGL.
 */
@TauriPlugin(
  permissions = [
    Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone"),
    Permission(strings = [Manifest.permission.CAMERA], alias = "camera"),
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
      val cleanSub = args.subDir?.trim()?.replace(Regex("[^\\p{L}\\p{N}_\\- ]"), "")?.take(48)
      val relPath = if (!cleanSub.isNullOrEmpty()) {
        "${Environment.DIRECTORY_DOWNLOADS}/Arco/$cleanSub"
      } else {
        "${Environment.DIRECTORY_DOWNLOADS}/Arco"
      }
      val displayRel = if (!cleanSub.isNullOrEmpty()) {
        "Descargas/Arco/$cleanSub/${file.name}"
      } else {
        "Descargas/Arco/${file.name}"
      }
      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, file.name)
        put(MediaStore.MediaColumns.MIME_TYPE, args.mimeType)
        put(MediaStore.MediaColumns.RELATIVE_PATH, relPath)
      }
      val resolver = activity.contentResolver
      val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
        ?: throw IllegalStateException("MediaStore rechazó el archivo")
      val out = resolver.openOutputStream(uri)
        ?: throw IllegalStateException("No se pudo abrir el destino")
      out.use { dst -> file.inputStream().use { src -> src.copyTo(dst) } }
      invoke.resolve(JSObject().put("location", displayRel))
    } catch (e: Exception) {
      invoke.reject("No se pudo guardar en Descargas: ${e.message}")
    }
  }

  @Command
  fun renderVideo(invoke: Invoke) {
    val args = try {
      invoke.parseArgs(RenderVideoArgs::class.java)
    } catch (e: Exception) {
      invoke.reject("Parámetros de render inválidos: ${e.message}")
      return
    }

    val spec = VideoRenderSpec(
      outputPath = args.outputPath,
      width = args.width,
      height = args.height,
      fps = args.fps,
      durationSecs = args.durationSecs,
      borderColor = args.borderColor,
      audioWavPath = args.audioWavPath,
      cells = args.cells.map { c ->
        VideoRenderCell(
          videoPath = c.videoPath,
          x = c.x,
          y = c.y,
          width = c.width,
          height = c.height,
          trimStartMs = c.trimStartMs,
          padStartMs = c.padStartMs,
          mirrored = c.mirrored,
          label = c.label,
        )
      }
    )

    Thread({
      try {
        VideoExportEngine.render(spec)
        invoke.resolve(JSObject().put("ok", true))
      } catch (e: Exception) {
        invoke.reject("Error renderizando vídeo en Android: ${e.message}")
      }
    }, "arco-video-render").start()
  }
}
