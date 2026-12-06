// Tests run the plugin against Homebridge's real API + HAP (devDependency),
// with the TCC network layer replaced by fakes.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { HomebridgeAPI } = await import(new URL('../node_modules/homebridge/dist/api.js', import.meta.url));
const plugin = require('../index.js');
const { parseConfig } = plugin;
const tcc = require('../lib/tcc.js');
const { TccFanPlatform, PLUGIN_NAME, PLATFORM_NAME } = plugin;

const realLogin = tcc.login;
const flush = () => new Promise(resolve => setTimeout(resolve, 20));

function makeLog() {
    const lines = { info: [], warn: [], error: [], debug: [] };
    const log = {};
    for (const level of Object.keys(lines)) log[level] = (...a) => lines[level].push(a.join(' '));
    log.lines = lines;
    return log;
}

function deviceData(fanMode, { hasFan = true } = {}) {
    return { success: true, latestData: { hasFan, fanData: { fanMode, fanModeOnAllowed: true } } };
}

class FakeSession {
    constructor(state) { this.state = state; }
    async getDeviceData(id) {
        this.state.reads.push(id);
        if (this.state.expireNextRead) {
            this.state.expireNextRead = false;
            throw new tcc.SessionExpiredError();
        }
        return deviceData(this.state.mode, { hasFan: this.state.hasFan });
    }
    async setFanMode(id, mode) {
        this.state.sets.push([id, mode]);
        if (this.state.failSet) throw new Error('boom');
        if (this.state.timeoutSet) {
            const err = new Error('timeout of 30000ms exceeded');
            err.code = 'ECONNABORTED';
            throw err; // TCC never answered; it may or may not apply the mode
        }
        this.state.mode = mode;
    }
}

let api, log, state, platforms;

function stubLogin() {
    tcc.login = async () => {
        state.logins += 1;
        if (state.failLogin) throw new tcc.LoginError('bad credentials');
        return new FakeSession(state);
    };
}

function makePlatform(config, cached = []) {
    const platform = new TccFanPlatform(log, config, api);
    cached.forEach(a => platform.configureAccessory(a));
    platforms.push(platform);
    return platform;
}

const baseConfig = () => ({
    platform: 'tcc-fan', name: 'TCC Fan', username: 'u@example.com', password: 'pw',
    devices: [{ deviceID: '1811704', name: 'House Fan' }],
});

function events() {
    const seen = { registered: [], unregistered: [], updated: [] };
    api.on('registerPlatformAccessories', a => seen.registered.push(...a));
    api.on('unregisterPlatformAccessories', a => seen.unregistered.push(...a));
    api.on('updatePlatformAccessories', a => seen.updated.push(...a));
    return seen;
}

function switches(accessory) {
    const { Service, Characteristic } = api.hap;
    const out = {};
    for (const s of accessory.services.filter(s => s.UUID === Service.Switch.UUID)) {
        out[s.subtype] = s.getCharacteristic(Characteristic.On).value;
    }
    return out;
}

beforeEach(() => {
    api = new HomebridgeAPI();
    log = makeLog();
    state = { mode: 2, hasFan: true, reads: [], sets: [], logins: 0 };
    platforms = [];
    stubLogin();
});

afterEach(() => {
    platforms.forEach(p => p.stop());
    tcc.login = realLogin;
});

test('stays idle when not configured', async () => {
    const seen = events();
    makePlatform({ platform: 'tcc-fan', name: 'TCC Fan' });
    api.signalFinished();
    await flush();
    assert.equal(state.logins, 0);
    assert.equal(seen.registered.length + seen.unregistered.length, 0);
    assert.match(log.lines.warn.join('\n'), /Not configured/);
});

