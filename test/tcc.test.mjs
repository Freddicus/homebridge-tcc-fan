import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const tcc = require('../lib/tcc.js');

test('fanModeFrom reads the mode only when the fan is controllable', () => {
    const data = mode => ({ latestData: { hasFan: true, fanData: { fanMode: mode, fanModeOnAllowed: true } } });
    assert.equal(tcc.fanModeFrom(data(3)), 3);
    assert.equal(tcc.fanModeFrom(data(0)), 0);
    assert.equal(tcc.fanModeFrom({ latestData: { hasFan: false } }), null);
    assert.equal(tcc.fanModeFrom({ latestData: { hasFan: true, fanData: { fanMode: 1, fanModeOnAllowed: false } } }), null);
    assert.equal(tcc.fanModeFrom(undefined), null);
});

test('isFanActive: On and Circulate run the fan', () => {
    assert.deepEqual([0, 1, 2, 3].map(tcc.isFanActive), [false, true, true, false]);
});

test('extracts the ASP.NET anti-forgery token in either attribute order', () => {
    assert.equal(tcc._extractCsrfToken('<input name="__RequestVerificationToken" type="hidden" value="abc123">'), 'abc123');
    assert.equal(tcc._extractCsrfToken('<input value="xyz" type="hidden" name="__RequestVerificationToken">'), 'xyz');
    assert.equal(tcc._extractCsrfToken('<html></html>'), null);
});

test('recognizes the login page', () => {
    assert.equal(tcc._looksLikeLoginPage('<form id="loginForm">'), true);
    assert.equal(tcc._looksLikeLoginPage('<div>Dashboard</div>'), false);
});

test('getDeviceData treats a non-JSON answer as an expired session', async () => {
    const session = new tcc.Session({ get: async () => ({ data: '<html>login</html>' }) });
    await assert.rejects(session.getDeviceData('1'), tcc.SessionExpiredError);
});

test('setFanMode treats a redirect to the login page as an expired session', async () => {
    const ok = new tcc.Session({ post: async () => ({ data: '', headers: { location: '/portal/Device/Control/1811704' } }) });
    await ok.setFanMode('1811704', 2);
    const expired = new tcc.Session({ post: async () => ({ data: '', headers: { location: '/portal/?ReturnUrl=%2fportal%2fDevice%2fSubmitControlScreenChanges' } }) });
    await assert.rejects(expired.setFanMode('1811704', 2), tcc.SessionExpiredError);
});

test('setFanMode sends the expected body', async () => {
    let sent;
    const session = new tcc.Session({ post: async (url, body) => { sent = { url, body }; return { data: '', headers: {} }; } });
    await session.setFanMode('1811704', 3);
    assert.match(sent.url, /SubmitControlScreenChanges$/);
    assert.equal(sent.body.DeviceID, 1811704);
    assert.equal(sent.body.FanMode, 3);
    assert.equal(sent.body.SystemSwitch, null);
});
