package mx.iot.simulador

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.SharedPreferences
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import kotlin.math.PI
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.random.Random

data class LogLine(val time: String, val device: String, val text: String, val ok: Boolean)

/**
 * Configuración guardada + motor de envío. La usan las pantallas y el servicio.
 * Toda modificación de la configuración pasa por [edit] (se guarda al momento).
 */
object Sim {
    const val CHANNEL = "envio"
    private const val FALLBACK_URL = "https://iot-services-rd-ww45.onrender.com/api"
    private val lock = Any()
    private val clock = DateTimeFormatter.ofPattern("HH:mm:ss")

    private lateinit var app: Context
    private lateinit var prefs: SharedPreferences
    private lateinit var config: Config
    private lateinit var defaults: Config

    @Volatile var running = false; private set
    @Volatile var sent = 0; private set
    @Volatile var errors = 0; private set
    @Volatile var lastTime = ""; private set
    @Volatile var logVersion = 0; private set

    private val log = ArrayDeque<LogLine>()
    /** "dispositivo/variable" → último valor generado. */
    val lastValue = ConcurrentHashMap<String, String>()
    val lastStatus = ConcurrentHashMap<String, String>()
    val lastOk = ConcurrentHashMap<String, Boolean>()
    val lastItems = ConcurrentHashMap<String, String>()
    val lastPayload = ConcurrentHashMap<String, String>()

    private val gen = ConcurrentHashMap<String, Double>()
    private val next = ConcurrentHashMap<String, Long>()
    private val inflight: MutableSet<String> = ConcurrentHashMap.newKeySet()
    private val pool = Executors.newFixedThreadPool(3)

