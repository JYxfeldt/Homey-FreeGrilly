'use strict';

const Homey = require('homey');
const { fetchGrill, isValidIPv4 } = require('../../lib/grill');

const MAX_NAME_LENGTH = 64;

class FreeGrillyDriver extends Homey.Driver {
  async onInit() {
    this._registerFlowCards();
    this.log('FreeGrilly driver initialized');
  }

  // Homey does not generate Flow cards for sub-capabilities such as measure_temperature.probe1.
  // The trigger state ({ probe, previous, current }) comes from _triggerProbeCards in device.js.
  _registerFlowCards() {
    const { flow } = this.homey;

    flow.getDeviceTriggerCard('probe_temperature_changed')
      .registerRunListener(async (args, state) => args.probe === state.probe);

    flow.getDeviceTriggerCard('probe_temperature_above')
      .registerRunListener(async (args, state) => args.probe === state.probe
        && state.previous <= args.temperature && state.current > args.temperature);

    flow.getDeviceTriggerCard('probe_temperature_below')
      .registerRunListener(async (args, state) => args.probe === state.probe
        && state.previous >= args.temperature && state.current < args.temperature);

    flow.getConditionCard('probe_temperature_is_above')
      .registerRunListener(async (args) => {
        const current = args.device.getProbeTemperature(args.probe);
        // Throwing stops the Flow; returning false would let an inverted card pass without a reading.
        if (current === null) throw new Error(this.homey.__('flow.no_reading'));
        return current > args.temperature;
      });
  }

  async onPair(session) {
    let pendingDevice = null;

    session.setHandler('login', async ({ username }) => {
      const ip = String(username || '').trim();
      if (!isValidIPv4(ip)) throw new Error(this.homey.__('pair.error.invalid_ip'));

      let data;
      try {
        data = await fetchGrill(ip);
      } catch (err) {
        this.error('Pairing request failed:', err.message);
        throw new Error(this.homey.__('pair.error.connect'));
      }
      if (typeof data.unique_id !== 'string' || !data.unique_id) {
        throw new Error(this.homey.__('pair.error.no_unique_id'));
      }

      const name = typeof data.name === 'string' ? data.name.trim().slice(0, MAX_NAME_LENGTH) : '';
      pendingDevice = {
        name: name || 'FreeGrilly',
        data: { id: data.unique_id },
        settings: { ip, poll_interval: 5 },
      };
      return true;
    });

    session.setHandler('get_device', async () => pendingDevice);
  }
}

module.exports = FreeGrillyDriver;
