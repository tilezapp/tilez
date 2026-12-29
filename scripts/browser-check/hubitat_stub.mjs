// A stand-in for a Hubitat hub's Maker API on 127.0.0.1, for browser checks that send commands
// without a real device (README.md). It answers what the Hubitat driver asks (`devices`,
// `devices/all`, `devices/<id>/<command>[/<argument>]`) from a list of devices, and logs each
// request's method and path, without the token, a line each.
//
// Usage: node scripts/browser-check/hubitat_stub.mjs <config.json> <log file>
// The config: { "port": 8099, "appId": 1, "devices": [{ "id": "7", "label": "Doorbell button",
//   "attributes": { "level": 42 }, "commands": ["push", "setLevel"], "fails": false }] }
// A device with "fails": true answers 500 to its commands. "on" and "off" set its `switch`,
// "setLevel" its `level`, "setColorTemperature" its `colorTemperature`, "setColor" (the hub's
// map of hue, saturation and level) its `hue` and `saturation`, a thermostat's "setHeatingSetpoint",
// "setCoolingSetpoint" and "setThermostatSetpoint" their set points and "setThermostatMode" its
// `thermostatMode`, so that a tile shows what a command did.
import { appendFileSync, readFileSync } from 'node:fs';
import http from 'node:http';

const [configFile, logFile] = process.argv.slice(2);
if (!configFile || !logFile) {
  console.error('usage: node hubitat_stub.mjs <config.json> <log file>');
  process.exit(2);
}

const config = JSON.parse(readFileSync(configFile, 'utf8'));
const appId = String(config.appId ?? 1);
const devices = config.devices.map((device) => ({
  id: String(device.id),
  name: device.label,
  label: device.label,
  type: device.type ?? 'Virtual',
  room: device.room ?? 'Check',
  attributes: { ...(device.attributes ?? {}) },
  commands: (device.commands ?? []).map((command) => ({ command })),
  fails: device.fails === true,
}));
const listed = (device) => ({ id: device.id, name: device.name, label: device.label, type: device.type, room: device.room });
const full = ({ fails: _fails, ...device }) => device;

const answer = (response, status, body) => {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
};

http
  .createServer((request, response) => {
    const url = new URL(request.url, 'http://stub');
    appendFileSync(logFile, `${new Date().toISOString()} ${request.method} ${url.pathname}\n`);
    const prefix = `/apps/api/${appId}/`;
    if (!url.pathname.startsWith(prefix)) {
      return answer(response, 404, { error: 'not the Maker API' });
    }

    const [first, id, command, argument] = url.pathname.slice(prefix.length).split('/').map(decodeURIComponent);
    if (first !== 'devices') {
      return answer(response, 404, { error: 'unknown' });
    }
    if (id === undefined || id === '') {
      return answer(response, 200, devices.map(listed));
    }
    if (id === 'all') {
      return answer(response, 200, devices.map(full));
    }

    const device = devices.find((each) => each.id === id);
    if (!device) {
      return answer(response, 404, { error: `no device ${id}` });
    }
    if (command === undefined) {
      return answer(response, 200, full(device));
    }
    if (device.fails) {
      return answer(response, 500, { error: 'this device fails on purpose' });
    }
    if (command === 'on' || command === 'off') {
      device.attributes.switch = command;
    }
    if (command === 'setLevel' && argument !== undefined) {
      device.attributes.level = Number(argument);
      device.attributes.switch = Number(argument) > 0 ? 'on' : 'off';
    }
    if (command === 'setColorTemperature' && argument !== undefined) {
      Object.assign(device.attributes, { colorTemperature: Number(argument), colorMode: 'CT', switch: 'on' });
    }
    if (command === 'setColor' && argument !== undefined) {
      const map = JSON.parse(argument);
      Object.assign(device.attributes, { hue: map.hue, saturation: map.saturation, level: map.level, colorMode: 'RGB', switch: 'on' });
    }
    const setpoint = { setHeatingSetpoint: 'heatingSetpoint', setCoolingSetpoint: 'coolingSetpoint', setThermostatSetpoint: 'thermostatSetpoint' }[command];
    if (setpoint && argument !== undefined) {
      device.attributes[setpoint] = Number(argument);
    }
    if (command === 'setThermostatMode' && argument !== undefined) {
      device.attributes.thermostatMode = argument;
    }
    answer(response, 200, {});
  })
  .listen(config.port ?? 8099, '127.0.0.1');
