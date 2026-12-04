package mx.iot.simulador

import android.os.Bundle
import android.view.View
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.core.view.isVisible
import com.google.android.material.button.MaterialButton
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.materialswitch.MaterialSwitch

/** Un dispositivo: sus datos, lo último que se mandó y sus variables. */
class DeviceActivity : BaseActivity() {
    private lateinit var devId: String
    private lateinit var page: LinearLayout
    private lateinit var statusView: TextView
    private lateinit var payloadView: TextView
    private val valueViews = mutableMapOf<String, Pair<TextView, String>>()

    private val loop = object : Runnable {
        override fun run() {
            refresh()
            ui.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Sim.init(this)
        devId = intent.getStringExtra("id") ?: return finish()
        supportActionBar?.setDisplayHomeAsUpEnabled(true)
        page = vbox(12)
        setContentView(ScrollView(this).apply { addView(page) })
    }

    override fun onResume() {
        super.onResume()
        build()
        ui.post(loop)
    }

    override fun onPause() {
        super.onPause()
        ui.removeCallbacks(loop)
    }

    override fun onSupportNavigateUp(): Boolean {
        finish()
        return true
    }

    private fun build() {
        val d = Sim.snapshot().device(devId) ?: return finish()
        title = d.name
        page.removeAllViews()
        valueViews.clear()

        // ---- datos del dispositivo
        card(page) {
            val fName = field("Nombre", d.name)
            val fToken = field("Token", d.token)
            val fEvery = field("Enviar cada (s)", d.intervalSec.toString(), INT)
            val on = MaterialSwitch(this@DeviceActivity).apply { text = "Activo"; isChecked = d.enabled }
            addView(fName); addView(fToken); addView(fEvery); addView(on)
            addView(MaterialButton(this@DeviceActivity).apply {
                text = "Guardar"
                setOnClickListener {
                    val sec = fEvery.value.toIntOrNull()
                    if (fName.value.isEmpty() || sec == null || sec < 1) {
                        toast("Revisa nombre e intervalo")
                        return@setOnClickListener
                    }
                    Sim.edit {
                        device(devId)?.apply {
                            name = fName.value
                            token = fToken.value
                            intervalSec = sec
                            enabled = on.isChecked
                        }
                    }
                    toast("Guardado")
                    build()
                }
            })
        }

        // ---- lo que se manda
        card(page) {
            val head = hbox()
            head.addView(label("Último envío", 13f, bold = true, muted = true), LinearLayout.LayoutParams(0, WRAP, 1f))
            head.addView(textButton("Enviar ahora") {
                if (!Sim.sendNow(devId)) toast("Necesita token y al menos una variable activa")
            })
            addView(head)
            statusView = label("", 13f)
            addView(statusView)
            payloadView = label("", 11.5f, mono = true).apply {
                setTextIsSelectable(true)
                setPadding(0, dp(6), 0, 0)
            }
            addView(payloadView)
        }

        // ---- variables
        section(page, "Variables (${d.vars.size})", "+ Agregar") { editVar(null) }
        for (v in d.vars) card(page) {
            val row = hbox()
            val texts = vbox()
            texts.addView(label(v.label, 15f, bold = true))
            val own = if (v.intervalSec > 0) " (propio)" else ""
            texts.addView(label("${v.key} · ${v.mode.label} · ${v.describe()}\ncada ${v.every(d)} s$own", 12f, muted = true))
            row.addView(texts, LinearLayout.LayoutParams(0, WRAP, 1f))
            val value = label("—", 18f, bold = true).apply { setPadding(dp(8), 0, dp(8), 0) }
            row.addView(value)
            valueViews[v.key] = value to v.unit
            row.addView(MaterialSwitch(this@DeviceActivity).apply {
                isChecked = v.enabled
                setOnCheckedChangeListener { _, on -> Sim.edit { device(devId)?.variable(v.key)?.enabled = on } }
            })
            addView(row)
            setOnClickListener { editVar(v.key) }
        }

        // ---- acciones
        val actions = vbox().apply { setPadding(0, dp(8), 0, dp(28)) }
        if (Sim.hasDefault(devId)) actions.addView(outlined("Restaurar predefinido") {
            confirm("Restaurar", "Vuelven el token, intervalo y variables originales de ${d.name}.", "Restaurar") {
                Sim.restoreDevice(devId)
                build()
                toast("Restaurado")
            }
        })
        actions.addView(outlined("Eliminar dispositivo") {
            confirm("Eliminar", "¿Eliminar ${d.name}?", "Eliminar") {
                Sim.edit { devices.removeAll { it.id == devId } }
                Sim.resetRuntime(devId)
                finish()
            }
        })
        page.addView(actions)
    }

    private fun refresh() {
        statusView.text = Sim.lastStatus[devId] ?: "Sin envíos todavía"
        statusView.setTextColor(if (Sim.lastOk[devId] == false) ERR_COLOR else textColor)
        payloadView.text = Sim.lastPayload[devId] ?: ""
        for ((key, p) in valueViews) {
            val (tv, unit) = p
            val v = Sim.lastValue["$devId/$key"]
            tv.text = if (v == null) "—" else if (unit.isBlank()) v else "$v $unit"
        }
    }

    /** Alta o edición de una variable; solo se muestran los campos del modo elegido. */
    private fun editVar(key: String?) {
        val d = Sim.snapshot().device(devId) ?: return
        val v = d.variable(key) ?: Var("", "", min = 0.0, max = 100.0)
        val modes = Mode.entries

        val fLabel = field("Nombre visible", v.label)
        val fKey = field("Variable (sensor_var)", v.key)
        val fUnit = field("Unidad", v.unit)
        val spin = Spinner(this).apply {
            adapter = ArrayAdapter(this@DeviceActivity, android.R.layout.simple_spinner_dropdown_item, modes.map { it.label })
            setSelection(modes.indexOf(v.mode))
        }
        val fMin = field("Mínimo", fmt(v.min), NUM)
        val fMax = field("Máximo", fmt(v.max), NUM)
        val fValue = field("Valor", fmt(v.value), NUM)
        val fStep = field("Suma en cada envío", fmt(v.step), NUM)
        val fPeriod = field("Ciclo (s)", fmt(v.period), NUM)
        val fDec = field("Decimales", v.decimals.toString(), INT)
        val fEvery = field("Enviar cada (s) · vacío = ${d.intervalSec} s del dispositivo", if (v.intervalSec > 0) v.intervalSec.toString() else "", INT)
        val on = MaterialSwitch(this).apply { text = "Activa"; isChecked = v.enabled }

        val box = vbox(20)
        listOf(fLabel, fKey, fUnit).forEach { box.addView(it) }
        box.addView(label("Cómo se genera", 12f, muted = true).apply { setPadding(dp(4), dp(4), 0, 0) })
        box.addView(spin, LinearLayout.LayoutParams(MATCH, dp(48)).apply { bottomMargin = dp(6) })
        listOf(fMin, fMax, fValue, fStep, fPeriod, fDec, fEvery).forEach { box.addView(it) }
        box.addView(on)

        fun applyMode() {
            val m = modes[spin.selectedItemPosition]
            fMin.isVisible = m == Mode.RANDOM || m == Mode.WAVE
            fMax.isVisible = fMin.isVisible
            fValue.isVisible = m == Mode.FIXED || m == Mode.ONOFF || m == Mode.COUNTER
            fValue.hint = when (m) {
                Mode.ONOFF -> "Estado inicial (0 o 1)"
                Mode.COUNTER -> "Inicia en"
                else -> "Valor"
            }
            fStep.isVisible = m == Mode.COUNTER
            fPeriod.isVisible = m == Mode.WAVE || m == Mode.ONOFF
            fPeriod.hint = if (m == Mode.ONOFF) "Cambia cada ~ (s)" else "Ciclo completo (s)"
            fDec.isVisible = m != Mode.ONOFF
        }
        spin.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, rowId: Long) = applyMode()
            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }
        applyMode()

