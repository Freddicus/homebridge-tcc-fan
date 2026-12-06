'use strict';

// TCC (mytotalconnectcomfort.com) HTTP client.
// Each login() creates its own cookie jar, so sessions never share state.

const axios = require('axios');
const { wrapper } = require('axios-cookiejar-support');
const { CookieJar } = require('tough-cookie');

const ORIGIN = 'https://mytotalconnectcomfort.com';
const PORTAL = `${ORIGIN}/portal/`;
const TIMEOUT_MS = 30000; // the site is slow

// Current macOS Safari UA — less suspicious than an ancient Chrome string
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) '
    + 'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';

const BROWSER_HEADERS = {
    'User-Agent':                USER_AGENT,
    'Accept':                    'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language':           'en-US,en;q=0.9',
    'Accept-Encoding':           'gzip, deflate, br',
    'Connection':                'keep-alive',
    'Upgrade-Insecure-Requests': '1',
};

// Fan modes as TCC reports and accepts them
const FanMode = Object.freeze({
    AUTO:            0,
    ON:              1,
    CIRCULATE:       2,
    FOLLOW_SCHEDULE: 3,
});

// Logger: defaults to silence; the platform injects Homebridge's logger.
let logger = { debug() {}, info() {}, warn() {}, error() {} };
function setLogger(log) {
    if (log) logger = log;
}

class SessionExpiredError extends Error {
    constructor(message) {
        super(message || 'TCC session expired');
        this.name = 'SessionExpiredError';
    }
}

class LoginError extends Error {
    constructor(message) {
        super(message);
        this.name = 'LoginError';
    }
}

function createClient() {
    const jar = new CookieJar();
    // Pre-seed cookies that are normally set by JavaScript on the TCC site.
    // Without these the server may redirect to a consent wall or bot check.
    const base = 'Domain=mytotalconnectcomfort.com; Path=/; Secure';
    [
        `checkCookie=checkValue; ${base}`,
        `cmapi_cookie_privacy=permit_1|2|3; ${base}`,
        `notice_gdpr_prefs=0|1|2:; ${base}`,
        `notice_preferences=2:; ${base}`,
        `notice_behavior=implied|us; ${base}`,
    ].forEach(c => jar.setCookieSync(c, ORIGIN));
    return wrapper(axios.create({ jar }));
}

function extractCsrfToken(html) {
    // ASP.NET MVC anti-forgery token hidden field
    const patterns = [
        /name="__RequestVerificationToken"[^>]*value="([^"]+)"/,
        /value="([^"]+)"[^>]*name="__RequestVerificationToken"/,
    ];
    for (const re of patterns) {
        const m = html.match(re);
        if (m) return m[1];
    }
    return null;
}

function looksLikeLoginPage(html) {
    return html.includes('id="loginForm"')
        || html.includes('name="UserName"')
        || html.includes('name="Password"');
}

class Session {
    constructor(client) {
        this.client = client;
    }

    // Resolves with the device's CheckDataSession JSON.
    // Rejects with SessionExpiredError if TCC answers with anything but device data
    // (an expired session gets the login page instead of JSON).
    async getDeviceData(deviceID) {
        const url = `${PORTAL}Device/CheckDataSession/${encodeURIComponent(deviceID)}?_=${Date.now()}`;
        const response = await this.client.get(url, {
            timeout: TIMEOUT_MS,
            headers: {
                'User-Agent':       USER_AGENT,
                'Accept':           'application/json, text/javascript, */*; q=0.01',
                'Accept-Language':  'en-US,en;q=0.9',
                'Referer':          PORTAL,
                'X-Requested-With': 'XMLHttpRequest',
            },
        });
        const data = response.data;
        if (!data || typeof data !== 'object' || !data.latestData) {
            throw new SessionExpiredError(`TCC returned no device data for ${deviceID} (session expired?)`);
        }
        return data;
    }

