package dev.arco.recorder

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.SurfaceTexture
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLExt
import android.opengl.EGLSurface
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.opengl.GLUtils
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import java.io.File
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

data class VideoRenderCell(
  val videoPath: String,
  val x: Int,
  val y: Int,
  val width: Int,
  val height: Int,
  val trimStartMs: Double,
  val padStartMs: Double,
  val mirrored: Boolean,
  val label: String?,
)

data class VideoRenderSpec(
  val outputPath: String,
  val width: Int,
  val height: Int,
  val fps: Int,
  val durationSecs: Double,
  val borderColor: String,
  val audioWavPath: String?,
  val cells: List<VideoRenderCell>,
)

/**
 * Hardware-accelerated MP4 compositor & single-track synchronizer built on Android's native
 * MediaExtractor + MediaCodec + EGL14/GLES20 + MediaMuxer stack (zero FFmpeg APK bloat).
 */
object VideoExportEngine {
  private const val EGL_RECORDABLE_ANDROID = 0x3142
  private const val TIMEOUT_US = 10_000L

  private data class EncodedAudio(
    val format: MediaFormat,
    val packets: List<Pair<ByteArray, MediaCodec.BufferInfo>>,
  )

  fun render(spec: VideoRenderSpec) {
    require(spec.cells.isNotEmpty()) { "No hay pistas de vídeo para renderizar." }
    val width = (spec.width.coerceAtLeast(2)) and 1.inv()
    val height = (spec.height.coerceAtLeast(2)) and 1.inv()
    val fps = spec.fps.coerceIn(24, 60)
    val totalFrames = max(1, (spec.durationSecs.coerceAtLeast(0.1) * fps).roundToInt())
    val frameDurationUs = 1_000_000L / fps

    // Pre-encode WAV mixdown to AAC so both video & audio tracks are ready for MediaMuxer.start().
    val encodedAudio = spec.audioWavPath?.let { path ->
      val wavFile = File(path)
      if (wavFile.isFile) encodeWavToAac(wavFile) else null
    }

    val outFile = File(spec.outputPath)
    outFile.parentFile?.mkdirs()

    val videoFormat = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
      setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
      setInteger(MediaFormat.KEY_BIT_RATE, if (width * height >= 1920 * 1080) 8_000_000 else 6_000_000)
      setInteger(MediaFormat.KEY_FRAME_RATE, fps)
      setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
    }

    val encoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
    var inputSurface: Surface? = null
    var egl: EglContextHolder? = null
    val decoders = ArrayList<CellDecoder>()
    val labelTextures = ArrayList<LabelOverlay?>()
    var muxer: MediaMuxer? = null
    var muxerStarted = false

