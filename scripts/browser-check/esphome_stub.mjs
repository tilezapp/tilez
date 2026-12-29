// A stand-in ESPHome device on 127.0.0.1, for browser checks of the ESPHome driver without a real
// device (README.md; esphome-driver spec §4). It speaks the native API, plain or encrypted with a
// made-up key, from the driver's own test device (packages/drivers/test/support).
//
// Its entities: a real Pico W sensor as recorded (five sensors and a Restart button, a setup
// button), and four that take commands: a switch "Relay", a light "Lamp" (dimmable, white 2000 to
// 6536 K, and color), a climate "Air Conditioner" (as an SLWF-01Pro lists it: modes, fan
// modes, swing, presets), and a button "Doorbell". A command changes the state as a device would, so
// a tile follows it. The temperature goes up by 0.1 °C every few seconds, for live updates.
//
// The log has each message a client sends by its type number (esphome_messages.ts, MESSAGE and
// COMMAND), and each command with what it set.
//
// Usage: node scripts/browser-check/esphome_stub.mjs <log file> [--port 16053] [--key <base64> | --provisionable] [--every <seconds>]
// --provisionable: encryption supported, no key yet (QE-6): it takes plain clients and the setup key, and a
// key a client gives it, after which it asks for that one (until it is stopped: the key is not kept).
// A dashboard reads it as { "driver": "esphome", "config": { "host": "127.0.0.1", "port": 16053, "key": "<the same key>" } }.
// Needs Node 23.6 or later (it loads the TypeScript of the test device).
import { appendFileSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { parseArgs } from 'node:util';

const root = new URL('../../', import.meta.url);
const { FakeEsphomeDevice } = await import(new URL('packages/drivers/test/support/fake_esphome_device.ts', root).href);
const { ProtobufMessage, ProtobufWriter } = await import(new URL('packages/util/src/index.ts', root).href);

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { port: { type: 'string', default: '16053' }, key: { type: 'string' }, provisionable: { type: 'boolean', default: false }, every: { type: 'string', default: '5' } },
});
const [logFile] = positionals;
if (!logFile) {
  console.error('usage: node esphome_stub.mjs <log file> [--port 16053] [--key <base64> | --provisionable] [--every <seconds>]');
  process.exit(2);
}

const log = (line) => appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);

const fixture = JSON.parse(readFileSync(new URL('packages/drivers/test/fixtures/esphome/pico_temp_sensor.json', root), 'utf8'));
const packets = fixture.packets.map((packet) => ({ type: packet.type, payload: Uint8Array.from(Buffer.from(packet.payload, 'hex')) }));
const LIST_DONE = 19;
const SENSOR_STATE = 25;

const key = values.key ? Uint8Array.from(Buffer.from(values.key, 'base64')) : undefined;
if (key && key.length !== 32) {
  console.error('--key must be 32 bytes, base64');
  process.exit(2);
}

// ---- The entities that take commands (field numbers: api.proto, as esphome_messages.ts reads them)

const RELAY = 101;
const LAMP = 102;
const AIR_CONDITIONER = 103;
const DOORBELL = 104;

const CLIMATE_MODES = ['off', 'heat_cool', 'cool', 'heat', 'fan_only', 'dry', 'auto'];
const FAN_MODES = ['on', 'off', 'auto', 'low', 'medium', 'high', 'middle', 'focus', 'diffuse', 'quiet'];
const PRESETS = ['none', 'home', 'away', 'boost', 'comfort', 'eco', 'sleep', 'activity'];

const extraEntities = [
  { type: 17, payload: new ProtobufWriter().string(1, 'relay').fixed32(2, RELAY).string(3, 'Relay').finish() },
  { type: 15, payload: new ProtobufWriter().string(1, 'lamp').fixed32(2, LAMP).string(3, 'Lamp').uints(12, [11, 35]).float(9, 153).float(10, 500).finish() },
  {
    type: 46,
    payload: new ProtobufWriter()
      .string(1, 'air_conditioner').fixed32(2, AIR_CONDITIONER).string(3, 'Air Conditioner')
      .bool(5, true).uints(7, [0, 1, 2, 3, 4, 5]).float(8, 17).float(9, 30).float(10, 0.5)
      .uints(13, [2, 3, 4, 5]).uints(14, [0, 1, 2, 3]).strings(15, ['silent', 'turbo'])
      .uints(16, [0, 3, 5, 6]).strings(17, ['freeze protection'])
      .finish(),
  },
  { type: 61, payload: new ProtobufWriter().string(1, 'doorbell').fixed32(2, DOORBELL).string(3, 'Doorbell').finish() },
];

const state = {
  relay: false,
  lamp: { on: true, brightness: 0.6, colorMode: 11, rgb: [1, 1, 1], mireds: 370 },
  climate: { mode: 2, current: 26.5, target: 22, fanMode: 2, customFanMode: '', swing: 0, preset: 0, customPreset: '' },
};

