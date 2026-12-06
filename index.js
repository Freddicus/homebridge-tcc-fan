'use strict';

// homebridge-tcc-fan-plus — Honeywell Total Connect Comfort (TCC) thermostat fan
// modes as HomeKit switches. Dynamic platform: accessories are cached by
// Homebridge, restored on start, added/removed to match the config.

const tcc = require('./lib/tcc.js');

const PLUGIN_NAME   = 'homebridge-tcc-fan-plus';
const PLATFORM_NAME = 'tcc-fan';

const { FanMode } = tcc;

const MODE_LABELS = {
    [FanMode.AUTO]:            'Auto',
    [FanMode.ON]:              'On',
    [FanMode.CIRCULATE]:       'Circulate',
    [FanMode.FOLLOW_SCHEDULE]: 'Follow Schedule',
};

// One stateful switch per fan mode; exactly one is on at a time.
const MODE_SWITCHES = [
    { key: 'showAuto',           mode: FanMode.AUTO,            subtype: 'mode-auto' },
    { key: 'showOn',             mode: FanMode.ON,              subtype: 'mode-on' },
    { key: 'showCirculate',      mode: FanMode.CIRCULATE,       subtype: 'mode-circulate' },
    { key: 'showFollowSchedule', mode: FanMode.FOLLOW_SCHEDULE, subtype: 'mode-follow-schedule' },
];

// TCC has no published limit, but it rate-limits busy accounts (homebridge-tcc
// warns below 10 minutes). Fan mode rarely changes outside HomeKit, and every
// command triggers its own follow-up refresh, so poll gently.
const DEFAULT_REFRESH_S  = 300;
const MIN_REFRESH_S      = 60;
// TCC keeps reporting the old mode for a while after a change is accepted;
// ignore disagreeing poll results for this long after a successful command.
const COMMAND_SETTLE_MS  = 20000;
const LOGIN_RETRY_MIN_MS = 30 * 1000;
const LOGIN_RETRY_MAX_MS = 15 * 60 * 1000;

class LoginBackoffError extends Error {
    constructor(waitMs) {
        super(`waiting ${Math.ceil(waitMs / 1000)}s before retrying the TCC login`);
        this.name = 'LoginBackoffError';
    }
}

function errorMessage(err) {
    return (err && err.message) || String(err);
}

