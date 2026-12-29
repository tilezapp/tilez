package app.casa

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import org.json.JSONObject

/**
 * `device.watchSensor`: the proximity and light sensors, read only while the app asks and is in
 * front (docs/specs/settings.md AP-2). Readings are passed on as they come, `sensor` host events;
 * whether they mean someone is near is the app's to decide. Main thread only: the sensor callbacks
 * come on the main looper.
 */
class DeviceSensors(context: Context) {
    private val manager = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val sensors = mapOf(
        "proximity" to manager.getDefaultSensor(Sensor.TYPE_PROXIMITY),
        "light" to manager.getDefaultSensor(Sensor.TYPE_LIGHT),
    ).filterValues { it != null }.mapValues { it.value!! }

    /** The sensors the app asked for; stopped in the background, started again in front. */
    private val wanted = HashSet<String>()
    private var isInFront = true

    /** Where readings go: the bridge's host events. */
    var onReading: ((JSONObject) -> Unit)? = null

    /** The sensors this device has, for `device.info`. */
    val available: List<String> get() = sensors.keys.sorted()

    private val listener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
            val value = event.values.firstOrNull() ?: return
            val reading = when (event.sensor.type) {
                // Most report the distance in cm, some only 0 and their range: near is anything below the range.
                Sensor.TYPE_PROXIMITY -> JSONObject().put("type", "sensor").put("sensor", "proximity").put("near", value < event.sensor.maximumRange)
                Sensor.TYPE_LIGHT -> JSONObject().put("type", "sensor").put("sensor", "light").put("lux", value.toDouble())
                else -> return
            }
            onReading?.invoke(reading)
        }

        override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) {}
    }

    /** Starts or stops a sensor; false when the device has no such sensor. */
    fun watch(name: String, enabled: Boolean): Boolean {
        val sensor = sensors[name] ?: return false
        if (enabled) {
            if (wanted.add(name) && isInFront) start(sensor)
        } else if (wanted.remove(name)) {
            manager.unregisterListener(listener, sensor)
        }
        return true
    }

    /** The app went to the background: no sensor runs. */
    fun pause() {
        isInFront = false
        manager.unregisterListener(listener)
    }

    /** In front again: what the app asked for runs again. */
    fun resume() {
        isInFront = true
        wanted.mapNotNull { sensors[it] }.forEach(::start)
    }

    /** The page went away: what it asked for no longer counts. */
    fun stopAll() {
        wanted.clear()
        manager.unregisterListener(listener)
    }

    private fun start(sensor: Sensor) {
        // About five readings a second at most: enough to see a hand pass.
        manager.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_NORMAL)
    }
}
