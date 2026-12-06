/*
  Simulador HTTP — ESP32 (Arduino core 2.x o 3.x)
  Envía lecturas simuladas a  POST /api/sensorsData  igual que la app móvil, y lleva la cuenta del tráfico.

  Qué mide (nivel de aplicación; para el consumo real con TLS mira el contador del router o del APN):
    - bytes de petición y de respuesta (línea, cabeceras y cuerpo)
    - conexiones abiertas: cada una cuesta además un saludo TLS (~4–6 kB entre ida y vuelta)
  KEEP_ALIVE = true reutiliza la conexión; en false abre una por envío (el peor caso de HTTP).
*/
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>

// ------------------------------------------------------------------ configuración
const char* WIFI_SSID = "TU_WIFI";
const char* WIFI_PASS = "TU_CLAVE";
const char* TOKEN     = "TOKEN_DEL_DISPOSITIVO";   // Dispositivos → (equipo) → Token. No lo subas a un repositorio.

const uint32_t SEND_EVERY_MS   = 5000;    // cada cuánto se envía un lote (igual en los dos programas para comparar)
const uint32_t REPORT_EVERY_MS = 60000;   // cada cuánto se imprime el resumen de tráfico

const char* URL  = "https://iot-services-rd-ww45.onrender.com/api/sensorsData";
const char* HOST = "iot-services-rd-ww45.onrender.com";
const bool  KEEP_ALIVE = true;
const uint32_t TLS_HANDSHAKE_EST = 5000;  // bytes estimados por saludo TLS (ajústalo si lo mides)

// ------------------------------------------------------------------ datos simulados
// Mismas variables y misma forma en los dos programas (HTTP y MQTT): así la comparación es pareja.
// Si la variable no existe en el dispositivo, el servidor crea el sensor al recibir el primer lote.
float simTemp = 60, simPres = 3.2, simVel = 120, simVib = 2.0;
uint32_t simPiezas = 0;

float drift(float v, float step, float lo, float hi) {
  v += ((float)random(-1000, 1001) / 1000.0f) * step;
  if (v < lo) v = lo;
  if (v > hi) v = hi;
  return v;
}

// Arma {"values":{...}} en `out` y devuelve su longitud
size_t buildBody(char* out, size_t cap) {
  simTemp = drift(simTemp, 0.8f, 20, 95);
  simPres = drift(simPres, 0.15f, 0.5f, 8);
  simVel  = drift(simVel, 4.0f, 0, 200);
  simVib  = drift(simVib, 0.3f, 0, 12);
  simPiezas += random(0, 4);
  bool marcha = simVel > 5;
  int n = snprintf(out, cap,
    "{\"values\":{\"temp\":%.1f,\"presion\":%.2f,\"velocidad\":%.0f,\"vibracion\":%.2f,\"piezas\":%lu,\"marcha\":%d}}",
    simTemp, simPres, simVel, simVib, (unsigned long)simPiezas, marcha ? 1 : 0);
  return n < 0 ? 0 : (size_t)n;
}

void wifiConnect() {
  if (WiFi.status() == WL_CONNECTED) return;
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("WiFi");
  while (WiFi.status() != WL_CONNECTED) { delay(400); Serial.print('.'); }
  Serial.printf(" ok  %s\n", WiFi.localIP().toString().c_str());
}

// ------------------------------------------------------------------ contadores
struct Stats { uint32_t ok, fail, conns; uint64_t up, down; uint32_t msSum; } st = {};

WiFiClientSecure tls;
HTTPClient http;
bool connected = false;

bool sendBatch() {
  char body[220];
  size_t len = buildBody(body, sizeof(body));

  if (!KEEP_ALIVE || !connected) {
    http.end();
    http.setReuse(KEEP_ALIVE);
    if (!http.begin(tls, URL)) return false;
    st.conns++;
  }
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Token", TOKEN);

  uint32_t t0 = millis();
  int code = http.POST((uint8_t*)body, len);
  String resp = code > 0 ? http.getString() : String();
  st.msSum += millis() - t0;

  // Petición: línea + cabeceras que manda HTTPClient + las dos nuestras + cuerpo
  st.up += strlen("POST /api/sensorsData HTTP/1.1\r\n") + strlen("Host: \r\n") + strlen(HOST)
         + strlen("User-Agent: ESP32HTTPClient\r\n") + strlen("Connection: keep-alive\r\n")
         + strlen("Accept-Encoding: identity;q=1,chunked;q=0.1,*;q=0\r\n")
         + strlen("Content-Type: application/json\r\n") + strlen("X-Device-Token: \r\n") + strlen(TOKEN)
         + strlen("Content-Length: 000\r\n") + 2 + len;
  // Respuesta: cuerpo + ~350 bytes de línea de estado y cabeceras (Render/Cloudflare)
  if (code > 0) st.down += resp.length() + 350;

  connected = KEEP_ALIVE && code > 0 && http.connected();
  if (!KEEP_ALIVE) http.end();

  bool ok = code == 200 || code == 201;
  ok ? st.ok++ : st.fail++;
  if (!ok) Serial.printf("HTTP %d %s\n", code, code > 0 ? resp.substring(0, 120).c_str() : http.errorToString(code).c_str());
  return ok;
}

void report() {
  uint32_t n = st.ok + st.fail;
  if (!n) return;
  uint64_t tlsBytes = (uint64_t)st.conns * TLS_HANDSHAKE_EST;
  Serial.println(F("---- HTTP ----"));
  Serial.printf("envios ok/fallo : %lu / %lu\n", (unsigned long)st.ok, (unsigned long)st.fail);
  Serial.printf("conexiones      : %lu  (TLS estimado %llu B)\n", (unsigned long)st.conns, tlsBytes);
  Serial.printf("subida / bajada : %llu / %llu B\n", st.up, st.down);
  Serial.printf("por envio       : %llu B app, %llu B con TLS\n", (st.up + st.down) / n, (st.up + st.down + tlsBytes) / n);
  Serial.printf("latencia media  : %lu ms\n", (unsigned long)(st.msSum / n));
}

void setup() {
  Serial.begin(115200);
  randomSeed(esp_random());
  wifiConnect();
  tls.setInsecure();   // prueba de tráfico: sin validar el certificado. En producción usa setCACert().
}

void loop() {
  static uint32_t lastSend = 0, lastReport = 0;
  wifiConnect();
  if (millis() - lastSend >= SEND_EVERY_MS) { lastSend = millis(); sendBatch(); }
  if (millis() - lastReport >= REPORT_EVERY_MS) { lastReport = millis(); report(); }
}
