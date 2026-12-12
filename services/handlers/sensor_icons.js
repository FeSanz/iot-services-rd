/**
 * Iconos de sensores (2026-12-12). Copia del catálogo de la app (mes: src/app/models/sensor-icons.ts):
 * nombre del icono, etiqueta y palabras clave. Sirve para dos cosas al dar de alta un sensor solo:
 *  - validar el `icon` que manda el equipo (solo se aceptan nombres de esta lista);
 *  - si no manda, proponerlo por el nombre de la variable (misma regla que la app).
 * Si se agrega un icono en la app, agregarlo aquí también.
 */
const ICONS = [
    ['thermometer-outline', 'Temperatura', 'temp temperatura termo thermo calor grados celsius fahrenheit sellado horno'],
    ['water-outline', 'Humedad', 'humedad hum humidity rocio'],
    ['mes-drop-percent', 'Humedad relativa', 'hr relativa'],
    ['sunny-outline', 'Luz', 'luz lux luminosidad iluminacion light uv radiacion solar'],
    ['moon-outline', 'Noche', 'noche oscuridad'],
    ['snow-outline', 'Frío', 'frio refrigeracion congelador cooling chiller hielo'],
    ['flame-outline', 'Fuego / gas', 'fuego flama llama quemador combustion gas lp'],
    ['mes-heater', 'Calefacción', 'calefaccion heater resistencia calentador'],
    ['cloud-outline', 'Gas / CO₂', 'co2 co gases voc calidad aire ppm emision'],
    ['mes-smoke', 'Humo', 'humo smoke detector incendio'],
    ['mes-wind', 'Viento', 'viento wind anemometro aire velocidad_aire'],
    ['rainy-outline', 'Lluvia', 'lluvia rain pluviometro precipitacion'],
    ['thunderstorm-outline', 'Tormenta', 'tormenta rayo'],
    ['partly-sunny-outline', 'Clima', 'clima weather estacion'],
    ['leaf-outline', 'Ambiental', 'ambiental eco verde suelo planta invernadero'],
    ['volume-high-outline', 'Ruido', 'ruido sonido db decibel sound microfono mic audio'],
    ['mes-ph', 'pH / química', 'ph orp conductividad quimica cloro turbidez oxigeno'],
    ['flask-outline', 'Laboratorio', 'laboratorio muestra concentracion densidad brix'],
    ['nuclear-outline', 'Radiación', 'radiacion nuclear'],
    ['flash-outline', 'Energía', 'energia kwh consumo electricidad energy'],
    ['mes-power', 'Potencia', 'potencia kw watts watt power kva'],
    ['mes-voltage', 'Voltaje', 'voltaje volt volts tension vac vdc'],
    ['mes-current', 'Corriente', 'corriente amper amperes amp amperaje'],
    ['mes-frequency', 'Frecuencia', 'frecuencia hz hertz onda'],
    ['mes-resistance', 'Resistencia', 'ohm ohms impedancia aislamiento'],
    ['mes-plug', 'Toma / carga', 'toma enchufe carga contacto plug'],
    ['mes-solar', 'Solar', 'panel fotovoltaico pv inversor'],
    ['battery-half-outline', 'Batería', 'bateria battery pila ups'],
    ['battery-charging-outline', 'Cargando', 'cargador cargando charging'],
    ['bulb-outline', 'Lámpara', 'lampara foco luminaria'],
    ['power-outline', 'Encendido', 'encendido on off estado power arranque marcha run pantalla display screen'],
    ['mes-relay', 'Relevador', 'relevador relay contactor interruptor switch salida entrada digital di do'],
    ['toggle-outline', 'Interruptor', 'toggle selector habilitado'],
    ['pulse-outline', 'Señal', 'senal signal analogica 4-20 ma pulso'],
    ['magnet-outline', 'Magnético', 'magnetico iman hall campo'],
    ['speedometer-outline', 'Presión', 'presion pressure psi bar kpa manometro vacio'],
    ['mes-flow', 'Caudal', 'caudal flujo flow gasto lpm gpm m3h'],
    ['mes-level', 'Nivel', 'nivel level llenado'],
    ['mes-tank', 'Tanque', 'tanque tank cisterna silo deposito tinaco'],
    ['mes-valve', 'Válvula', 'valvula valve apertura compuerta'],
    ['mes-pump', 'Bomba', 'bomba pump bombeo'],
    ['mes-pipe', 'Tubería', 'tuberia pipe linea ducto'],
    ['mes-filter', 'Filtro', 'filtro filter saturacion diferencial'],
    ['mes-compressor', 'Compresor', 'compresor compressor aire_comprimido'],
    ['color-fill-outline', 'Dosificación', 'dosificacion llenadora dosis pintura tinta'],
    ['beaker-outline', 'Mezcla', 'mezcla reactor batch receta'],
    ['mes-motor', 'Motor', 'motor drive variador vfd'],
    ['sync-outline', 'RPM / giro', 'rpm giro rotacion revoluciones husillo spindle'],
    ['mes-vibration', 'Vibración', 'vibracion vibration aceleracion acelerometro accel accelerometer acc imu mm/s rodamiento'],
    ['mes-torque', 'Torque', 'torque par apriete nm'],
    ['mes-fan', 'Ventilador', 'ventilador fan extractor soplador blower'],
    ['mes-turbine', 'Turbina', 'turbina turbine helice agitador'],
    ['cog-outline', 'Engrane', 'engrane transmision reductor caja gear'],
    ['scale-outline', 'Peso', 'peso weight bascula kg carga celda tonelada'],
    ['barbell-outline', 'Fuerza', 'fuerza force newton prensa tonelaje'],
    ['construct-outline', 'Herramienta', 'herramienta tool desgaste mantenimiento'],
    ['mes-robot', 'Robot', 'robot brazo eje axis'],
    ['mes-oven', 'Horno', 'estufa secador autoclave'],
    ['mes-counter', 'Contador', 'contador conteo count piezas pzs unidades total acumulado produccion'],
    ['cube-outline', 'Piezas', 'pieza producto caja cajas paquete empaque'],
    ['layers-outline', 'Lotes', 'lote lotes capas tarima pallet'],
    ['mes-conveyor', 'Banda', 'banda conveyor transportador linea'],
    ['trending-up-outline', 'Velocidad', 'velocidad speed ppm cadencia ritmo tasa rate'],
    ['timer-outline', 'Ciclo', 'ciclo cycle takt tiempo_ciclo intervalo interval periodo muestreo'],
    ['time-outline', 'Tiempo', 'tiempo horas horometro uptime duracion'],
    ['hourglass-outline', 'Paro', 'paro downtime espera detenido'],
    ['stats-chart-outline', 'OEE', 'oee disponibilidad rendimiento calidad eficiencia kpi'],
    ['mes-gauge-bar', 'Porcentaje', 'porcentaje percent avance'],
    ['checkmark-circle-outline', 'Buenas', 'buenas ok aprobado aceptadas'],
    ['close-circle-outline', 'Rechazos', 'rechazo rechazos scrap merma defecto malas'],
    ['barcode-outline', 'Código', 'codigo barcode lector scanner'],
    ['print-outline', 'Impresión', 'impresora etiqueta etiquetadora'],
    ['warning-outline', 'Alarma', 'alarma alarm falla fault error paro_emergencia'],
    ['mes-stack-light', 'Torreta', 'torreta andon baliza semaforo'],
    ['notifications-outline', 'Aviso', 'aviso alerta notificacion timbre'],
    ['mes-door', 'Puerta', 'puerta door acceso guarda porton abierto cerrado'],
    ['lock-closed-outline', 'Bloqueo', 'bloqueo candado lock interlock seguro'],
    ['shield-checkmark-outline', 'Seguridad', 'seguridad safety proteccion'],
    ['eye-outline', 'Presencia', 'presencia deteccion fotocelda vision sensor_optico'],
    ['walk-outline', 'Movimiento', 'movimiento pir motion persona'],
    ['videocam-outline', 'Cámara', 'camara video cctv'],
    ['skull-outline', 'Tóxico', 'toxico peligro h2s amoniaco'],
    ['medkit-outline', 'Emergencia', 'emergencia botiquin'],
    ['location-outline', 'GPS', 'gps ubicacion latitud longitud posicion'],
    ['compass-outline', 'Rumbo', 'rumbo orientacion brujula heading'],
    ['mes-ruler', 'Distancia', 'distancia longitud largo espesor altura ancho mm cm metros'],
    ['mes-angle', 'Ángulo', 'angulo inclinacion tilt grados_angulo'],
    ['mes-proximity', 'Proximidad', 'proximidad ultrasonico radar inductivo capacitivo'],
    ['move-outline', 'Posición', 'encoder carrera desplazamiento eje_x'],
    ['car-outline', 'Vehículo', 'vehiculo camion flotilla montacargas'],
    ['navigate-outline', 'Ruta', 'ruta navegacion'],
    ['wifi-outline', 'Wi-Fi', 'wifi rssi red wlan'],
    ['cellular-outline', 'Celular', 'celular lte 4g gsm cobertura'],
    ['bluetooth-outline', 'Bluetooth', 'bluetooth ble beacon'],
    ['radio-outline', 'Radio', 'radio lora rf antena'],
    ['hardware-chip-outline', 'Equipo', 'plc cpu chip controlador gateway esp32'],
    ['server-outline', 'Servidor', 'servidor memoria disco'],
    ['analytics-outline', 'Tendencia', 'tendencia promedio indice'],
    ['calculator-outline', 'Cálculo', 'calculo calculado formula'],
    ['cash-outline', 'Costo', 'costo precio dinero'],
    ['help-outline', 'Sin tipo', ''],
].map(([name, label, kw]) => ({ name, label, kw: kw.split(' ').filter(Boolean) }));

const NAMES = new Set(ICONS.map(i => i.name));
const norm = t => String(t ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** true si el nombre es un icono del catálogo. */
function isSensorIcon(name) { return typeof name === 'string' && NAMES.has(name); }

/** Icono que mejor coincide con el texto (nombre o variable), o null. */
function suggestSensorIcon(text) {
    const t = norm(text).replace(/[^a-z0-9/%]+/g, ' ').trim();
    if (!t) return null;
    const words = t.split(' ');
    let best = null, score = 0;
    for (const ic of ICONS) {
        for (const k of ic.kw) {
            // palabra completa vale más que un prefijo; las palabras clave largas ganan a las cortas
            const full = words.includes(k);
            const pre = !full && k.length >= 4 && words.some(w => w.startsWith(k) || (w.length >= 4 && k.startsWith(w)));
            const s = full ? 100 + k.length : pre ? 50 + k.length : 0;
            if (s > score) { score = s; best = ic.name; }
        }
    }
    return best;
}

module.exports = { ICONS, isSensorIcon, suggestSensorIcon };