function isTimeout(err) {
    return !!err && (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT' || /timeout/i.test(err.message || ''));
}

function isAuthError(err) {
    if (err instanceof tcc.SessionExpiredError) return true;
    const status = err && err.response && err.response.status;
    return status === 401 || status === 403;
}

// Returns normalized settings, or null (with problems logged) if the plugin
// is not fully configured. An unconfigured plugin does nothing at all.
function parseConfig(config, log) {
    const problems = [];
    const username = typeof config.username === 'string' ? config.username.trim() : '';
    const password = typeof config.password === 'string' ? config.password : '';
    if (!username) problems.push('"username" is missing');
    if (!password) problems.push('"password" is missing');

    const devices = [];
    if (!Array.isArray(config.devices) || config.devices.length === 0) {
        problems.push('"devices" needs at least one { deviceID, name } entry');
    } else {
        config.devices.forEach((d, i) => {
            const deviceID = d && (typeof d.deviceID === 'number' || typeof d.deviceID === 'string')
                ? String(d.deviceID).trim() : '';
            const name = d && typeof d.name === 'string' ? d.name.trim() : '';
            if (!deviceID || !name) {
                log.warn(`Ignoring devices[${i}]: it needs both "deviceID" and "name".`);
                return;
            }
            if (!/^\d+$/.test(deviceID)) {
                log.warn(`Ignoring devices[${i}] ("${name}"): "deviceID" must be the number from the TCC portal URL (…/Device/Control/<number>), got "${deviceID}".`);
                return;
            }
            devices.push({ deviceID, name });
        });
        if (devices.length === 0) problems.push('no usable entries in "devices"');
    }

    if (problems.length) {
        log.warn(`Not configured (${problems.join('; ')}). The plugin will stay idle until this is fixed in the Homebridge UI.`);
        return null;
    }

    let refresh = Number.parseInt(config.refresh, 10);
    if (!Number.isFinite(refresh)) refresh = DEFAULT_REFRESH_S;
    if (refresh < MIN_REFRESH_S) {
        log.warn(`refresh ${refresh} s is below the minimum; using ${MIN_REFRESH_S} s to avoid TCC rate limits`);
        refresh = MIN_REFRESH_S;
    }

    return {
        username,
        password,
        devices,
        refresh,
        debug:              config.debug === true,
        showFanControl:     config.showFanControl === true,
        showAuto:           config.showAuto !== false,
        showOn:             config.showOn !== false,
        showCirculate:      config.showCirculate !== false,
        showFollowSchedule: config.showFollowSchedule !== false,
    };
}

class TccFanPlatform {
    constructor(log, config, api) {
        this.log = log;
        this.api = api;
        this.cachedAccessories = new Map(); // UUID → PlatformAccessory restored from cache
        this.devices = new Map();           // UUID → TccFanDevice
        this.session = null;
        this.loginInFlight = null;
        this.loginFailures = 0;
        this.everLoggedIn = false;
        this.nextLoginAt = 0;
        this.pollTimer = null;
        this.refreshSoonTimer = null;
        this.polling = false;
        this.stopped = false;

        this.settings = parseConfig(config || {}, log);
        const verbose = this.settings && this.settings.debug;
        this.debug = (...args) => (verbose ? log.info('[debug]', ...args) : log.debug(...args));
        tcc.setLogger({
            debug: this.debug,
            info:  (...a) => log.info(...a),
            warn:  (...a) => log.warn(...a),
            error: (...a) => log.error(...a),
        });

        api.on('didFinishLaunching', () => {
            try {
                this.start();
            } catch (err) {
                this.log.error('Failed to start:', errorMessage(err));
            }
        });
        api.on('shutdown', () => this.stop());
    }

    // Called by Homebridge for each cached accessory before didFinishLaunching
    configureAccessory(accessory) {
        this.cachedAccessories.set(accessory.UUID, accessory);
    }

    start() {
        if (!this.settings) return; // not configured: leave everything untouched
        this.syncAccessories();
        if (this.devices.size === 0) return;
        this.poll();
        this.pollTimer = setInterval(() => this.poll(), this.settings.refresh * 1000);
    }

    stop() {
        this.stopped = true;
        if (this.pollTimer) clearInterval(this.pollTimer);
        if (this.refreshSoonTimer) clearTimeout(this.refreshSoonTimer);
        this.pollTimer = null;
        this.refreshSoonTimer = null;
    }

    // UUID formula matches what Homebridge generated for this plugin's accessories
    // when it was a static platform ("<platform>:<name>"), so upgrading keeps the
    // same HomeKit accessory (rooms, scenes and automations survive).
    uuidFor(name) {
        return this.api.hap.uuid.generate(`${PLATFORM_NAME}:${name}`);
    }

    syncAccessories() {
        const wanted = new Set();
        const toRegister = [];

        for (const deviceConfig of this.settings.devices) {
            const uuid = this.uuidFor(deviceConfig.name);
            if (wanted.has(uuid)) {
                this.log.warn(`Skipping duplicate device name "${deviceConfig.name}"; names must be unique.`);
                continue;
            }
            wanted.add(uuid);

            let accessory = this.cachedAccessories.get(uuid);
            const isNew = !accessory;
            if (isNew) {
                accessory = new this.api.platformAccessory(deviceConfig.name, uuid);
                this.log.info(`Adding "${deviceConfig.name}" (device ${deviceConfig.deviceID})`);
            } else {
                this.debug(`Restoring "${deviceConfig.name}" from cache`);
            }
            this.devices.set(uuid, new TccFanDevice(this, accessory, deviceConfig));
            if (isNew) toRegister.push(accessory);
            else this.api.updatePlatformAccessories([accessory]);
        }

        if (toRegister.length) {
            this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, toRegister);
        }

        const stale = [...this.cachedAccessories.values()].filter(a => !wanted.has(a.UUID));
        if (stale.length) {
            stale.forEach(a => this.log.info(`Removing "${a.displayName}" (no longer in the config)`));
            this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, stale);
        }
    }

    async getSession() {
        if (this.session) return this.session;
        if (!this.loginInFlight) {
            const wait = this.nextLoginAt - Date.now();
            if (wait > 0) throw new LoginBackoffError(wait);

            this.debug('Logging in to TCC');
            this.loginInFlight = tcc.login(this.settings.username, this.settings.password)
                .then(session => {
                    if (this.loginFailures > 0) this.log.info('Logged in to TCC again');
                    else if (!this.everLoggedIn) this.log.info('Logged in to TCC');
                    else this.debug('Logged in to TCC (session renewed)');
                    this.everLoggedIn = true;
                    this.session = session;
                    this.loginFailures = 0;
                    this.nextLoginAt = 0;
                    return session;
                })
                .catch(cause => {
                    const err = cause instanceof Error ? cause : new Error(String(cause));
                    err.tccLoginFailed = true; // already logged here; callers stay quiet
                    this.loginFailures += 1;
                    const delay = Math.min(LOGIN_RETRY_MIN_MS * 2 ** (this.loginFailures - 1), LOGIN_RETRY_MAX_MS);
                    this.nextLoginAt = Date.now() + delay;
                    this.log.error(`TCC login failed: ${errorMessage(err)} (retrying in ${Math.round(delay / 1000)}s)`);
                    throw err;
                })
                .finally(() => {
                    this.loginInFlight = null;
                });
        }
        return this.loginInFlight;
    }

    invalidateSession(session) {
        if (this.session === session) this.session = null;
    }

    // Runs fn(session); if TCC says the session expired, logs in again once and retries.
    async withSession(fn) {
        const session = await this.getSession();
        try {
            return await fn(session);
        } catch (err) {
            if (!isAuthError(err)) throw err;
            this.debug('TCC session expired; logging in again');
            this.invalidateSession(session);
            return fn(await this.getSession());
        }
    }

    // One extra refresh shortly after an uncertain command (doesn't touch the timer)
    refreshSoon(delayMs = COMMAND_SETTLE_MS + 5000) {
        if (this.stopped || this.refreshSoonTimer) return;
        this.refreshSoonTimer = setTimeout(() => {
            this.refreshSoonTimer = null;
            this.poll();
        }, delayMs);
    }

    async poll() {
        if (this.polling || this.stopped) return;
        this.polling = true;
        try {
            for (const device of this.devices.values()) {
                if (this.stopped) break;
                try {
                    const data = await this.withSession(s => s.getDeviceData(device.deviceID));
                    device.applyData(data);
                } catch (err) {
                    if (err instanceof LoginBackoffError) {
                        this.debug(`Skipping refresh: ${err.message}`);
                        break;
                    }
                    if (err && err.tccLoginFailed) break; // already logged by getSession
                    this.log.warn(`Could not refresh "${device.name}": ${errorMessage(err)}`);
                }
            }
        } finally {
            this.polling = false;
        }
    }
}