    try {
      encoder.configure(videoFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
      inputSurface = encoder.createInputSurface()
      encoder.start()

      egl = EglContextHolder(inputSurface)
      egl.makeCurrent()
      val oesProgram = OesQuadProgram()
      val rgbaProgram = RgbaQuadProgram()

      for (cell in spec.cells) {
        decoders.add(CellDecoder(cell))
        labelTextures.add(cell.label?.takeIf { it.isNotBlank() }?.let { createLabelOverlay(it, cell.width, cell.height) })
      }

      muxer = MediaMuxer(outFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
      var videoTrackIndex = -1
      var audioTrackIndex = -1
      val bufferInfo = MediaCodec.BufferInfo()

      fun drainEncoder(endOfStream: Boolean) {
        if (endOfStream) encoder.signalEndOfInputStream()
        while (true) {
          val outIdx = encoder.dequeueOutputBuffer(bufferInfo, TIMEOUT_US)
          when {
            outIdx == MediaCodec.INFO_TRY_AGAIN_LATER -> {
              if (!endOfStream) break
            }
            outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
              videoTrackIndex = muxer!!.addTrack(encoder.outputFormat)
              if (encodedAudio != null) {
                audioTrackIndex = muxer!!.addTrack(encodedAudio.format)
              }
              muxer!!.start()
              muxerStarted = true
            }
            outIdx >= 0 -> {
              val encodedData = encoder.getOutputBuffer(outIdx)
              if (encodedData != null && bufferInfo.size > 0 &&
                (bufferInfo.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0 &&
                muxerStarted
              ) {
                encodedData.position(bufferInfo.offset)
                encodedData.limit(bufferInfo.offset + bufferInfo.size)
                muxer!!.writeSampleData(videoTrackIndex, encodedData, bufferInfo)
              }
              encoder.releaseOutputBuffer(outIdx, false)
              if ((bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
            }
          }
        }
      }

      val bgRgb = parseHexRgb(spec.borderColor)

      for (frame in 0 until totalFrames) {
        val timelineUs = frame * frameDurationUs
        GLES20.glViewport(0, 0, width, height)
        GLES20.glClearColor(bgRgb[0], bgRgb[1], bgRgb[2], 1.0f)
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)

        for (i in spec.cells.indices) {
          val cell = spec.cells[i]
          val decoder = decoders[i]
          val padUs = (cell.padStartMs * 1000.0).toLong()
          val trimUs = (cell.trimStartMs * 1000.0).toLong()

          val glY = height - cell.y - cell.height
          GLES20.glViewport(cell.x, glY, cell.width, cell.height)

          if (timelineUs < padUs) {
            // Leading pad before clip start: render black cell inside the border frame.
            GLES20.glEnable(GLES20.GL_SCISSOR_TEST)
            GLES20.glScissor(cell.x, glY, cell.width, cell.height)
            GLES20.glClearColor(0f, 0f, 0f, 1f)
            GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
            GLES20.glDisable(GLES20.GL_SCISSOR_TEST)
            continue
          }

          val sourceUs = (timelineUs - padUs) + trimUs
          decoder.advanceTo(sourceUs)
          if (decoder.hasFrame) {
            oesProgram.draw(
              texId = decoder.textureId,
              texMatrix = decoder.texMatrix,
              srcAspect = decoder.displayAspect,
              dstAspect = cell.width.toFloat() / max(1, cell.height).toFloat(),
              mirrored = cell.mirrored,
            )
          }

          val overlay = labelTextures[i]
          if (overlay != null) {
            val margin = 16
            val lx = cell.x + margin
            val ly = glY + margin
            val lw = min(overlay.width, max(2, cell.width - margin * 2))
            val lh = min(overlay.height, max(2, cell.height - margin * 2))
            GLES20.glViewport(lx, ly, lw, lh)
            GLES20.glEnable(GLES20.GL_BLEND)
            GLES20.glBlendFunc(GLES20.GL_SRC_ALPHA, GLES20.GL_ONE_MINUS_SRC_ALPHA)
            rgbaProgram.draw(overlay.textureId)
            GLES20.glDisable(GLES20.GL_BLEND)
          }
        }

        egl.setPresentationTime(timelineUs * 1000L)
        egl.swapBuffers()
        drainEncoder(false)
      }

      drainEncoder(true)

      if (muxerStarted && encodedAudio != null && audioTrackIndex >= 0) {
        val maxAudioUs = (spec.durationSecs * 1_000_000.0).toLong() + 50_000L
        for ((bytes, info) in encodedAudio.packets) {
          if (info.presentationTimeUs > maxAudioUs) break
          muxer.writeSampleData(audioTrackIndex, ByteBuffer.wrap(bytes), info)
        }
      }
    } finally {
      for (overlay in labelTextures) {
        overlay?.release()
      }
      for (decoder in decoders) {
        decoder.release()
      }
      try {
        if (muxerStarted) muxer?.stop()
      } catch (_: Exception) {
      }
      try {
        muxer?.release()
      } catch (_: Exception) {
      }
      egl?.release()
      try {
        inputSurface?.release()
      } catch (_: Exception) {
      }
      try {
        encoder.stop()
      } catch (_: Exception) {
      }
      try {
        encoder.release()
      } catch (_: Exception) {
      }
    }
  }

  private fun parseHexRgb(hex: String): FloatArray {
    val clean = hex.trim().removePrefix("#")
    if (clean.length != 6) return floatArrayOf(0.067f, 0.071f, 0.082f)
    return try {
      val value = clean.toInt(16)
      floatArrayOf(
        ((value shr 16) and 0xFF) / 255f,
        ((value shr 8) and 0xFF) / 255f,
        (value and 0xFF) / 255f,
      )
    } catch (_: NumberFormatException) {
      floatArrayOf(0.067f, 0.071f, 0.082f)
    }
  }

  /** Decodes a 16/24/32-bit PCM WAV file into 16-bit LE stereo PCM and encodes AAC 48 kHz via MediaCodec. */
  private fun encodeWavToAac(wavFile: File): EncodedAudio {
    val pcm16 = readWavAsPcm16(wavFile)
    val format = MediaFormat.createAudioFormat(
      MediaFormat.MIMETYPE_AUDIO_AAC,
      pcm16.sampleRate,
      pcm16.channels,
    ).apply {
      setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
      setInteger(MediaFormat.KEY_BIT_RATE, 192_000)
      setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16_384)
    }

    val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
    val packets = ArrayList<Pair<ByteArray, MediaCodec.BufferInfo>>()
    var outputFormat: MediaFormat? = null

    try {
      codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
      codec.start()

      val totalBytes = pcm16.bytes.size
      val bytesPerFrame = pcm16.channels * 2
      var offset = 0
      var framesFed = 0L
      var inputDone = false
      var outputDone = false
      val info = MediaCodec.BufferInfo()

      while (!outputDone) {
        if (!inputDone) {
          val inIdx = codec.dequeueInputBuffer(TIMEOUT_US)
          if (inIdx >= 0) {
            val inBuf = codec.getInputBuffer(inIdx)!!
            inBuf.clear()
            if (offset >= totalBytes) {
              codec.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              val chunk = min(inBuf.capacity(), totalBytes - offset)
              val alignedChunk = (chunk / bytesPerFrame) * bytesPerFrame
              inBuf.put(pcm16.bytes, offset, alignedChunk)
              val ptsUs = (framesFed * 1_000_000L) / pcm16.sampleRate
              codec.queueInputBuffer(inIdx, 0, alignedChunk, ptsUs, 0)
              offset += alignedChunk
              framesFed += alignedChunk / bytesPerFrame
            }
          }
        }

        val outIdx = codec.dequeueOutputBuffer(info, TIMEOUT_US)
        when {
          outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
            outputFormat = codec.outputFormat
          }
          outIdx >= 0 -> {
            val outBuf = codec.getOutputBuffer(outIdx)
            if (outBuf != null && info.size > 0 &&
              (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0
            ) {
              val data = ByteArray(info.size)
              outBuf.position(info.offset)
              outBuf.get(data)
              val copyInfo = MediaCodec.BufferInfo().apply {
                set(0, info.size, info.presentationTimeUs, info.flags)
              }
              packets.add(data to copyInfo)
            }
            codec.releaseOutputBuffer(outIdx, false)
            if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
              outputDone = true
            }
          }
        }
      }
    } finally {
      try {
        codec.stop()
      } catch (_: Exception) {
      }
      try {
        codec.release()
      } catch (_: Exception) {
      }
    }

    val finalFormat = outputFormat ?: throw IllegalStateException("El codificador AAC no devolvió formato de salida.")
    return EncodedAudio(finalFormat, packets)
  }

