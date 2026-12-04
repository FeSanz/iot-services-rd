package mx.iot.simulador

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.TextUtils
import android.view.Menu
import android.view.MenuItem
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.google.android.material.button.MaterialButton
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.materialswitch.MaterialSwitch

/** Pantalla principal: estado, dispositivos y registro de lo que se manda. */
class MainActivity : BaseActivity() {
    private lateinit var statusText: TextView
    private lateinit var statsText: TextView
    private lateinit var urlText: TextView
    private lateinit var toggle: MaterialButton
    private lateinit var devBox: LinearLayout
    private lateinit var logBox: LinearLayout
    private val devStatus = mutableMapOf<String, TextView>()
    private var shownLog = -1

    private val loop = object : Runnable {
        override fun run() {
            refresh()
            ui.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Sim.init(this)
        title = "Simulador de planta"
        val page = vbox(12)
        setContentView(ScrollView(this).apply { addView(page) })

        card(page) {
            val top = hbox()
            statusText = label("", 18f, bold = true)
            top.addView(statusText, LinearLayout.LayoutParams(0, WRAP, 1f))
            toggle = MaterialButton(this@MainActivity).apply { setOnClickListener { toggleRun() } }
            top.addView(toggle)
            addView(top)
            statsText = label("", 13f, muted = true)
            addView(statsText)
            urlText = label("", 13f, muted = true).apply {
                setPadding(0, dp(4), 0, 0)
                setOnClickListener { editServer() }
            }
            addView(urlText)
        }

        section(page, "Dispositivos", "+ Agregar") { addDevice() }
        devBox = vbox()
        page.addView(devBox)

        section(page, "Registro de envíos", "Limpiar") { Sim.clearLog() }
        logBox = vbox()
        page.addView(logBox)

        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
    }

    override fun onResume() {
        super.onResume()
        buildDevices()
        shownLog = -1
        ui.post(loop)
    }

    override fun onPause() {
        super.onPause()
        ui.removeCallbacks(loop)
    }

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menu.add(0, 1, 0, "Servidor")
        menu.add(0, 2, 0, "Permitir en segundo plano")
        menu.add(0, 3, 0, "Restaurar todo")
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        when (item.itemId) {
            1 -> editServer()
            2 -> askBattery(force = true)
            3 -> confirm(
                "Restaurar todo",
                "Vuelven el servidor, los dispositivos, tokens y variables predefinidos. Se pierden tus cambios.",
                "Restaurar",
            ) { Sim.restoreAll(); buildDevices(); toast("Restaurado") }
            else -> return super.onOptionsItemSelected(item)
        }
        return true
    }

    private fun buildDevices() {
        devBox.removeAllViews()
        devStatus.clear()
        val devices = Sim.snapshot().devices
        if (devices.isEmpty()) devBox.addView(label("Sin dispositivos", muted = true).apply { setPadding(dp(6), dp(6), 0, dp(6)) })
        for (d in devices) card(devBox) {
            val row = hbox()
            val texts = vbox()
            texts.addView(label(d.name, 16f, bold = true))
            texts.addView(
                label(
                    "${if (d.token.isBlank()) "Sin token" else "Token " + mask(d.token)} · cada ${d.intervalSec} s · ${d.vars.count { it.enabled }}/${d.vars.size} variables",
                    12f, muted = true,
                )
            )
            row.addView(texts, LinearLayout.LayoutParams(0, WRAP, 1f))
            row.addView(MaterialSwitch(this@MainActivity).apply {
                isChecked = d.enabled
                setOnCheckedChangeListener { _, on -> Sim.edit { device(d.id)?.enabled = on } }
            })
            addView(row)
            val st = label("", 12f, mono = true).apply {
                maxLines = 3
                ellipsize = TextUtils.TruncateAt.END
                setPadding(0, dp(6), 0, 0)
            }
            addView(st)
            devStatus[d.id] = st
            setOnClickListener { startActivity(Intent(this@MainActivity, DeviceActivity::class.java).putExtra("id", d.id)) }
        }
    }

