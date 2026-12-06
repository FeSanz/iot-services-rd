# Simuladores ESP32 (HTTP y MQTT)

Dos programas para Arduino IDE que mandan **datos simulados** igual que la app móvil. Sirven para comparar cuánto
tráfico consume cada vía con el mismo ritmo y las mismas variables.

| Carpeta | Vía | Destino |
|---|---|---|
| `simulador_http/` | HTTPS | `POST /api/sensorsData` con `X-Device-Token` |
| `simulador_mqtt/` | MQTT sobre WebSocket seguro | `wss://<host>/mqtt`, tema `sensores/batch/<id>` |

## Uso

1. Crea **un dispositivo para cada programa** (así no se mezclan las lecturas) y copia su token.
2. Abre el `.ino`, pon `WIFI_SSID`, `WIFI_PASS` y `TOKEN`. En el de MQTT, `MACHINE_ID` si quieres recibir comandos.
3. Placa «ESP32 Dev Module». El de MQTT necesita el core **3.x** de Espressif (trae `mqtt_client.h` de ESP-IDF 5).
4. Monitor serie a 115200: cada minuto imprime el resumen.

Variables: `temp`, `presion`, `velocidad`, `vibracion`, `piezas`, `marcha`. Si no existen, el servidor crea los
sensores con el primer lote. No subas el token a un repositorio.

## Cómo leer el resumen

- **B app**: bytes de aplicación (petición/respuesta HTTP, o paquetes MQTT con su marco WebSocket).
- **con TLS**: suma el saludo TLS estimado por cada conexión abierta (`TLS_HANDSHAKE_EST`).
- HTTP con `KEEP_ALIVE = false` abre una conexión por envío: es el caso caro. Con `true` se parece más a MQTT.
- MQTT mantiene una sola conexión; sin tráfico manda un PING cada `KEEPALIVE_S`.
- Son estimaciones del lado del equipo. La medida real es el contador del router, del punto de acceso o del plan
  de datos (SIM), con **un solo programa encendido** durante el mismo tiempo. La pantalla «Consumo de datos» de la
  plataforma muestra lo recibido por dispositivo.

Orientación con un lote de 6 variables cada 5 s: HTTP ≈ 700–800 B por envío (más ~5 kB si reabre la conexión);
MQTT ≈ 130–150 B por envío.