  private data class Pcm16Data(val sampleRate: Int, val channels: Int, val bytes: ByteArray)

  private fun readWavAsPcm16(file: File): Pcm16Data {
    val all = FileInputStream(file).use { it.readBytes() }
    require(all.size >= 44) { "Archivo WAV demasiado corto." }
    val bb = ByteBuffer.wrap(all).order(ByteOrder.LITTLE_ENDIAN)
    var pos = 12
    var audioFormat = 1
    var channels = 2
    var sampleRate = 48_000
    var bitsPerSample = 24
    var dataOffset = 44
    var dataSize = all.size - 44

    while (pos + 8 <= all.size) {
      val id = String(all, pos, 4, Charsets.US_ASCII)
      val size = bb.getInt(pos + 4)
      val body = pos + 8
      if (id == "fmt " && body + 16 <= all.size) {
        audioFormat = bb.getShort(body).toInt() and 0xFFFF
        channels = (bb.getShort(body + 2).toInt() and 0xFFFF).coerceAtLeast(1)
        sampleRate = bb.getInt(body + 4).coerceAtLeast(8_000)
        bitsPerSample = bb.getShort(body + 14).toInt() and 0xFFFF
        // WAVE_FORMAT_EXTENSIBLE (0xFFFE, written by hound for >16-bit WAV) stores the real tag in SubFormat[0..2].
        if (audioFormat == 0xFFFE && size >= 40 && body + 26 <= all.size) {
          audioFormat = bb.getShort(body + 24).toInt() and 0xFFFF
        }
      } else if (id == "data") {
        dataOffset = body
        dataSize = min(size, all.size - body).coerceAtLeast(0)
        break
      }
      pos = body + size + (size and 1)
    }

    if (audioFormat == 1 && bitsPerSample == 16) {
      return Pcm16Data(sampleRate, channels, all.copyOfRange(dataOffset, dataOffset + dataSize))
    }

    if (audioFormat == 1 && bitsPerSample == 24) {
      val sampleCount = dataSize / 3
      val out = ByteArray(sampleCount * 2)
      var src = dataOffset
      var dst = 0
      for (i in 0 until sampleCount) {
        // Take top 16 bits of 24-bit signed little-endian PCM (bytes 1 and 2).
        out[dst++] = all[src + 1]
        out[dst++] = all[src + 2]
        src += 3
      }
      return Pcm16Data(sampleRate, channels, out)
    }

    if (audioFormat == 1 && bitsPerSample == 32) {
      val sampleCount = dataSize / 4
      val out = ByteArray(sampleCount * 2)
      var src = dataOffset
      var dst = 0
      for (i in 0 until sampleCount) {
        out[dst++] = all[src + 2]
        out[dst++] = all[src + 3]
        src += 4
      }
      return Pcm16Data(sampleRate, channels, out)
    }

    if (audioFormat == 3 && bitsPerSample == 32) {
      val sampleCount = dataSize / 4
      val out = ByteArray(sampleCount * 2)
      val outBuf = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
      for (i in 0 until sampleCount) {
        val raw = bb.getFloat(dataOffset + i * 4)
        val f = if (raw.isFinite()) raw.coerceIn(-1f, 1f) else 0f
        outBuf.putShort((f * 32767f).roundToInt().toShort())
      }
      return Pcm16Data(sampleRate, channels, out)
    }

    throw IllegalArgumentException(
      "Formato WAV no soportado (format=0x${audioFormat.toString(16)}, bits=$bitsPerSample)."
    )
  }