        val dlg = MaterialAlertDialogBuilder(this)
            .setTitle(if (key == null) "Nueva variable" else "Editar variable")
            .setView(ScrollView(this).apply { addView(box) })
            .setPositiveButton("Guardar", null)
            .setNegativeButton("Cancelar", null)
            .apply { if (key != null) setNeutralButton("Eliminar", null) }
            .create()

        dlg.setOnShowListener {
            dlg.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val k = fKey.value
                if (k.isEmpty()) { fKey.error = "Requerido"; return@setOnClickListener }
                if (k != key && d.vars.any { it.key == k }) { fKey.error = "Ya existe en este dispositivo"; return@setOnClickListener }
                val nv = Var(
                    key = k,
                    label = fLabel.value.ifEmpty { k },
                    unit = fUnit.value,
                    mode = modes[spin.selectedItemPosition],
                    min = num(fMin.value) ?: v.min,
                    max = num(fMax.value) ?: v.max,
                    value = num(fValue.value) ?: v.value,
                    step = num(fStep.value) ?: v.step,
                    period = (num(fPeriod.value) ?: v.period).coerceAtLeast(1.0),
                    decimals = fDec.value.toIntOrNull()?.coerceIn(0, 6) ?: v.decimals,
                    intervalSec = fEvery.value.toIntOrNull()?.coerceAtLeast(1) ?: 0,
                    enabled = on.isChecked,
                )
                Sim.edit {
                    device(devId)?.vars?.let { list ->
                        val i = list.indexOfFirst { it.key == key }
                        if (i >= 0) list[i] = nv else list.add(nv)
                    }
                }
                if (key != null) Sim.resetRuntime(devId, key)
                Sim.resetRuntime(devId, k)
                dlg.dismiss()
                build()
            }
            dlg.getButton(AlertDialog.BUTTON_NEUTRAL)?.setOnClickListener {
                Sim.edit { device(devId)?.vars?.removeAll { it.key == key } }
                Sim.resetRuntime(devId, key)
                dlg.dismiss()
                build()
            }
        }
        dlg.show()
    }
}