const relayState = () => ({ type: 26, payload: new ProtobufWriter().fixed32(1, RELAY).bool(2, state.relay).finish() });
const lampState = () => {
  const lamp = state.lamp;

  return {
    type: 24,
    payload: new ProtobufWriter().fixed32(1, LAMP).bool(2, lamp.on).float(3, lamp.brightness).uint(11, lamp.colorMode)
      .float(4, lamp.rgb[0]).float(5, lamp.rgb[1]).float(6, lamp.rgb[2]).float(8, lamp.mireds).finish(),
  };
};
const climateState = () => {
  const climate = state.climate;

  return {
    type: 47,
    payload: new ProtobufWriter().fixed32(1, AIR_CONDITIONER).uint(2, climate.mode).float(3, climate.current).float(4, climate.target)
      .uint(9, climate.fanMode).string(11, climate.customFanMode).uint(10, climate.swing).uint(12, climate.preset).string(13, climate.customPreset).finish(),
  };
};

/** Applies a command as the device would, logs it, and gives the new state. */
function onCommand(packet) {
  const fields = new ProtobufMessage(packet.payload);
  const entity = fields.fixed32(1);

  switch (packet.type) {
    case 33:
      state.relay = fields.bool(2);
      log(`command switch Relay ${state.relay ? 'on' : 'off'}`);
      return [relayState()];

    case 32: {
      const lamp = state.lamp;
      if (fields.bool(2)) {
        lamp.on = fields.bool(3);
      }
      if (fields.bool(4)) {
        lamp.brightness = fields.float(5);
      }
      if (fields.bool(22)) {
        lamp.colorMode = fields.uint32(23);
      }
      if (fields.bool(6)) {
        lamp.rgb = [fields.float(7), fields.float(8), fields.float(9)];
      }
      if (fields.bool(12)) {
        lamp.mireds = fields.float(13);
      }
      log(`command light Lamp ${JSON.stringify(lamp)}`);
      return [lampState()];
    }

    case 48: {
      const climate = state.climate;
      if (fields.bool(2)) {
        climate.mode = fields.uint32(3);
      }
      if (fields.bool(4)) {
        climate.target = fields.float(5);
      }
      if (fields.bool(12)) {
        climate.fanMode = fields.uint32(13);
        climate.customFanMode = '';
      }
      if (fields.bool(16)) {
        climate.customFanMode = fields.string(17);
      }
      if (fields.bool(14)) {
        climate.swing = fields.uint32(15);
      }
      if (fields.bool(18)) {
        climate.preset = fields.uint32(19);
        climate.customPreset = '';
      }
      if (fields.bool(20)) {
        climate.customPreset = fields.string(21);
      }
      log(`command climate Air Conditioner mode ${CLIMATE_MODES[climate.mode]}, set point ${climate.target}, fan ${climate.customFanMode || FAN_MODES[climate.fanMode]}, swing ${climate.swing}, preset ${climate.customPreset || PRESETS[climate.preset]}`);
      return [climateState()];
    }

    case 62:
      log(`command button ${entity === DOORBELL ? 'Doorbell' : `key ${entity}`} pressed`);
      return [];

    default:
      log(`command of type ${packet.type}, not taken`);
      return [];
  }
}

const device = new FakeEsphomeDevice({
  entities: [...packets.filter((packet) => packet.type !== LIST_DONE && packet.type !== SENSOR_STATE), ...extraEntities],
  states: [...packets.filter((packet) => packet.type === SENSOR_STATE), relayState(), lampState(), climateState()],
  name: 'temp-sensor-stand-in',
  friendlyName: 'Stand-in Temp Sensor',
  ...(key ? { key } : {}),
  provisionable: values.provisionable,
  onPacket: (packet) => {
    log(`received ${packet.type}`);
    if (packet.type === 124) {
      log('given a key');
    }
  },
  onCommand,
});

// The Temperature entity: its key and first value from the recording; then up by 0.1 °C each time.
const TEMPERATURE_KEY = 899752953;
let temperature = 24.6;
setInterval(() => {
  temperature = Math.round((temperature + 0.1) * 10) / 10;
  device.sendState({ type: SENSOR_STATE, payload: new ProtobufWriter().fixed32(1, TEMPERATURE_KEY).float(2, temperature).finish() });
}, Number(values.every) * 1000);

const server = net.createServer((client) => {
  const link = device.connect();
  log(`client from ${client.remoteAddress}:${client.remotePort}`);

  client.on('data', (data) => {
    link.send(new Uint8Array(data)).catch(() => client.destroy());
  });
  client.on('close', () => {
    log('client closed');
    void link.close();
  });
  client.on('error', () => client.destroy());
  link.onData((data) => client.write(data));
  link.onClose(() => client.end());
});

server.listen(Number(values.port), '127.0.0.1', () => {
  const how = key ? ', encrypted' : values.provisionable ? ', without a key yet' : '';
  log(`listening on 127.0.0.1:${values.port}${how}`);
  console.log(`ESPHome stand-in on 127.0.0.1:${values.port}${how}`);
});
