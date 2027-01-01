'use strict';

const Homey = require('homey');
const { fetchGrill, isValidIPv4 } = require('../../lib/grill');

const BATTERY_ALARM_THRESHOLD = 20;
const DEFAULT_POLL_SECONDS = 5;
const MIN_POLL_SECONDS = 1;
const MAX_POLL_SECONDS = 60;
// A short outage must not hide a threshold crossing, but a reading from the last cook must not cause one.
const MAX_READING_AGE_MS = 10 * 60 * 1000;

class FreeGrillyDevice extends Homey.Device {
  async onInit() {
    this.log('FreeGrilly device initialized:', this.getName());
    this._pollGeneration = 0;
    this._available = null;
    this._readings = new Map();
    this._config = this._readConfig(this.getSettings());
    this._startPolling();
  }

  _readConfig(settings) {
    const seconds = Number(settings.poll_interval);
    const clamped = Number.isFinite(seconds)
      ? Math.min(MAX_POLL_SECONDS, Math.max(MIN_POLL_SECONDS, seconds))
      : DEFAULT_POLL_SECONDS;
    return { ip: settings.ip, intervalMs: clamped * 1000 };
  }

  // Each start bumps the generation; a loop or in-flight poll from an older generation exits without side effects.
  _startPolling() {
    this._stopPolling();
    this._pollLoop(this._pollGeneration);
  }

  _stopPolling() {
    this._pollGeneration += 1;
    this.homey.clearTimeout(this._pollTimer);
  }

  async _pollLoop(generation) {
    if (generation !== this._pollGeneration) return;
    try {
      await this._poll(generation);
    } catch (err) {
      this.error('Unexpected polling error:', err);
    }
    if (generation !== this._pollGeneration) return;
    this._pollTimer = this.homey.setTimeout(() => this._pollLoop(generation), this._config.intervalMs);
  }

  async _poll(generation) {
    try {
      const data = await fetchGrill(this._config.ip);
      if (generation !== this._pollGeneration) return;
      await this._sync(data, generation);
      if (generation !== this._pollGeneration) return;
      if (this._available !== true) {
        this._available = true;
        await this.setAvailable();
      }
    } catch (err) {
      if (generation !== this._pollGeneration) return;
      if (this._available !== false) {
        this._available = false;
        this.error('Poll failed:', err.message);
        await this.setUnavailable(err.message);
      }
    }
  }

  async _sync(data, generation) {
    if (typeof data.battery_percentage === 'number') {
      await this.setCapabilityValue('measure_battery', data.battery_percentage);
      await this.setCapabilityValue('alarm_battery', data.battery_percentage < BATTERY_ALARM_THRESHOLD);
    }

    const fahrenheit = data.temperature_unit === 'fahrenheit';
    const probes = Array.isArray(data.probes) ? data.probes : [];

    for (const probe of probes) {
      if (generation !== this._pollGeneration) return;
      if (!probe || typeof probe.probe_id !== 'number') continue;
      const cap = `measure_temperature.probe${probe.probe_id}`;
      if (!this.hasCapability(cap)) continue;

      if (!probe.connected || typeof probe.temperature !== 'number') {
        this._readings.delete(probe.probe_id);
        await this.setCapabilityValue(cap, null);
        continue;
      }

      let temp = probe.temperature;
      if (fahrenheit) temp = (temp - 32) * (5 / 9);
      temp = Math.round(temp * 10) / 10;
      await this.setCapabilityValue(cap, temp);
      if (generation !== this._pollGeneration) return;
      this._triggerProbeCards(probe.probe_id, temp);
    }
  }

  _triggerProbeCards(probeId, current) {
    const now = Date.now();
    const last = this._readings.get(probeId);
    this._readings.set(probeId, { value: current, at: now });
    if (!last || last.value === current || now - last.at > MAX_READING_AGE_MS) return;

    const tokens = { temperature: current };
    const state = { probe: String(probeId), previous: last.value, current };
    const ids = ['probe_temperature_changed', current > last.value ? 'probe_temperature_above' : 'probe_temperature_below'];
    for (const id of ids) {
      // Not awaited: a Flow problem must not delay polling or mark the device unavailable.
      this.homey.flow.getDeviceTriggerCard(id).trigger(this, tokens, state)
        .catch((err) => this.error(`Flow trigger ${id} failed:`, err.message));
    }
  }

  getProbeTemperature(probe) {
    if (!this.getAvailable()) return null;
    const value = this.getCapabilityValue(`measure_temperature.probe${probe}`);
    return typeof value === 'number' ? value : null;
  }

  // Homey applies newSettings only after this handler resolves, so the new values must be read from the argument.
  async onSettings({ newSettings, changedKeys }) {
    if (changedKeys.includes('ip') && !isValidIPv4(newSettings.ip)) {
      throw new Error(this.homey.__('settings.invalid_ip'));
    }
    if (changedKeys.includes('ip')) this._readings.clear();
    this._config = this._readConfig(newSettings);
    this._available = null;
    this._startPolling();
  }

  async onDeleted() {
    this._stopPolling();
  }

  async onUninit() {
    this._stopPolling();
  }
}

module.exports = FreeGrillyDevice;