    async setFanMode(deviceID, mode) {
        const body = {
            DeviceID:       Number(deviceID),
            SystemSwitch:   null,
            HeatSetpoint:   null,
            CoolSetpoint:   null,
            HeatNextPeriod: null,
            CoolNextPeriod: null,
            StatusHeat:     null,
            StatusCool:     null,
            FanMode:        Number(mode),
        };
        logger.debug('setFanMode', JSON.stringify(body));

        const response = await this.client.post(`${PORTAL}Device/SubmitControlScreenChanges`, body, {
            timeout: TIMEOUT_MS,
            // The server redirects to /portal/Device/Control/{id} after accepting the POST.
            // Don't follow it (following hangs ~30s); 2xx/3xx means accepted.
            maxRedirects: 0,
            validateStatus: status => status >= 200 && status < 400,
            headers: {
                'User-Agent':       USER_AGENT,
                'Accept':           'application/json, text/javascript, */*; q=0.01',
                'Accept-Language':  'en-US,en;q=0.9',
                'Accept-Encoding':  'gzip, deflate, br, zstd',
                'Content-Type':     'application/json; charset=utf-8',
                'Origin':           ORIGIN,
                'Referer':          `${PORTAL}Device/Control/${encodeURIComponent(deviceID)}`,
                'X-Requested-With': 'XMLHttpRequest',
                'Sec-Fetch-Site':   'same-origin',
                'Sec-Fetch-Mode':   'cors',
                'Sec-Fetch-Dest':   'empty',
            },
        });
        // A redirect to the login page means the session expired before the command landed
        const location = response.headers && response.headers.location;
        if (location && (/ReturnUrl=|login/i.test(location) || !/Device\/Control/i.test(location))) {
            throw new SessionExpiredError('TCC session expired while setting fan mode');
        }
        return response.data;
    }
}

async function login(username, password) {
    const client = createClient();
    logger.debug('TCC login: fetching login page');

    // Step 1 — GET the login page to collect session cookies + CSRF token
    const page = await client.get(PORTAL, { timeout: TIMEOUT_MS, headers: BROWSER_HEADERS });
    const html = typeof page.data === 'string' ? page.data : '';
    const csrfToken = extractCsrfToken(html);
    logger.debug('TCC login: CSRF token', csrfToken ? 'found' : 'NOT FOUND');

    const params = new URLSearchParams();
    params.append('UserName', username);
    params.append('Password', password);
    params.append('RememberMe', 'false');
    if (csrfToken) params.append('__RequestVerificationToken', csrfToken);

    // Step 2 — POST credentials; axios follows the 302 to the authenticated page
    const result = await client.post(PORTAL, params.toString(), {
        timeout: TIMEOUT_MS,
        headers: {
            ...BROWSER_HEADERS,
            'Content-Type': 'application/x-www-form-urlencoded',
            'Referer':      PORTAL,
            'Origin':       ORIGIN,
        },
    });
    const landing = typeof result.data === 'string' ? result.data : '';
    if (looksLikeLoginPage(landing)) {
        throw new LoginError('TCC login failed — credentials rejected (landed back on the login page)');
    }

    logger.debug('TCC login: success');
    return new Session(client);
}

// Returns the fan mode (0-3) from CheckDataSession data, or null if the
// device has no controllable fan.
function fanModeFrom(data) {
    const latest = data && data.latestData;
    const fan = latest && latest.hasFan && latest.fanData;
    if (!fan || !fan.fanModeOnAllowed) return null;
    return typeof fan.fanMode === 'number' ? fan.fanMode : null;
}

// Legacy on/off fan toggle: modes where the fan is actively running → true
function isFanActive(mode) {
    return mode === FanMode.ON || mode === FanMode.CIRCULATE;
}

module.exports = {
    FanMode,
    login,
    setLogger,
    fanModeFrom,
    isFanActive,
    Session,
    SessionExpiredError,
    LoginError,
    // exported for tests
    _extractCsrfToken: extractCsrfToken,
    _looksLikeLoginPage: looksLikeLoginPage,
};
