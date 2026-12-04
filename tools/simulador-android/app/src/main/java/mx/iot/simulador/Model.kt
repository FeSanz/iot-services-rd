package mx.iot.simulador

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.floor

/** Cómo se genera el valor de una variable. */
enum class Mode(val label: String) {
    RANDOM("Aleatorio"),
    WAVE("Onda"),
    FIXED("Fijo"),
    ONOFF("Encendido / apagado"),
    COUNTER("Contador");

    companion object {
        fun parse(s: String?): Mode = entries.firstOrNull { it.name.equals(s, ignoreCase = true) } ?: RANDOM
    }
}

/** Una variable (sensor_var) de un dispositivo. */
class Var(
    var key: String,
    var label: String = key,
    var unit: String = "",
    var mode: Mode = Mode.RANDOM,
    var min: Double = 0.0,
    var max: Double = 100.0,
    var value: Double = 0.0,
    var step: Double = 1.0,
    var period: Double = 300.0,
    var decimals: Int = 1,
    /** 0 = usa el intervalo del dispositivo. */
    var intervalSec: Int = 0,
    var enabled: Boolean = true,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("key", key).put("label", label).put("unit", unit).put("mode", mode.name.lowercase())
        .put("min", min).put("max", max).put("value", value).put("step", step).put("period", period)
        .put("decimals", decimals).put("intervalSec", intervalSec).put("enabled", enabled)

    /** Texto corto de la regla, p. ej. "110–130 ppm". */
    fun describe(): String {
        val u = if (unit.isBlank()) "" else " $unit"
        return when (mode) {
            Mode.RANDOM -> "${fmt(min)}–${fmt(max)}$u"
            Mode.WAVE -> "${fmt(min)}–${fmt(max)}$u, ciclo ${fmt(period)} s"
            Mode.FIXED -> "${fmt(value)}$u"
            Mode.ONOFF -> "cambia ~${fmt(period)} s"
            Mode.COUNTER -> "desde ${fmt(value)}, +${fmt(step)}"
        }
    }

    companion object {
        fun fromJson(o: JSONObject): Var {
            val key = o.optString("key")
            return Var(
                key = key,
                label = o.optString("label", key).ifBlank { key },
                unit = o.optString("unit"),
                mode = Mode.parse(o.optString("mode")),
                min = o.optDouble("min", 0.0),
                max = o.optDouble("max", 100.0),
                value = o.optDouble("value", 0.0),
                step = o.optDouble("step", 1.0),
                period = o.optDouble("period", 300.0),
                decimals = o.optInt("decimals", 1),
                intervalSec = o.optInt("intervalSec", 0),
                enabled = o.optBoolean("enabled", true),
            )
        }
    }
}

/** Intervalo real de envío de la variable (propio o del dispositivo). */
fun Var.every(d: Device): Int = (if (intervalSec > 0) intervalSec else d.intervalSec).coerceAtLeast(1)

/** Un equipo: un token y varias variables. */
class Device(
    var id: String,
    var name: String,
    var token: String,
    var intervalSec: Int = 10,
    var enabled: Boolean = true,
    val vars: MutableList<Var> = mutableListOf(),
) {
    fun variable(key: String?) = vars.firstOrNull { it.key == key }

    fun toJson(): JSONObject = JSONObject()
        .put("id", id).put("name", name).put("token", token).put("intervalSec", intervalSec).put("enabled", enabled)
        .put("vars", JSONArray().apply { vars.forEach { put(it.toJson()) } })

    companion object {
        fun fromJson(o: JSONObject): Device {
            val arr = o.optJSONArray("vars") ?: JSONArray()
            return Device(
                id = o.getString("id"),
                name = o.optString("name", o.getString("id")),
                token = o.optString("token"),
                intervalSec = o.optInt("intervalSec", 10).coerceAtLeast(1),
                enabled = o.optBoolean("enabled", true),
                vars = MutableList(arr.length()) { Var.fromJson(arr.getJSONObject(it)) },
            )
        }
    }
}

class Config(var url: String, val devices: MutableList<Device>) {
    fun device(id: String?) = devices.firstOrNull { it.id == id }

    fun toJson(): JSONObject = JSONObject()
        .put("url", url)
        .put("devices", JSONArray().apply { devices.forEach { put(it.toJson()) } })

    fun copyDeep(): Config = fromJson(toJson())

    companion object {
        fun fromJson(o: JSONObject): Config {
            val arr = o.optJSONArray("devices") ?: JSONArray()
            return Config(
                url = o.optString("url"),
                devices = MutableList(arr.length()) { Device.fromJson(arr.getJSONObject(it)) },
            )
        }
    }
}

/** 12.0 → "12", 12.5 → "12.5". */
fun fmt(v: Double): String =
    if (v == floor(v) && abs(v) < 1e15) v.toLong().toString() else v.toString()

/** "abcd…1234" → "••••1234". */
fun mask(token: String): String = if (token.length <= 6) "••••" else "••••" + token.takeLast(4)