class TccFanDevice {
    constructor(platform, accessory, deviceConfig) {
        this.platform = platform;
        this.accessory = accessory;
        this.name = deviceConfig.name;
        this.deviceID = deviceConfig.deviceID;
        this.mode = null;           // mode shown in HomeKit (null = unknown)
        this.confirmedMode = null;  // last mode TCC confirmed or accepted
        this.hasFan = null;
        this.pending = 0;           // commands not yet answered by TCC
        this.lastCommand = null;    // { mode, at }
        this.queue = Promise.resolve();

        accessory.context.deviceID = this.deviceID;

        const { Service, Characteristic } = platform.api.hap;
        const log = platform.log;
        const settings = platform.settings;

        accessory.getService(Service.AccessoryInformation)
            .setCharacteristic(Characteristic.Manufacturer, 'Honeywell')
            .setCharacteristic(Characteristic.Model, 'TCC Thermostat')
            .setCharacteristic(Characteristic.SerialNumber, this.deviceID);

        this.modeServices = new Map();
        for (const def of MODE_SWITCHES) {
            const label = MODE_LABELS[def.mode];
            let service = accessory.getServiceById(Service.Switch, def.subtype);
            if (!settings[def.key]) {
                if (service) {
                    accessory.removeService(service);
                    log.info(`"${this.name}": removed the '${label}' switch (${def.key} is off)`);
                }
                continue;
            }
            if (!service) {
                service = accessory.addService(Service.Switch, label, def.subtype);
                // Only name new switches, so renames made in the Home app stick
                if (!service.testCharacteristic(Characteristic.ConfiguredName)) {
                    service.addOptionalCharacteristic(Characteristic.ConfiguredName);
                }
                service.setCharacteristic(Characteristic.ConfiguredName, label);
            }
            service.getCharacteristic(Characteristic.On)
                .onGet(() => this.currentMode() === def.mode)
                .onSet(value => this.setModeSwitch(def.mode, value));
            this.modeServices.set(def.mode, service);
        }

        // Legacy single on/off toggle: on = On, off = Auto
        let fan = accessory.getService(Service.Fan);
        if (!settings.showFanControl) {
            if (fan) accessory.removeService(fan);
            this.fanService = null;
        } else {
            if (!fan) fan = accessory.addService(Service.Fan, this.name);
            fan.getCharacteristic(Characteristic.On)
                .onGet(() => tcc.isFanActive(this.currentMode()))
                .onSet(value => this.setFanToggle(value));
            this.fanService = fan;
        }
    }

    // Current mode for HomeKit reads; "No Response" until TCC has answered.
    currentMode() {
        if (this.mode === null) {
            const { HapStatusError, HAPStatus } = this.platform.api.hap;
            throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
        }
        return this.mode;
    }