  private class CellDecoder(cell: VideoRenderCell) {
    val textureId: Int
    val texMatrix = FloatArray(16)
    val displayAspect: Float
    var hasFrame = false
      private set

    private val extractor = MediaExtractor()
    private val decoder: MediaCodec
    private val surfaceTexture: SurfaceTexture
    private val surface: Surface
    private val callbackThread = HandlerThread("arco-st-${cell.x}-${cell.y}")
    private val frameLock = Object()
    private var frameAvailable = false
    private var inputEos = false
    private var outputEos = false
    private var lastPtsUs = Long.MIN_VALUE
    private val info = MediaCodec.BufferInfo()

    init {
      extractor.setDataSource(cell.videoPath)
      var videoTrack = -1
      var format: MediaFormat? = null
      for (i in 0 until extractor.trackCount) {
        val f = extractor.getTrackFormat(i)
        val mime = f.getString(MediaFormat.KEY_MIME) ?: continue
        if (mime.startsWith("video/")) {
          videoTrack = i
          format = f
          break
        }
      }
      require(videoTrack >= 0 && format != null) { "Sin pista de vídeo en ${cell.videoPath}" }
      extractor.selectTrack(videoTrack)

      val srcW = format.getInteger(MediaFormat.KEY_WIDTH).coerceAtLeast(2)
      val srcH = format.getInteger(MediaFormat.KEY_HEIGHT).coerceAtLeast(2)
      val rotation = if (format.containsKey(MediaFormat.KEY_ROTATION)) {
        format.getInteger(MediaFormat.KEY_ROTATION)
      } else {
        0
      }
      displayAspect = if (rotation == 90 || rotation == 270) {
        srcH.toFloat() / srcW.toFloat()
      } else {
        srcW.toFloat() / srcH.toFloat()
      }

      if (cell.trimStartMs > 0.5) {
        extractor.seekTo((cell.trimStartMs * 1000.0).toLong(), MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
      }

      val texIds = IntArray(1)
      GLES20.glGenTextures(1, texIds, 0)
      textureId = texIds[0]
      GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)

      callbackThread.start()
      surfaceTexture = SurfaceTexture(textureId)
      surfaceTexture.setOnFrameAvailableListener(
        {
          synchronized(frameLock) {
            frameAvailable = true
            frameLock.notifyAll()
          }
        },
        Handler(callbackThread.looper),
      )
      surface = Surface(surfaceTexture)

      val mime = format.getString(MediaFormat.KEY_MIME)!!
      decoder = MediaCodec.createDecoderByType(mime)
      decoder.configure(format, surface, null, 0)
      decoder.start()
    }