test('ignores device entries without an ID or name', async () => {
    const config = baseConfig();
    config.devices.push({ name: 'No ID' }, { deviceID: '42' });
    const seen = events();
    makePlatform(config);
    api.signalFinished();
    await flush();
    assert.equal(seen.registered.length, 1);
    assert.equal(log.lines.warn.filter(l => /Ignoring devices\[/.test(l)).length, 2);
});

test('registers a new accessory with the legacy static-platform UUID and mode switches', async () => {
    const seen = events();
    makePlatform(baseConfig());
    api.signalFinished();
    await flush();

    assert.equal(seen.registered.length, 1);
    const acc = seen.registered[0];
    assert.equal(acc.UUID, api.hap.uuid.generate('tcc-fan:House Fan'));
    assert.equal(acc._associatedPlugin, PLUGIN_NAME);
    assert.equal(acc._associatedPlatform, PLATFORM_NAME);
    assert.deepEqual(switches(acc), {
        'mode-auto': false, 'mode-on': false, 'mode-circulate': true, 'mode-follow-schedule': false,
    });
    const { Service, Characteristic } = api.hap;
    assert.equal(acc.getService(Service.Fan), undefined);
    assert.equal(acc.getService(Service.AccessoryInformation).getCharacteristic(Characteristic.SerialNumber).value, '1811704');
});

test('reads before TCC answers report No Response instead of a guess', async () => {
    state.failLogin = true;
    const seen = events();
    makePlatform(baseConfig());
    api.signalFinished();
    await flush();
    const { Service, Characteristic, HAPStatus } = api.hap;
    const on = seen.registered[0].getServiceById(Service.Switch, 'mode-on').getCharacteristic(Characteristic.On);
    await assert.rejects(on.handleGetRequest(), err => err === HAPStatus.SERVICE_COMMUNICATION_FAILURE || err?.hapStatus === HAPStatus.SERVICE_COMMUNICATION_FAILURE);
});

test('restores a cached accessory, drops disabled switches and stale accessories', async () => {
    const { Service } = api.hap;
    const cachedFan = new api.platformAccessory('House Fan', api.hap.uuid.generate('tcc-fan:House Fan'));
    cachedFan.addService(Service.Switch, 'Follow Schedule', 'mode-follow-schedule');
    cachedFan.addService(Service.Fan, 'House Fan');
    const stale = new api.platformAccessory('Old Fan', api.hap.uuid.generate('tcc-fan:Old Fan'));

    const config = baseConfig();
    config.showFollowSchedule = false;
    const seen = events();
    makePlatform(config, [cachedFan, stale]);
    api.signalFinished();
    await flush();

    assert.equal(seen.registered.length, 0);
    assert.deepEqual(seen.unregistered.map(a => a.displayName), ['Old Fan']);
    assert.deepEqual(Object.keys(switches(cachedFan)).sort(), ['mode-auto', 'mode-circulate', 'mode-on']);
    assert.equal(cachedFan.getService(Service.Fan), undefined, 'legacy fan service removed when showFanControl is off');
});

test('tapping a switch sets the mode and flips the others', async () => {
    const seen = events();
    const platform = makePlatform(baseConfig());
    api.signalFinished();
    await flush();
    const acc = seen.registered[0];
    const { Service, Characteristic } = api.hap;

    await acc.getServiceById(Service.Switch, 'mode-follow-schedule').getCharacteristic(Characteristic.On).handleSetRequest(true);
    await [...platform.devices.values()][0].queue;
    await flush();

    assert.deepEqual(state.sets, [['1811704', 3]]);
    assert.deepEqual(switches(acc), {
        'mode-auto': false, 'mode-on': false, 'mode-circulate': false, 'mode-follow-schedule': true,
    });
});

test('turning a switch off falls back to Auto', async () => {
    const seen = events();
    const platform = makePlatform(baseConfig());
    api.signalFinished();
    await flush();
    const { Service, Characteristic } = api.hap;

    await seen.registered[0].getServiceById(Service.Switch, 'mode-circulate').getCharacteristic(Characteristic.On).handleSetRequest(false);
    await [...platform.devices.values()][0].queue;
    assert.deepEqual(state.sets, [['1811704', 0]]);
});

test('turning off a switch that is already off changes nothing (scenes do this)', async () => {
    const seen = events();
    const platform = makePlatform(baseConfig());
    api.signalFinished();
    await flush();
    const acc = seen.registered[0];
    const { Service, Characteristic } = api.hap;
    for (const sub of ['mode-on', 'mode-follow-schedule', 'mode-auto']) {
        await acc.getServiceById(Service.Switch, sub).getCharacteristic(Characteristic.On).handleSetRequest(false);
    }
    await [...platform.devices.values()][0].queue;
    await flush();
    assert.deepEqual(state.sets, []);
    assert.equal(switches(acc)['mode-circulate'], true);
});

test('turning off the active Auto switch keeps Auto (one mode is always on)', async () => {
    state.mode = 0;
    const seen = events();
    const platform = makePlatform(baseConfig());
    api.signalFinished();
    await flush();
    const acc = seen.registered[0];
    const { Service, Characteristic } = api.hap;
    await acc.getServiceById(Service.Switch, 'mode-auto').getCharacteristic(Characteristic.On).handleSetRequest(false);
    await [...platform.devices.values()][0].queue;
    await flush();
    assert.deepEqual(state.sets, []);
    assert.equal(switches(acc)['mode-auto'], true);
});

test('device IDs must be numeric', () => {
    const cfg = baseConfig();
    cfg.devices = [{ deviceID: 'abc', name: 'Bad' }, { deviceID: 1811704, name: 'Good' }];
    const settings = parseConfig(cfg, log);
    assert.deepEqual(settings.devices, [{ deviceID: '1811704', name: 'Good' }]);
    assert.match(log.lines.warn.join('\n'), /must be the number/);
});

test('refresh defaults to 300 s and is never below 60 s', () => {
    const cfg = baseConfig();
    delete cfg.refresh;
    assert.equal(parseConfig(cfg, log).refresh, 300);
    cfg.refresh = 30;
    assert.equal(parseConfig(cfg, log).refresh, 60);
    assert.match(log.lines.warn.join('\n'), /below the minimum/);
    cfg.refresh = 120;
    assert.equal(parseConfig(cfg, log).refresh, 120);
});

test('a failed command reverts the switches to the last confirmed mode', async () => {
    const seen = events();
    const platform = makePlatform(baseConfig());
    api.signalFinished();
    await flush();
    const acc = seen.registered[0];
    const { Service, Characteristic } = api.hap;

    state.failSet = true;
    await acc.getServiceById(Service.Switch, 'mode-on').getCharacteristic(Characteristic.On).handleSetRequest(true);
    await [...platform.devices.values()][0].queue;
    await flush();

    assert.equal(switches(acc)['mode-circulate'], true);
    assert.equal(switches(acc)['mode-on'], false);
    assert.match(log.lines.error.join('\n'), /could not set fan mode to On/);
});

test('a successful command is logged at info level', async () => {
    const seen = events();
    const platform = makePlatform(baseConfig());
    api.signalFinished();
    await flush();
    const { Service, Characteristic } = api.hap;
    await seen.registered[0].getServiceById(Service.Switch, 'mode-on').getCharacteristic(Characteristic.On).handleSetRequest(true);
    await [...platform.devices.values()][0].queue;
    assert.match(log.lines.info.join('\n'), /"House Fan": fan mode set to On/);
});

test('a timed-out command keeps the requested mode until TCC reports otherwise', async () => {
    const seen = events();
    const platform = makePlatform(baseConfig());
    api.signalFinished();
    await flush();
    const acc = seen.registered[0];
    const device = [...platform.devices.values()][0];
    const { Service, Characteristic } = api.hap;

    state.timeoutSet = true;
    await acc.getServiceById(Service.Switch, 'mode-on').getCharacteristic(Characteristic.On).handleSetRequest(true);
    await device.queue;
    await flush();
    assert.equal(switches(acc)['mode-on'], true, 'not reverted on timeout');
    assert.match(log.lines.warn.join('\n'), /did not answer in time while setting On/);
    assert.equal(log.lines.error.length, 0);

    // Within the settle window a disagreeing refresh is ignored...
    await platform.poll();
    assert.equal(switches(acc)['mode-on'], true);
    // ...after it, the thermostat's real mode (still Circulate) wins.
    device.lastCommand.at -= 60_000;
    await platform.poll();
    assert.equal(switches(acc)['mode-on'], false);
    assert.equal(switches(acc)['mode-circulate'], true);
});

test('commands are sent in order, none dropped', async () => {
    const seen = events();
    const platform = makePlatform(baseConfig());
    api.signalFinished();
    await flush();
    const { Service, Characteristic } = api.hap;
    const sw = sub => seen.registered[0].getServiceById(Service.Switch, sub).getCharacteristic(Characteristic.On);

    await Promise.all([sw('mode-on').handleSetRequest(true), sw('mode-auto').handleSetRequest(true)]);
    await [...platform.devices.values()][0].queue;
    assert.deepEqual(state.sets, [['1811704', 1], ['1811704', 0]]);
});

test('an expired session logs in again and retries', async () => {
    const seen = events();
    const platform = makePlatform(baseConfig());
    api.signalFinished();
    await flush();
    assert.equal(state.logins, 1);

    state.expireNextRead = true;
    state.mode = 1;
    await platform.poll();
    assert.equal(state.logins, 2);
    assert.equal(switches(seen.registered[0])['mode-on'], true);
});

test('login failures back off without throwing', async () => {
    state.failLogin = true;
    const platform = makePlatform(baseConfig());
    api.signalFinished();
    await flush();
    await platform.poll(); // inside the backoff window: no new attempt
    assert.equal(state.logins, 1);
    assert.match(log.lines.error.join('\n'), /TCC login failed: bad credentials \(retrying in 30s\)/);
});

test('a device without a controllable fan is reported once', async () => {
    state.hasFan = false;
    const platform = makePlatform(baseConfig());
    api.signalFinished();
    await flush();
    await platform.poll();
    assert.equal(log.lines.warn.filter(l => /no controllable fan/.test(l)).length, 1);
});

test('legacy on/off toggle maps to On and Auto', async () => {
    const config = baseConfig();
    config.showFanControl = true;
    const seen = events();
    const platform = makePlatform(config);
    api.signalFinished();
    await flush();
    const { Service, Characteristic } = api.hap;
    const fanOn = seen.registered[0].getService(Service.Fan).getCharacteristic(Characteristic.On);
    assert.equal(fanOn.value, true); // Circulate counts as running

    await fanOn.handleSetRequest(false);
    await [...platform.devices.values()][0].queue;
    assert.deepEqual(state.sets, [['1811704', 0]]);
});

test('index exports a plugin initializer that registers the platform', () => {
    let registered;
    plugin({ registerPlatform: (name, ctor) => { registered = [name, ctor]; } });
    assert.deepEqual(registered, ['tcc-fan', TccFanPlatform]);
});