    private fun refresh() {
        val on = Sim.running
        statusText.text = if (on) "● Enviando" else "○ Detenido"
        statusText.setTextColor(if (on) OK_COLOR else mutedColor)
        toggle.text = if (on) "Detener" else "Iniciar"
        statsText.text = "Envíos ${Sim.sent} · errores ${Sim.errors}" +
            if (Sim.lastTime.isNotEmpty()) " · último ${Sim.lastTime}" else ""
        urlText.text = "Servidor: ${Sim.url()}  ✎"
        for ((id, tv) in devStatus) {
            val s = Sim.lastStatus[id]
            tv.text = if (s == null) "Sin envíos todavía" else "$s\n${Sim.lastItems[id] ?: ""}"
            tv.setTextColor(if (Sim.lastOk[id] == false) ERR_COLOR else mutedColor)
        }
        if (shownLog != Sim.logVersion) {
            shownLog = Sim.logVersion
            logBox.removeAllViews()
            val lines = Sim.logLines().take(40)
            if (lines.isEmpty()) logBox.addView(label("Aún no hay envíos", muted = true).apply { setPadding(dp(6), dp(6), 0, dp(6)) })
            for (l in lines) logBox.addView(label("${l.time}  ${if (l.ok) "✓" else "✗"} ${l.device}\n${l.text}", 11.5f, mono = true).apply {
                setPadding(dp(6), dp(5), dp(6), dp(5))
                if (!l.ok) setTextColor(ERR_COLOR)
            })
        }
    }

    private fun toggleRun() {
        if (Sim.running) {
            SimService.stop(this)
        } else {
            if (Sim.snapshot().devices.none { it.enabled && it.token.isNotBlank() }) {
                toast("Activa un dispositivo con token")
                return
            }
            SimService.start(this)
            askBattery(force = false)
        }
    }

    /** Sin esto, algunos teléfonos pausan el envío con la pantalla apagada. */
    private fun askBattery(force: Boolean) {
        val pm = getSystemService(PowerManager::class.java)
        if (pm.isIgnoringBatteryOptimizations(packageName)) {
            if (force) toast("Ya puede enviar en segundo plano")
            return
        }
        val prefs = getSharedPreferences("ui", MODE_PRIVATE)
        if (!force && prefs.getBoolean("askedBattery", false)) return
        prefs.edit().putBoolean("askedBattery", true).apply()
        confirm(
            "Enviar con la pantalla apagada",
            "Para que el teléfono no pause los envíos, permite que la app funcione sin restricción de batería.",
            "Permitir",
        ) {
            runCatching {
                startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
            }.onFailure { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
        }
    }

    private fun editServer() {
        val f = field("URL del API", Sim.url(), android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI)
        val box = vbox(20).apply {
            addView(f)
            addView(label("Ej.: https://…onrender.com/api o http://192.168.1.10:3000/api", 12f, muted = true))
        }
        MaterialAlertDialogBuilder(this)
            .setTitle("Servidor")
            .setView(box)
            .setPositiveButton("Guardar") { _, _ ->
                val u = f.value
                if (u.startsWith("http://") || u.startsWith("https://")) Sim.edit { url = u } else toast("La URL debe empezar con http:// o https://")
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun addDevice() {
        val fName = field("Nombre", "")
        val fToken = field("Token del dispositivo", "")
        val box = vbox(20).apply { addView(fName); addView(fToken) }
        MaterialAlertDialogBuilder(this)
            .setTitle("Nuevo dispositivo")
            .setView(box)
            .setPositiveButton("Crear") { _, _ ->
                val id = "d" + System.currentTimeMillis().toString(36)
                val name = fName.value.ifBlank { "Dispositivo" }
                Sim.edit {
                    devices.add(Device(id, name, fToken.value, 10, true, mutableListOf(Var("valor", "Valor", min = 0.0, max = 100.0))))
                }
                startActivity(Intent(this, DeviceActivity::class.java).putExtra("id", id))
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }
}