    fun init(ctx: Context) {
        if (::prefs.isInitialized) return
        synchronized(lock) {
            if (::prefs.isInitialized) return
            app = ctx.applicationContext
            defaults = loadDefaults()
            val p = app.getSharedPreferences("sim", Context.MODE_PRIVATE)
            config = p.getString("config", null)
                ?.let { runCatching { Config.fromJson(JSONObject(it)) }.getOrNull() }
                ?: defaults.copyDeep()
            app.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL, "Envío de datos", NotificationManager.IMPORTANCE_LOW)
            )
            prefs = p
        }
    }

    /** Predefinidos: planta.json (con tokens, no se sube a git) o planta.example.json. */
    private fun loadDefaults(): Config {
        for (name in listOf("planta.json", "planta.example.json")) {
            val txt = runCatching { app.assets.open(name).bufferedReader().use { it.readText() } }.getOrNull() ?: continue
            return Config.fromJson(JSONObject(txt))
        }
        return Config(FALLBACK_URL, mutableListOf())
    }

    // ------------------------------------------------------------- configuración
    fun snapshot(): Config = synchronized(lock) { config.copyDeep() }
    fun url(): String = synchronized(lock) { config.url }
    fun enabledCount(): Int = synchronized(lock) { config.devices.count { it.enabled } }

    fun edit(block: Config.() -> Unit) {
        val json = synchronized(lock) { config.block(); config.toJson().toString() }
        prefs.edit().putString("config", json).apply()
    }

    fun hasDefault(id: String) = defaults.devices.any { it.id == id }

    fun restoreAll() {
        synchronized(lock) { config = defaults.copyDeep() }
        resetRuntime(null)
        edit { }
    }

    fun restoreDevice(id: String) {
        val d = defaults.device(id) ?: return
        edit {
            val copy = Device.fromJson(d.toJson())
            val i = devices.indexOfFirst { it.id == id }
            if (i >= 0) devices[i] = copy else devices.add(copy)
        }
        resetRuntime(id)
    }

    /** Olvida el estado de generación (valores, próximos envíos) de un dispositivo o variable. */
    fun resetRuntime(deviceId: String?, key: String? = null) {
        val match: (String) -> Boolean = {
            deviceId == null || (if (key == null) it.startsWith("$deviceId/") else it == "$deviceId/$key")
        }
        gen.keys.removeIf { match(it) }
        next.keys.removeIf { match(it) }
        lastValue.keys.removeIf { match(it) }
    }

    // ------------------------------------------------------------- estado
    val wasRunning: Boolean get() = prefs.getBoolean("running", false)

    fun setRunning(on: Boolean) {
        running = on
        prefs.edit().putBoolean("running", on).apply()
    }

    /** El sistema cerró el servicio: deja de enviar, pero recuerda que estaba encendido. */
    fun markStopped() { running = false }

    fun logLines(): List<LogLine> = synchronized(log) { log.toList() }

    fun clearLog() {
        synchronized(log) { log.clear() }
        logVersion++
    }

    // ------------------------------------------------------------- envío
    private class Job(val id: String, val name: String, val token: String, val url: String, val items: List<Pair<String, Double>>)

    /** Se llama cada segundo desde el servicio: envía las variables que ya tocan. */
    fun tick() {
        if (!running) return
        val now = SystemClock.elapsedRealtime()
        val jobs = mutableListOf<Job>()
        synchronized(lock) {
            for (d in config.devices) {
                if (!d.enabled || d.token.isBlank() || d.id in inflight) continue
                val due = d.vars.filter { it.enabled && it.key.isNotBlank() && now >= (next["${d.id}/${it.key}"] ?: 0L) }
                if (due.isEmpty()) continue
                due.forEach { next["${d.id}/${it.key}"] = now + 1000L * it.every(d) }
                jobs += Job(d.id, d.name, d.token, config.url, due.map { it.key to generate(d, it, it.every(d)) })
            }
        }
        jobs.forEach { post(it) }
    }

    /** Envía todas las variables activas del dispositivo ahora mismo. */
    fun sendNow(id: String): Boolean {
        val job = synchronized(lock) {
            val d = config.device(id) ?: return false
            val vars = d.vars.filter { it.enabled && it.key.isNotBlank() }
            if (d.token.isBlank() || vars.isEmpty()) return false
            Job(d.id, d.name, d.token, config.url, vars.map { it.key to generate(d, it, it.every(d)) })
        }
        return post(job)
    }

    private fun generate(d: Device, v: Var, dt: Int): Double {
        val k = "${d.id}/${v.key}"
        val lo = min(v.min, v.max)
        val hi = max(v.min, v.max)
        val span = hi - lo
        val x = when (v.mode) {
            // caminata aleatoria dentro del rango (no salta de un extremo a otro)
            Mode.RANDOM -> ((gen[k] ?: ((lo + hi) / 2)) + (Random.nextDouble() - 0.5) * 0.2 * span)
                .coerceIn(lo, hi).also { gen[k] = it }
            Mode.WAVE -> {
                val t = System.currentTimeMillis() / 1000.0
                (lo + span * (0.5 + 0.5 * sin(2 * PI * t / v.period.coerceAtLeast(2.0))) +
                    (Random.nextDouble() - 0.5) * 0.02 * span).coerceIn(lo, hi)
            }
            Mode.FIXED -> v.value
            Mode.ONOFF -> {
                val cur = gen[k] ?: if (v.value >= 0.5) 1.0 else 0.0
                val p = (dt / v.period.coerceAtLeast(1.0)).coerceAtMost(1.0)
                (if (Random.nextDouble() < p) 1 - cur else cur).also { gen[k] = it }
            }
            Mode.COUNTER -> (gen[k]?.plus(v.step) ?: v.value).also { gen[k] = it }
        }
        val dec = if (v.mode == Mode.ONOFF) 0 else v.decimals.coerceIn(0, 6)
        val f = 10.0.pow(dec)
        val r = Math.round(x * f) / f
        lastValue[k] = fmt(r)
        return r
    }

    private fun post(j: Job): Boolean {
        if (!inflight.add(j.id)) return false
        pool.execute {
            try {
                val t0 = SystemClock.elapsedRealtime()
                val body = JSONObject().put("token", j.token).put("items", JSONArray().apply {
                    j.items.forEach { (k, v) -> put(JSONObject().put("sensor_var", k).put("value", jsonNum(v))) }
                })
                val (ok, msg) = try {
                    http(j.url, body.toString())
                } catch (e: Exception) {
                    false to (e.message ?: e.javaClass.simpleName)
                }
                val ms = SystemClock.elapsedRealtime() - t0
                val time = LocalTime.now().format(clock)
                val items = j.items.joinToString("  ") { (k, v) -> "$k=${fmt(v)}" }
                lastOk[j.id] = ok
                lastStatus[j.id] = if (ok) "✓ $time · $ms ms" else "✗ $time · $msg"
                lastItems[j.id] = items
                // JSON compacto: una variable por renglón
                lastPayload[j.id] = "{\"token\":\"${mask(j.token)}\",\"items\":[\n" +
                    j.items.joinToString(",\n") { (k, v) -> "  {\"sensor_var\":\"$k\",\"value\":${fmt(v)}}" } + "\n]}"
                synchronized(log) {
                    if (ok) sent++ else errors++
                    lastTime = time
                    log.addFirst(LogLine(time, j.name, if (ok) items else "$msg · $items", ok))
                    while (log.size > 100) log.removeLast()
                }
                logVersion++
            } finally {
                inflight.remove(j.id)
            }
        }
        return true
    }

    private fun jsonNum(v: Double): Any = if (v == Math.floor(v) && Math.abs(v) < 1e15) v.toLong() else v

    private fun http(base: String, json: String): Pair<Boolean, String> {
        val c = URL(base.trim().trimEnd('/') + "/sensorsData").openConnection() as HttpURLConnection
        try {
            c.requestMethod = "POST"
            c.connectTimeout = 30_000
            c.readTimeout = 60_000 // Render gratis puede tardar al "despertar"
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            c.outputStream.use { it.write(json.toByteArray()) }
            val code = c.responseCode
            val txt = (if (code < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
            val o = runCatching { JSONObject(txt) }.getOrNull()
            val ok = code in 200..299 && o?.optBoolean("errorsExistFlag", false) != true
            return ok to (if (ok) "OK" else "HTTP $code ${o?.optString("message") ?: ""}".trim())
        } finally {
            c.disconnect()
        }
    }
}
