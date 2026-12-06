/*
  Simulador MQTT — ESP32 (Arduino core 3.x, que trae el cliente MQTT de ESP-IDF 5)
  Envía las mismas lecturas simuladas por MQTT sobre WebSocket seguro (wss://<host>/mqtt) y cuenta el tráfico.
  También escucha los comandos del tablero (interruptor, deslizador, entrada de valor) y confirma el valor.

  - Usuario de la conexión = token del dispositivo (sin contraseña).
  - Publica en  sensores/batch/<id>  el mismo cuerpo que POST /sensorsData.
  - Se suscribe a  comandos/<MACHINE_ID>/#  → {"value", "command_id", "sensor_id", "ts"}.
  PubSubClient no sirve aquí: no habla WebSocket.

  Qué mide (nivel de aplicación; para el consumo real con TLS mira el contador del router o del APN):
    - bytes de cada paquete MQTT (cabecera + tema + cuerpo) más el marco WebSocket
    - conexiones abiertas (saludo TLS + cambio a WebSocket) y los PING de mantenimiento
*/
#include <WiFi.h>
#include "mqtt_client.h"
#include "esp_crt_bundle.h"

// ------------------------------------------------------------------ configuración
const char* WIFI_SSID = "TU_WIFI";
const char* WIFI_PASS = "TU_CLAVE";
const char* TOKEN     = "TOKEN_DEL_DISPOSITIVO";   // Dispositivos → (equipo) → Token. No lo subas a un repositorio.

const uint32_t SEND_EVERY_MS   = 5000;    // cada cuánto se envía un lote (igual en los dos programas para comparar)
const uint32_t REPORT_EVERY_MS = 60000;   // cada cuánto se imprime el resumen de tráfico

const char* BROKER_URI = "wss://iot-services-rd-ww45.onrender.com/mqtt";
const int   MACHINE_ID = 0;               // id del dispositivo en la plataforma (para recibir comandos); 0 = no escuchar
const int   KEEPALIVE_S = 60;
const uint32_t TLS_HANDSHAKE_EST = 5000;  // bytes estimados por saludo TLS
const uint32_t WS_UPGRADE_EST    = 450;   // bytes estimados del cambio a WebSocket (petición + respuesta)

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
struct Stats { uint32_t ok, fail, conns, cmds; uint64_t up, down; } st = {};

esp_mqtt_client_handle_t client = nullptr;
volatile bool mqttUp = false;
char batchTopic[40];
char cmdTopic[40];

// Paquete PUBLISH QoS 0: 1 + longitud restante (1–2) + 2 + tema + cuerpo; marco WebSocket: 2–4 de cabecera + 4 de máscara al subir
uint32_t publishBytes(size_t topicLen, size_t payloadLen, bool upstream) {
  uint32_t rem = 2 + topicLen + payloadLen;
  uint32_t pkt = 1 + (rem < 128 ? 1 : 2) + rem;
  return pkt + (pkt < 126 ? 2 : 4) + (upstream ? 4 : 0);
}

// Un comando del tablero: se aplica (aquí solo se imprime) y se confirma publicando el valor como lectura
void onCommand(const char* topic, int topicLen, const char* data, int dataLen) {
  st.cmds++;
  st.down += publishBytes(topicLen, dataLen, false);
  String t(topic, topicLen), body(data, dataLen);
  int slash = t.lastIndexOf('/');
  String var = slash >= 0 ? t.substring(slash + 1) : t;
  int k = body.indexOf("\"value\"");
  if (k < 0) return;
  int c = body.indexOf(':', k);
  float value = body.substring(c + 1).toFloat();
  Serial.printf("comando %s = %.3f\n", var.c_str(), value);

  String ackTopic = "sensores/" + var + "/data";
  char ack[48];
  int n = snprintf(ack, sizeof(ack), "{\"value\":%.3f}", value);
  if (esp_mqtt_client_publish(client, ackTopic.c_str(), ack, n, 0, 0) >= 0) st.up += publishBytes(ackTopic.length(), n, true);
}