    // A mode switch was turned on or off in HomeKit.
    // Off only means something for the active mode (fall back to Auto). Scenes also
    // write "off" to switches that are already off; that must not change the mode.
    setModeSwitch(mode, on) {
        if (on) return this.requestMode(mode);
        if (this.mode === mode && mode !== FanMode.AUTO) return this.requestMode(FanMode.AUTO);
        setImmediate(() => this.updateCharacteristics()); // nothing to do; show the real state
    }

    // Legacy on/off toggle: on = On; off = Auto, but only if the fan is running.
    setFanToggle(on) {
        if (on) return this.requestMode(FanMode.ON);
        if (this.mode !== null && tcc.isFanActive(this.mode)) return this.requestMode(FanMode.AUTO);
        setImmediate(() => this.updateCharacteristics());
    }

    applyData(data) {
        const mode = tcc.fanModeFrom(data);
        if (mode === null) {
            if (this.hasFan !== false) {
                this.platform.log.warn(`"${this.name}": TCC reports no controllable fan on device ${this.deviceID}.`);
            }
            this.hasFan = false;
            this.mode = null;
            this.confirmedMode = null;
            return;
        }
        this.hasFan = true;

        if (this.pending > 0) {
            this.platform.debug(`"${this.name}": ignoring refresh while a command is in flight`);
            return;
        }
        const settling = this.lastCommand
            && Date.now() - this.lastCommand.at < COMMAND_SETTLE_MS
            && mode !== this.lastCommand.mode;
        if (settling) {
            this.platform.debug(`"${this.name}": TCC still reports ${MODE_LABELS[mode]}; waiting for ${MODE_LABELS[this.lastCommand.mode]}`);
            return;
        }

        this.confirmedMode = mode;
        if (mode !== this.mode) {
            if (this.mode !== null && !(this.lastCommand && this.lastCommand.mode === mode)) {
                this.platform.log.info(`"${this.name}": fan mode changed to ${MODE_LABELS[mode] || mode} (outside HomeKit)`);
            } else {
                this.platform.debug(`"${this.name}": fan mode is ${MODE_LABELS[mode] || mode}`);
            }
            this.mode = mode;
            this.updateCharacteristics();
        }
        this.lastCommand = null;
    }

    // Optimistically shows the new mode right away, then sends it to TCC in order.
    // HomeKit gets an immediate answer (TCC can take many seconds); on failure the
    // switches go back to the last confirmed mode and the error is logged.
    // The queued work never rejects; this.queue is exposed for tests.
    requestMode(target) {
        const label = MODE_LABELS[target];
        if (this.hasFan === false) {
            const { HapStatusError, HAPStatus } = this.platform.api.hap;
            throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
        }

        this.pending += 1;
        this.mode = target;
        setImmediate(() => this.updateCharacteristics());

        const run = async () => {
            this.platform.debug(`"${this.name}": sending fan mode ${label} to TCC`);
            try {
                await this.platform.withSession(s => s.setFanMode(this.deviceID, target));
                this.confirmedMode = target;
                this.lastCommand = { mode: target, at: Date.now() };
                this.platform.log.info(`"${this.name}": fan mode set to ${label}`);
            } catch (err) {
                if (isTimeout(err)) {
                    // TCC is slow and may still apply it: keep showing the request and
                    // let the next refresh report what the thermostat actually did.
                    this.lastCommand = { mode: target, at: Date.now() };
                    this.platform.log.warn(`"${this.name}": TCC did not answer in time while setting ${label}; checking the result on the next refresh`);
                    setImmediate(() => this.platform.refreshSoon());
                } else {
                    this.platform.log.error(`"${this.name}": could not set fan mode to ${label}: ${errorMessage(err)}`);
                    this.mode = this.confirmedMode;
                    this.updateCharacteristics();
                }
            } finally {
                this.pending -= 1;
            }
        };
        this.queue = this.queue.then(run, run);
    }

    updateCharacteristics() {
        if (this.mode === null) return;
        const { Characteristic } = this.platform.api.hap;
        for (const [mode, service] of this.modeServices) {
            service.getCharacteristic(Characteristic.On).updateValue(this.mode === mode);
        }
        if (this.fanService) {
            this.fanService.getCharacteristic(Characteristic.On).updateValue(tcc.isFanActive(this.mode));
        }
    }
}

module.exports = (api) => {
    api.registerPlatform(PLATFORM_NAME, TccFanPlatform);
};

// Exposed for tests
module.exports.TccFanPlatform = TccFanPlatform;
module.exports.parseConfig = parseConfig;
module.exports.PLUGIN_NAME = PLUGIN_NAME;
module.exports.PLATFORM_NAME = PLATFORM_NAME;
