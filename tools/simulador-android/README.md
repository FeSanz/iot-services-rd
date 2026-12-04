# Simulador IoT (Android)

App sencilla (Kotlin, sin Compose) que manda lecturas simuladas a `POST /api/sensorsData`, igual que un ESP32. Sirve para tener tableros con datos "en vivo" sin hardware.

## Qué hace

- Varios **dispositivos**, cada uno con su **token** y varias **variables** (`sensor_var`).
- Cada variable se genera con una regla:

  | Modo | Qué hace |
  |---|---|
  | Aleatorio | Valor que se mueve poco a poco dentro de mín–máx |
  | Onda | Sube y baja entre mín–máx; *Ciclo* = segundos de una vuelta |
  | Fijo | Siempre el mismo valor |
  | Encendido / apagado | 0/1; cambia en promedio cada *N* s |
  | Contador | Empieza en un valor y suma *Paso* en cada envío |

- **Intervalo** por dispositivo y, si se quiere, uno **propio por variable** (p. ej. temperatura ambiente cada 60 s).
- Sigue enviando **en segundo plano** (servicio con notificación fija, con botón *Detener*). Si el teléfono se reinicia y estaba enviando, vuelve a arrancar.
- Muestra lo que manda:
  - en la pantalla principal, el estado de cada dispositivo y un registro de envíos;
  - en cada dispositivo, el JSON del último envío (token oculto) y el valor actual de cada variable.
- Todo se guarda en el teléfono. *Restaurar predefinido* (por dispositivo) y *Restaurar todo* (menú) devuelven la configuración original.

## Predefinidos (Planta Demo)

`app/src/main/assets/planta.example.json` trae los dos equipos de la organización *Planta Demo (prueba)*:
- `L1-ENV` Envasadora: motor, speed, pzs, temp, vib, power, alarm.
- `SRV-CM` Servicios: comp, pres, level, pump, flow, tamb, hum.

Los tokens reales van en `app/src/main/assets/planta.json`, que **no se sube a git**. Para crearlo, copia el ejemplo y pon los tokens de cada máquina (los ves en *Dispositivos* de la app web). Si no existe, la app usa el ejemplo (sin tokens) y los capturas en la app.

## Compilar

1. Android Studio → *Open* → esta carpeta (`tools/simulador-android`).
2. *Run* sobre el teléfono, o *Build → Build APK(s)*.

Por terminal (JDK de Android Studio):

```powershell
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"; .\gradlew.bat assembleDebug
```

APK: `app/build/outputs/apk/debug/app-debug.apk`.

## Uso

1. Abre la app → *Iniciar*. Acepta las notificaciones y permite el uso sin restricción de batería (lo pide la primera vez; también en el menú ⋮ → *Permitir en segundo plano*).
2. Toca un dispositivo para cambiar token, intervalo o variables. Para cada variable eliges modo, rango, intervalo propio o la apagas con su interruptor.
3. Menú ⋮ → *Servidor* para cambiar la URL (nube o `http://IP-de-tu-PC:3000/api` para el backend local).

Notas:
- Las variables nuevas se crean solas en el backend con el primer envío; se ven en *Dispositivos* de la app web.
- Render gratis puede tardar ~1 min en "despertar": los primeros envíos pueden marcar error de tiempo.
- Es lo mismo que `scripts/simulador-planta.js`, pero en el teléfono. No corras los dos con los mismos tokens si no quieres datos duplicados.
