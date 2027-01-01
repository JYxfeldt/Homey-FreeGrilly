'use strict';

const Homey = require('homey');
const { fetchGrill, isValidIPv4 } = require('../../lib/grill');

const BATTERY_ALARM_THRESHOLD = 20;
const DEFAULT_POLL_SECONDS = 5;
const MIN_POLL_SECONDS = 1;
const MAX_POLL_SECONDS = 60;

class FreeGrillyDevice extends Homey.Device {
  async onInit() {
    this.log('FreeGrilly device initialized:', this.getName());
    this._pollGeneration = 0;
    this._available = null;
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
        await this.setCapabilityValue(cap, null);
        continue;
      }

      let temp = probe.temperature;
      if (fahrenheit) temp = (temp - 32) * (5 / 9);
      await this.setCapabilityValue(cap, Math.round(temp * 10) / 10);
    }
  }

  // Homey applies newSettings only after this handler resolves, so the new values must be read from the argument.
  async onSettings({ newSettings, changedKeys }) {
    if (changedKeys.includes('ip') && !isValidIPv4(newSettings.ip)) {
      throw new Error(this.homey.__('settings.invalid_ip'));
    }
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
