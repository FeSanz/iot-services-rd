package mx.iot.simulador

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * Servicio en primer plano: sigue enviando con la app cerrada o la pantalla apagada.
 * Revisa cada segundo qué variables ya toca enviar (cada una puede tener su propio intervalo).
 */
class SimService : Service() {
    companion object {
        const val ACTION_STOP = "mx.iot.simulador.STOP"
        private const val NOTIF_ID = 7

        fun start(c: Context) = ContextCompat.startForegroundService(c, Intent(c, SimService::class.java))
        fun stop(c: Context) { c.startService(Intent(c, SimService::class.java).setAction(ACTION_STOP)) }
    }

    private var timer: ScheduledExecutorService? = null
    private var wake: PowerManager.WakeLock? = null
    private var lastNotif = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        Sim.init(this)
        if (intent?.action == ACTION_STOP) {
            Sim.setRunning(false)
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        ServiceCompat.startForeground(this, NOTIF_ID, notification(), type)
        Sim.setRunning(true)
        if (wake == null) {
            wake = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "simulador:envio")
                .apply { setReferenceCounted(false); acquire() }
        }
        if (timer == null) {
            timer = Executors.newSingleThreadScheduledExecutor().also {
                it.scheduleWithFixedDelay({
                    try {
                        Sim.tick()
                        refreshNotification()
                    } catch (_: Throwable) {
                    }
                }, 0, 1, TimeUnit.SECONDS)
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        timer?.shutdownNow()
        timer = null
        wake?.let { if (it.isHeld) it.release() }
        wake = null
        Sim.markStopped()
        super.onDestroy()
    }

    private fun refreshNotification() {
        val now = SystemClock.elapsedRealtime()
        if (now - lastNotif < 5000) return
        lastNotif = now
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        getSystemService(NotificationManager::class.java).notify(NOTIF_ID, notification())
    }

    private fun notification(): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stop = PendingIntent.getService(
            this, 1, Intent(this, SimService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE,
        )
        val text = if (Sim.lastTime.isEmpty()) "Iniciando…"
        else "Envíos ${Sim.sent} · errores ${Sim.errors} · último ${Sim.lastTime}"
        return NotificationCompat.Builder(this, Sim.CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Enviando datos · ${Sim.enabledCount()} dispositivos")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(open)
            .addAction(0, "Detener", stop)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }
}

/** Tras reiniciar el teléfono (o actualizar la app) vuelve a enviar si estaba encendido. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        if (i.action != Intent.ACTION_BOOT_COMPLETED && i.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        Sim.init(c)
        if (Sim.wasRunning) runCatching { SimService.start(c) }
    }
}