    fun advanceTo(targetUs: Long) {
      if (outputEos || (hasFrame && lastPtsUs >= targetUs)) return
      var attempts = 0
      while (!outputEos && attempts < 240) {
        attempts++
        if (!inputEos) {
          val inIdx = decoder.dequeueInputBuffer(TIMEOUT_US)
          if (inIdx >= 0) {
            val inBuf = decoder.getInputBuffer(inIdx)!!
            val sampleSize = extractor.readSampleData(inBuf, 0)
            if (sampleSize < 0) {
              decoder.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputEos = true
            } else {
              decoder.queueInputBuffer(inIdx, 0, sampleSize, extractor.sampleTime, 0)
              extractor.advance()
            }
          }
        }

        val outIdx = decoder.dequeueOutputBuffer(info, TIMEOUT_US)
        if (outIdx >= 0) {
          val isEos = (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0
          val pts = info.presentationTimeUs
          val shouldRender = !isEos && (pts >= targetUs || !hasFrame)
          if (shouldRender) {
            synchronized(frameLock) { frameAvailable = false }
          }
          decoder.releaseOutputBuffer(outIdx, shouldRender)
          if (shouldRender) {
            waitForFrame()
            surfaceTexture.updateTexImage()
            surfaceTexture.getTransformMatrix(texMatrix)
            lastPtsUs = pts
            hasFrame = true
          }
          if (isEos) {
            outputEos = true
            break
          }
          if (hasFrame && lastPtsUs >= targetUs) break
        }
      }
    }

    private fun waitForFrame() {
      val deadline = System.currentTimeMillis() + 300L
      synchronized(frameLock) {
        while (!frameAvailable) {
          val remaining = deadline - System.currentTimeMillis()
          if (remaining <= 0) break
          try {
            frameLock.wait(remaining)
          } catch (_: InterruptedException) {
            break
          }
        }
        frameAvailable = false
      }
    }

    fun release() {
      try {
        decoder.stop()
      } catch (_: Exception) {
      }
      try {
        decoder.release()
      } catch (_: Exception) {
      }
      try {
        extractor.release()
      } catch (_: Exception) {
      }
      try {
        surface.release()
      } catch (_: Exception) {
      }
      try {
        surfaceTexture.release()
      } catch (_: Exception) {
      }
      try {
        callbackThread.quitSafely()
      } catch (_: Exception) {
      }
      GLES20.glDeleteTextures(1, intArrayOf(textureId), 0)
    }
  }

  private class LabelOverlay(val textureId: Int, val width: Int, val height: Int) {
    fun release() {
      GLES20.glDeleteTextures(1, intArrayOf(textureId), 0)
    }
  }

  private fun createLabelOverlay(text: String, cellW: Int, cellH: Int): LabelOverlay {
    val fontSize = (min(cellW, cellH) / 18f).coerceIn(18f, 36f)
    val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.WHITE
      textSize = fontSize
      isFakeBoldText = true
    }
    val padX = (fontSize * 0.6f).roundToInt()
    val padY = (fontSize * 0.35f).roundToInt()
    val textWidth = textPaint.measureText(text).roundToInt()
    val fm = textPaint.fontMetrics
    val textHeight = (fm.descent - fm.ascent).roundToInt()
    val bmpW = (textWidth + padX * 2).coerceAtLeast(16)
    val bmpH = (textHeight + padY * 2).coerceAtLeast(16)

    val bitmap = Bitmap.createBitmap(bmpW, bmpH, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.argb(150, 12, 13, 16)
    }
    canvas.drawRoundRect(RectF(0f, 0f, bmpW.toFloat(), bmpH.toFloat()), 10f, 10f, bgPaint)
    canvas.drawText(text, padX.toFloat(), padY - fm.ascent, textPaint)

