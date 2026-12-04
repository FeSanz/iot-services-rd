package mx.iot.simulador

import android.graphics.Color
import android.graphics.Typeface
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import com.google.android.material.button.MaterialButton
import com.google.android.material.card.MaterialCardView
import com.google.android.material.color.MaterialColors
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout
import com.google.android.material.R as M

/** Utilidades para armar la interfaz en código (sin XML), compartidas por las pantallas. */
open class BaseActivity : AppCompatActivity() {
    protected val ui = Handler(Looper.getMainLooper())

    companion object {
        const val WRAP = WRAP_CONTENT
        const val MATCH = MATCH_PARENT
        const val NUM = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL or InputType.TYPE_NUMBER_FLAG_SIGNED
        const val INT = InputType.TYPE_CLASS_NUMBER
        val OK_COLOR = Color.parseColor("#2E9E5B")
        val ERR_COLOR = Color.parseColor("#E5484D")
    }

    fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    fun color(attr: Int) = MaterialColors.getColor(this, attr, Color.GRAY)
    val textColor get() = color(M.attr.colorOnSurface)
    val mutedColor get() = color(M.attr.colorOnSurfaceVariant)

    fun vbox(pad: Int = 0) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(pad), dp(pad), dp(pad), dp(pad))
    }

    fun hbox() = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
    }

    fun label(text: CharSequence = "", size: Float = 14f, bold: Boolean = false, muted: Boolean = false, mono: Boolean = false) =
        TextView(this).apply {
            this.text = text
            textSize = size
            typeface = if (mono) Typeface.MONOSPACE else Typeface.DEFAULT
            if (bold) setTypeface(typeface, Typeface.BOLD)
            setTextColor(if (muted) mutedColor else textColor)
        }

    /** Tarjeta con borde suave; [build] llena su contenido vertical. */
    fun card(parent: LinearLayout, build: LinearLayout.() -> Unit): MaterialCardView {
        val inner = vbox(14).apply(build)
        return MaterialCardView(this).apply {
            radius = dp(14).toFloat()
            cardElevation = 0f
            strokeWidth = dp(1)
            setStrokeColor(color(M.attr.colorOutlineVariant))
            addView(inner)
            parent.addView(this, LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(10) })
        }
    }

    /** Título de sección con un botón de texto opcional a la derecha. */
    fun section(parent: LinearLayout, title: String, action: String? = null, onAction: (() -> Unit)? = null) {
        val row = hbox().apply { setPadding(dp(4), dp(10), 0, dp(2)) }
        row.addView(label(title.uppercase(), 13f, bold = true, muted = true), LinearLayout.LayoutParams(0, WRAP, 1f))
        if (action != null) row.addView(textButton(action) { onAction?.invoke() })
        parent.addView(row)
    }

    fun textButton(text: String, click: () -> Unit) =
        MaterialButton(this, null, androidx.appcompat.R.attr.borderlessButtonStyle).apply {
            this.text = text
            setOnClickListener { click() }
        }

    fun outlined(text: String, click: () -> Unit) =
        MaterialButton(this, null, M.attr.materialButtonOutlinedStyle).apply {
            this.text = text
            setOnClickListener { click() }
        }

    fun field(hint: String, value: String, type: Int = InputType.TYPE_CLASS_TEXT): TextInputLayout =
        TextInputLayout(this).apply {
            this.hint = hint
            addView(TextInputEditText(context).apply {
                setText(value)
                inputType = type
                isSingleLine = true
            })
            layoutParams = LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(6) }
        }

    val TextInputLayout.value: String get() = editText?.text?.toString()?.trim() ?: ""

    fun num(s: String): Double? = s.replace(',', '.').toDoubleOrNull()

    fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()

    fun confirm(title: String, msg: String, ok: String, action: () -> Unit) {
        MaterialAlertDialogBuilder(this)
            .setTitle(title)
            .setMessage(msg)
            .setPositiveButton(ok) { _, _ -> action() }
            .setNegativeButton("Cancelar", null)
            .show()
    }
}