void onMqtt(void*, esp_event_base_t, int32_t id, void* data) {
  esp_mqtt_event_handle_t e = (esp_mqtt_event_handle_t)data;
  switch ((esp_mqtt_event_id_t)id) {
    case MQTT_EVENT_CONNECTED:
      mqttUp = true; st.conns++;
      // CONNECT (~14 + id de cliente + usuario) y CONNACK (4), cada uno en su marco WebSocket
      st.up += 14 + 20 + strlen(TOKEN) + 8; st.down += 4 + 2;
      if (MACHINE_ID > 0) {
        esp_mqtt_client_subscribe(client, cmdTopic, 0);
        st.up += 5 + strlen(cmdTopic) + 2 + 6; st.down += 5 + 2;   // SUBSCRIBE + SUBACK
      }
      Serial.println("MQTT conectado");
      break;
    case MQTT_EVENT_DISCONNECTED: mqttUp = false; Serial.println("MQTT desconectado"); break;
    case MQTT_EVENT_DATA: onCommand(e->topic, e->topic_len, e->data, e->data_len); break;
    default: break;
  }
}

bool sendBatch() {
  if (!mqttUp) { st.fail++; return false; }
  char body[220];
  size_t len = buildBody(body, sizeof(body));
  int r = esp_mqtt_client_publish(client, batchTopic, body, len, 0, 0);   // QoS 0, sin retener
  if (r < 0) { st.fail++; return false; }
  st.ok++; st.up += publishBytes(strlen(batchTopic), len, true);
  return true;
}

void report() {
  uint32_t n = st.ok + st.fail;
  if (!n) return;
  // PINGREQ + PINGRESP por cada intervalo de mantenimiento sin tráfico (aquí casi nunca: se publica más seguido)
  uint64_t handshake = (uint64_t)st.conns * (TLS_HANDSHAKE_EST + WS_UPGRADE_EST);
  Serial.println(F("---- MQTT ----"));
  Serial.printf("envios ok/fallo : %lu / %lu\n", (unsigned long)st.ok, (unsigned long)st.fail);
  Serial.printf("conexiones      : %lu  (TLS + WebSocket estimado %llu B)\n", (unsigned long)st.conns, handshake);
  Serial.printf("comandos        : %lu\n", (unsigned long)st.cmds);
  Serial.printf("subida / bajada : %llu / %llu B\n", st.up, st.down);
  Serial.printf("por envio       : %llu B app, %llu B con TLS\n", (st.up + st.down) / n, (st.up + st.down + handshake) / n);
}

void setup() {
  Serial.begin(115200);
  randomSeed(esp_random());
  wifiConnect();

  snprintf(batchTopic, sizeof(batchTopic), "sensores/batch/%06lx", (unsigned long)(ESP.getEfuseMac() & 0xFFFFFF));
  snprintf(cmdTopic, sizeof(cmdTopic), "comandos/%d/#", MACHINE_ID);

  esp_mqtt_client_config_t cfg = {};
  cfg.broker.address.uri = BROKER_URI;
  cfg.broker.verification.crt_bundle_attach = esp_crt_bundle_attach;   // valida el certificado con el paquete de CA del core
  cfg.credentials.username = TOKEN;
  cfg.session.keepalive = KEEPALIVE_S;
  cfg.network.reconnect_timeout_ms = 5000;
  client = esp_mqtt_client_init(&cfg);
  esp_mqtt_client_register_event(client, MQTT_EVENT_ANY, onMqtt, nullptr);
  esp_mqtt_client_start(client);
}

void loop() {
  static uint32_t lastSend = 0, lastReport = 0;
  wifiConnect();
  if (millis() - lastSend >= SEND_EVERY_MS) { lastSend = millis(); sendBatch(); }
  if (millis() - lastReport >= REPORT_EVERY_MS) { lastReport = millis(); report(); }
  delay(10);
}