    val texIds = IntArray(1)
    GLES20.glGenTextures(1, texIds, 0)
    val texId = texIds[0]
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texId)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
    GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, bitmap, 0)
    bitmap.recycle()

    return LabelOverlay(texId, bmpW, bmpH)
  }

  private class EglContextHolder(surface: Surface) {
    private val display: EGLDisplay
    private val context: EGLContext
    private val eglSurface: EGLSurface

    init {
      display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
      val version = IntArray(2)
      check(EGL14.eglInitialize(display, version, 0, version, 1)) { "eglInitialize failed" }
      val attribList = intArrayOf(
        EGL14.EGL_RED_SIZE, 8,
        EGL14.EGL_GREEN_SIZE, 8,
        EGL14.EGL_BLUE_SIZE, 8,
        EGL14.EGL_ALPHA_SIZE, 8,
        EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
        EGL_RECORDABLE_ANDROID, 1,
        EGL14.EGL_NONE,
      )
      val configs = arrayOfNulls<EGLConfig>(1)
      val numConfigs = IntArray(1)
      check(EGL14.eglChooseConfig(display, attribList, 0, configs, 0, 1, numConfigs, 0)) {
        "eglChooseConfig failed"
      }
      val ctxAttribs = intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE)
      context = EGL14.eglCreateContext(display, configs[0], EGL14.EGL_NO_CONTEXT, ctxAttribs, 0)
      eglSurface = EGL14.eglCreateWindowSurface(display, configs[0], surface, intArrayOf(EGL14.EGL_NONE), 0)
    }

    fun makeCurrent() {
      check(EGL14.eglMakeCurrent(display, eglSurface, eglSurface, context)) { "eglMakeCurrent failed" }
    }

    fun setPresentationTime(ns: Long) {
      EGLExt.eglPresentationTimeANDROID(display, eglSurface, ns)
    }

    fun swapBuffers() {
      EGL14.eglSwapBuffers(display, eglSurface)
    }

    fun release() {
      EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
      EGL14.eglDestroySurface(display, eglSurface)
      EGL14.eglDestroyContext(display, context)
      EGL14.eglReleaseThread()
      EGL14.eglTerminate(display)
    }
  }

  private class OesQuadProgram {
    private val program: Int
    private val aPos: Int
    private val aTex: Int
    private val uTexMatrix: Int
    private val uCropScale: Int
    private val uCropOffset: Int
    private val uMirror: Int
    private val quadBuf: FloatBuffer = makeQuadBuffer()

    init {
      val vs = """
        attribute vec2 aPos;
        attribute vec2 aTex;
        uniform mat4 uTexMatrix;
        uniform vec2 uCropScale;
        uniform vec2 uCropOffset;
        uniform float uMirror;
        varying vec2 vTex;
        void main() {
          gl_Position = vec4(aPos, 0.0, 1.0);
          vec2 uv = aTex;
          if (uMirror > 0.5) {
            uv.x = 1.0 - uv.x;
          }
          uv = uv * uCropScale + uCropOffset;
          vTex = (uTexMatrix * vec4(uv, 0.0, 1.0)).xy;
        }
      """.trimIndent()
      val fs = """
        #extension GL_OES_EGL_image_external : require
        precision mediump float;
        varying vec2 vTex;
        uniform samplerExternalOES sTex;
        void main() {
          gl_FragColor = texture2D(sTex, vTex);
        }
      """.trimIndent()
      program = linkProgram(vs, fs)
      aPos = GLES20.glGetAttribLocation(program, "aPos")
      aTex = GLES20.glGetAttribLocation(program, "aTex")
      uTexMatrix = GLES20.glGetUniformLocation(program, "uTexMatrix")
      uCropScale = GLES20.glGetUniformLocation(program, "uCropScale")
      uCropOffset = GLES20.glGetUniformLocation(program, "uCropOffset")
      uMirror = GLES20.glGetUniformLocation(program, "uMirror")
    }

    fun draw(texId: Int, texMatrix: FloatArray, srcAspect: Float, dstAspect: Float, mirrored: Boolean) {
      // Center-crop cover fill: crop whichever axis overflows the cell aspect ratio.
      val scaleX: Float
      val scaleY: Float
      if (srcAspect > dstAspect) {
        scaleX = dstAspect / srcAspect
        scaleY = 1f
      } else {
        scaleX = 1f
        scaleY = srcAspect / dstAspect
      }
      val offsetX = (1f - scaleX) * 0.5f
      val offsetY = (1f - scaleY) * 0.5f

      GLES20.glUseProgram(program)
      GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
      GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, texId)
      GLES20.glUniformMatrix4fv(uTexMatrix, 1, false, texMatrix, 0)
      GLES20.glUniform2f(uCropScale, scaleX, scaleY)
      GLES20.glUniform2f(uCropOffset, offsetX, offsetY)
      GLES20.glUniform1f(uMirror, if (mirrored) 1f else 0f)
      drawQuad(quadBuf, aPos, aTex)
    }
  }

  private class RgbaQuadProgram {
    private val program: Int
    private val aPos: Int
    private val aTex: Int
    private val quadBuf: FloatBuffer = makeQuadBuffer(flipY = true)

    init {
      val vs = """
        attribute vec2 aPos;
        attribute vec2 aTex;
        varying vec2 vTex;
        void main() {
          gl_Position = vec4(aPos, 0.0, 1.0);
          vTex = aTex;
        }
      """.trimIndent()
      val fs = """
        precision mediump float;
        varying vec2 vTex;
        uniform sampler2D sTex;
        void main() {
          gl_FragColor = texture2D(sTex, vTex);
        }
      """.trimIndent()
      program = linkProgram(vs, fs)
      aPos = GLES20.glGetAttribLocation(program, "aPos")
      aTex = GLES20.glGetAttribLocation(program, "aTex")
    }

    fun draw(texId: Int) {
      GLES20.glUseProgram(program)
      GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
      GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texId)
      drawQuad(quadBuf, aPos, aTex)
    }
  }

  private fun makeQuadBuffer(flipY: Boolean = false): FloatBuffer {
    val t0 = if (flipY) 1f else 0f
    val t1 = if (flipY) 0f else 1f
    val verts = floatArrayOf(
      -1f, -1f, 0f, t0,
       1f, -1f, 1f, t0,
      -1f,  1f, 0f, t1,
       1f,  1f, 1f, t1,
    )
    return ByteBuffer.allocateDirect(verts.size * 4)
      .order(ByteOrder.nativeOrder())
      .asFloatBuffer()
      .put(verts)
      .apply { position(0) }
  }

  private fun drawQuad(buf: FloatBuffer, aPos: Int, aTex: Int) {
    buf.position(0)
    GLES20.glEnableVertexAttribArray(aPos)
    GLES20.glVertexAttribPointer(aPos, 2, GLES20.GL_FLOAT, false, 16, buf)
    buf.position(2)
    GLES20.glEnableVertexAttribArray(aTex)
    GLES20.glVertexAttribPointer(aTex, 2, GLES20.GL_FLOAT, false, 16, buf)
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    GLES20.glDisableVertexAttribArray(aPos)
    GLES20.glDisableVertexAttribArray(aTex)
  }

  private fun compileShader(type: Int, src: String): Int {
    val shader = GLES20.glCreateShader(type)
    GLES20.glShaderSource(shader, src)
    GLES20.glCompileShader(shader)
    val status = IntArray(1)
    GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, status, 0)
    check(status[0] != 0) { "GL shader compile failed: ${GLES20.glGetShaderInfoLog(shader)}" }
    return shader
  }

  private fun linkProgram(vs: String, fs: String): Int {
    val p = GLES20.glCreateProgram()
    GLES20.glAttachShader(p, compileShader(GLES20.GL_VERTEX_SHADER, vs))
    GLES20.glAttachShader(p, compileShader(GLES20.GL_FRAGMENT_SHADER, fs))
    GLES20.glLinkProgram(p)
    val status = IntArray(1)
    GLES20.glGetProgramiv(p, GLES20.GL_LINK_STATUS, status, 0)
    check(status[0] != 0) { "GL program link failed: ${GLES20.glGetProgramInfoLog(p)}" }
    return p
  }
}
