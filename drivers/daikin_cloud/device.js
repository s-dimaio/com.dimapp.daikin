'use strict';

const Homey = require('homey');

/**
 * Daikin Mode mapping constants between Homey thermostat_mode and Daikin Cloud operation modes.
 */
const CLOUD_MODE_HOMEY_TO_DAIKIN = {
  auto: 'auto',
  cool: 'cooling',
  dry: 'dry',
  heat: 'heating',
  fan_only: 'fanOnly'
};

const CLOUD_MODE_DAIKIN_TO_HOMEY = {
  auto: 'auto',
  cooling: 'cool',
  dry: 'dry',
  heating: 'heat',
  fanOnly: 'fan_only'
};

/**
 * Daikin Fan Rate mapping constants between Homey fan_mode and Daikin Cloud fan speeds.
 */
const CLOUD_FAN_HOMEY_TO_DAIKIN = {
  auto: 'auto',
  quiet: 'quiet',
  '1': 'level1',
  '2': 'level2',
  '3': 'level3',
  '4': 'level4',
  '5': 'level5'
};

const CLOUD_FAN_DAIKIN_TO_HOMEY = {
  auto: 'auto',
  quiet: 'quiet',
  level1: '1',
  level2: '2',
  level3: '3',
  level4: '4',
  level5: '5',
  fixed: '3'
};

/**
 * Daikin Swing mapping constants between Homey swing_mode and Daikin Cloud fan directions.
 */
const CLOUD_SWING_HOMEY_TO_DAIKIN = {
  off: 'stop',
  vertical: 'vertical',
  horizontal: 'horizontal',
  '3d': '3d'
};

const CLOUD_SWING_DAIKIN_TO_HOMEY = {
  stop: 'off',
  off: 'off',
  vertical: 'vertical',
  horizontal: 'horizontal',
  '3d': '3d',
  both: '3d'
};

/**
 * Homey Device class representing a Daikin Air Conditioner connected via Daikin Onecta Cloud.
 * Handles bidirectional state synchronization, climate control, and total energy metering.
 *
 * @extends Homey.Device
 */
class DaikinCloudDevice extends Homey.Device {

  /**
   * Called when the device is initialized in Homey.
   * Connects to Daikin Cloud Manager, registers capability listeners, and starts cloud polling.
   *
   * @public
   * @async
   * @returns {Promise<void>} Resolves when device initialization completes.
   * @example
   * await device.onInit();
   */
  async onInit() {
    this.log(`Initializing Daikin Cloud Device: ${this.getName()}`);

    /**
     * @private
     * @type {object|null}
     */
    this._cloudDevice = null;

    /**
     * @private
     * @type {NodeJS.Timeout|null}
     */
    this._pollingTimer = null;

    /**
     * @private
     * @type {Function|null}
     */
    this._deviceUpdateListener = null;

    const settings = this.getSettings();
    const deviceId = settings.device_id;

    if (!deviceId) {
      this.error('No Cloud Device ID configured.');
      this.setUnavailable('No Cloud Device ID configured.').catch(this.error);
      return;
    }

    this._registerCapabilityListeners();
    await this._bindCloudDevice(deviceId);
    this._startPollingTimer();
  }

  /**
   * Called when the device is deleted from Homey.
   * Cleans up listeners and stops polling timer.
   *
   * @public
   * @async
   * @returns {Promise<void>} Resolves when device teardown completes.
   * @example
   * await device.onDeleted();
   */
  async onDeleted() {
    this.log(`Deleting Daikin Cloud Device: ${this.getName()}`);
    this._stopPollingTimer();

    if (this._cloudDevice && this._deviceUpdateListener) {
      this._cloudDevice.removeListener('updated', this._deviceUpdateListener);
      this._cloudDevice = null;
    }
  }

  /**
   * Called when device settings are modified in Homey.
   *
   * @public
   * @async
   * @param {object} options - Options object containing old and new settings.
   * @param {object} options.oldSettings - The previous settings.
   * @param {object} options.newSettings - The new settings.
   * @param {string[]} options.changedKeys - List of modified keys.
   * @returns {Promise<void>} Resolves when settings applied.
   * @example
   * await device.onSettings({ oldSettings, newSettings, changedKeys });
   */
  async onSettings({ oldSettings, newSettings, changedKeys }) {
    this.log('Cloud device settings changed:', changedKeys);

    if (changedKeys.includes('device_id')) {
      await this._bindCloudDevice(newSettings.device_id);
    }

    if (changedKeys.includes('polling_interval')) {
      this._startPollingTimer();
    }
  }

  /**
   * Connects the device instance to the underlying DaikinCloudDevice from DaikinCloudManager.
   *
   * @private
   * @async
   * @param {string} deviceId - Daikin Cloud device UUID.
   * @returns {Promise<void>}
   * @example
   * await this._bindCloudDevice('dev-uuid-123');
   */
  async _bindCloudDevice(deviceId) {
    try {
      const cloudManager = this.homey.app.getCloudManager();
      this._cloudDevice = await cloudManager.getDeviceById(deviceId);

      if (!this._cloudDevice) {
        this.error(`Cloud device with ID ${deviceId} not found on Daikin account.`);
        this.setUnavailable('Device not found on Daikin Cloud.').catch(this.error);
        return;
      }

      this.setAvailable().catch(this.error);
      this.log(`Successfully bound to Daikin Cloud device: ${deviceId}`);

      this._deviceUpdateListener = () => {
        this.log('Received cloud update event for device:', deviceId);
        this._syncStateFromCloud().catch(this.error);
      };

      this._cloudDevice.on('updated', this._deviceUpdateListener);
      await this._syncStateFromCloud();
    } catch (error) {
      this.error('Failed to bind Daikin Cloud device:', error);
      this.setUnavailable(`Connection error: ${error.message || error}`).catch(this.error);
    }
  }

  /**
   * Registers capability listeners for Daikin Cloud operations.
   *
   * @private
   * @returns {void}
   * @example
   * this._registerCapabilityListeners();
   */
  _registerCapabilityListeners() {
    if (this.hasCapability('onoff')) {
      this.registerCapabilityListener('onoff', async (value) => {
        this.log(`Cloud Capability onoff changed to: ${value}`);
        return this._setCloudData('climateControl', 'onOffMode', '', value ? 'on' : 'off');
      });
    }

    if (this.hasCapability('target_temperature')) {
      this.registerCapabilityListener('target_temperature', async (value) => {
        this.log(`Cloud Capability target_temperature changed to: ${value}`);
        const currentMode = this._getCurrentOperationMode();
        const path = `/operationModes/${currentMode}/setpoints/roomTemperature`;
        return this._setCloudData('climateControl', 'temperatureControl', path, value);
      });
    }

    if (this.hasCapability('thermostat_mode')) {
      this.registerCapabilityListener('thermostat_mode', async (value) => {
        this.log(`Cloud Capability thermostat_mode changed to: ${value}`);
        const daikinMode = CLOUD_MODE_HOMEY_TO_DAIKIN[value] || 'auto';

        // Turn ON device if currently powered off when mode changes
        if (this.getCapabilityValue('onoff') === false) {
          await this._setCloudData('climateControl', 'onOffMode', '', 'on');
        }

        try {
          return await this._setCloudData('climateControl', 'operationMode', '', daikinMode);
        } catch (err) {
          return await this._setCloudData('climateControl', 'temperatureControl', '/operationMode', daikinMode);
        }
      });
    }

    if (this.hasCapability('fan_mode')) {
      this.registerCapabilityListener('fan_mode', async (value) => {
        this.log(`Cloud Capability fan_mode changed to: ${value}`);
        const currentMode = this._getCurrentOperationMode();
        const daikinFan = CLOUD_FAN_HOMEY_TO_DAIKIN[value] || 'auto';
        const path = `/operationModes/${currentMode}/fanSpeed/currentMode`;
        return this._setCloudData('climateControl', 'fanControl', path, daikinFan);
      });
    }

    if (this.hasCapability('swing_mode')) {
      this.registerCapabilityListener('swing_mode', async (value) => {
        this.log(`Cloud Capability swing_mode changed to: ${value}`);
        const currentMode = this._getCurrentOperationMode();
        const isVert = value === 'vertical' || value === 'all';
        const isHoriz = value === 'horizontal' || value === 'all';

        try {
          await this._setCloudData('climateControl', 'fanControl', `/operationModes/${currentMode}/fanDirection/vertical/currentMode`, isVert ? 'swing' : 'stop');
        } catch (e) {}

        try {
          await this._setCloudData('climateControl', 'fanControl', `/operationModes/${currentMode}/fanDirection/horizontal/currentMode`, isHoriz ? 'swing' : 'stop');
        } catch (e) {}
      });
    }

    if (this.hasCapability('daikin_powerful_mode')) {
      this.registerCapabilityListener('daikin_powerful_mode', async (value) => {
        this.log(`Cloud Capability daikin_powerful_mode changed to: ${value}`);
        const strVal = value === 'on' ? 'on' : 'off';
        try {
          if (this._cloudDevice && this._cloudDevice.getData('climateControl', 'powerfulMode')) {
            return await this._setCloudData('climateControl', 'powerfulMode', '', strVal);
          }
          return await this._setCloudData('climateControl', 'specialModes', '/powerful', strVal);
        } catch (err) {
          return this._setCloudData('climateControl', 'specialModes', '/powerful', strVal);
        }
      });
    }

    if (this.hasCapability('daikin_econo_mode')) {
      this.registerCapabilityListener('daikin_econo_mode', async (value) => {
        this.log(`Cloud Capability daikin_econo_mode changed to: ${value}`);
        const strVal = value === 'on' ? 'on' : 'off';
        try {
          if (this._cloudDevice && this._cloudDevice.getData('climateControl', 'econoMode')) {
            return await this._setCloudData('climateControl', 'econoMode', '', strVal);
          }
          return await this._setCloudData('climateControl', 'specialModes', '/econo', strVal);
        } catch (err) {
          return this._setCloudData('climateControl', 'specialModes', '/econo', strVal);
        }
      });
    }

    if (this.hasCapability('daikin_streamer_mode')) {
      this.registerCapabilityListener('daikin_streamer_mode', async (value) => {
        this.log(`Cloud Capability daikin_streamer_mode changed to: ${value}`);
        const strVal = value === 'on' ? 'on' : 'off';
        try {
          if (this._cloudDevice && this._cloudDevice.getData('climateControl', 'streamerMode')) {
            return await this._setCloudData('climateControl', 'streamerMode', '', strVal);
          }
          return await this._setCloudData('climateControl', 'specialModes', '/streamer', strVal);
        } catch (err) {
          return this._setCloudData('climateControl', 'specialModes', '/streamer', strVal);
        }
      });
    }
  }

  _getCurrentOperationMode() {
    const rawMode = this._extractValue(
      this._cloudDevice ? (
        this._cloudDevice.getData('climateControl', 'operationMode')
        || this._cloudDevice.getData('climateControl', 'temperatureControl', '/operationMode')
      ) : null
    );
    if (rawMode && CLOUD_MODE_DAIKIN_TO_HOMEY[rawMode]) {
      return rawMode;
    }
    const homeyMode = this.getCapabilityValue('thermostat_mode') || 'auto';
    return CLOUD_MODE_HOMEY_TO_DAIKIN[homeyMode] || 'auto';
  }

  /**
   * Sends data update to Daikin Cloud API via DaikinCloudDevice instance.
   *
   * @private
   * @async
   * @param {string} managementPoint - Management point name (e.g., 'climateControl').
   * @param {string} dataPoint - Datapoint name.
   * @param {string} dataPointPath - Subpath within the datapoint.
   * @param {any} value - Value to set.
   * @returns {Promise<void>} Resolves when cloud request succeeds.
   * @example
   * await this._setCloudData('climateControl', 'onOffMode', '', 'on');
   */
  async _setCloudData(managementPoint, dataPoint, dataPointPath, value) {
    if (!this._cloudDevice) {
      throw new Error('Daikin Cloud device is not connected.');
    }

    this.log(`[Cloud Command] Setting ${managementPoint}/${dataPoint}${dataPointPath} = ${value}`);

    try {
      await this._cloudDevice.setData(managementPoint, dataPoint, dataPointPath, value, {
        updateLocalData: true
      });
      this.log(`[Cloud Command] Successfully sent command: ${managementPoint}/${dataPoint}${dataPointPath} = ${value}`);
      await this._syncStateFromCloud();
    } catch (error) {
      this.error('[Cloud Command] Error sending command to Daikin Cloud:', error);
      throw error;
    }
  }

  /**
   * Starts cloud polling timer using configured interval in minutes.
   * Polling is kept conservative (default 15 minutes) to respect Daikin 200 req/day quota.
   *
   * @private
   * @returns {void}
   * @example
   * this._startPollingTimer();
   */
  _startPollingTimer() {
    this._stopPollingTimer();

    const settings = this.getSettings();
    const intervalMinutes = Math.max(5, settings.polling_interval || 15);
    const intervalMs = intervalMinutes * 60 * 1000;

    this.log(`Starting Daikin Cloud polling timer with interval: ${intervalMinutes} minutes.`);

    this._pollingTimer = setInterval(() => {
      this._pollCloudData().catch((err) => {
        this.error('Error during scheduled cloud poll:', err);
      });
    }, intervalMs);
  }

  /**
   * Stops the active cloud polling timer.
   *
   * @private
   * @returns {void}
   */
  _stopPollingTimer() {
    if (this._pollingTimer) {
      clearInterval(this._pollingTimer);
      this._pollingTimer = null;
    }
  }

  /**
   * Polls latest data for this device from the Daikin Cloud API.
   *
   * @private
   * @async
   * @returns {Promise<void>}
   */
  async _pollCloudData() {
    if (!this._cloudDevice) return;

    this.log('Polling device data from Daikin Cloud...');
    try {
      await this._cloudDevice.updateData();
      await this._syncStateFromCloud();
    } catch (error) {
      this.error('Error during cloud device update:', error);
    }
  }

  /**
   * Synchronizes parsed cloud device properties into paired Homey capabilities.
   *
   * @private
   * @async
   * @returns {Promise<void>}
   * @example
   * await this._syncStateFromCloud();
   */
  async _syncStateFromCloud() {
    if (!this._cloudDevice) return;

    const dev = this._cloudDevice;

    // 1. Power on/off
    const onOffVal = this._extractValue(dev.getData('climateControl', 'onOffMode'));
    let isPowerOn = false;
    if (onOffVal !== undefined) {
      isPowerOn = onOffVal === 'on' || onOffVal === true;
      this._updateCapabilityValue('onoff', isPowerOn);
    }

    // 2. Thermostat Operation Mode
    const modeVal = this._extractValue(
      dev.getData('climateControl', 'operationMode')
      || dev.getData('climateControl', 'temperatureControl', '/operationMode')
      || dev.getData('temperatureControl', 'operationMode')
    );
    if (modeVal) {
      const homeyMode = CLOUD_MODE_DAIKIN_TO_HOMEY[modeVal] || 'auto';
      this._updateCapabilityValue('thermostat_mode', homeyMode);
    } else if (this.getCapabilityValue('thermostat_mode') === null) {
      this._updateCapabilityValue('thermostat_mode', 'auto');
    }

    // 3. Target Temperature
    const currentMode = this._getCurrentOperationMode();
    const targetTempVal = this._extractValue(
      dev.getData('climateControl', 'temperatureControl', `/operationModes/${currentMode}/setpoints/roomTemperature`)
      || dev.getData('climateControl', 'temperatureControl', '/setpoints/roomTemperature')
    );
    if (targetTempVal !== undefined && !isNaN(parseFloat(targetTempVal))) {
      this._updateCapabilityValue('target_temperature', parseFloat(targetTempVal));
    }

    // 4. Indoor Temperature
    const indoorVal = this._extractValue(dev.getData('climateControl', 'sensoryData', '/roomTemperature'));
    if (indoorVal !== undefined && !isNaN(parseFloat(indoorVal))) {
      this._updateCapabilityValue('measure_temperature', parseFloat(indoorVal));
    }

    // 5. Outdoor Temperature
    const outdoorVal = this._extractValue(dev.getData('climateControl', 'sensoryData', '/outdoorTemperature'));
    if (outdoorVal !== undefined && !isNaN(parseFloat(outdoorVal))) {
      this._updateCapabilityValue('measure_temperature.outdoor', parseFloat(outdoorVal));
    }

    // 5b. Indoor Humidity
    if (this.hasCapability('measure_humidity')) {
      const sensoryData = dev.getData('climateControl', 'sensoryData') || dev.getData('sensoryData') || {};
      for (const [k, v] of Object.entries(sensoryData)) {
        if (k.toLowerCase().includes('humidity')) {
          const val = this._extractValue(v);
          if (val !== undefined && val !== null && !isNaN(parseFloat(val))) {
            this._updateCapabilityValue('measure_humidity', parseFloat(val));
            break;
          }
        }
      }
    }

    // 6. Fan Mode
    const fanVal = this._extractValue(dev.getData('climateControl', 'fanControl', `/operationModes/${currentMode}/fanSpeed/currentMode`));
    if (fanVal) {
      const homeyFan = CLOUD_FAN_DAIKIN_TO_HOMEY[fanVal] || 'auto';
      this._updateCapabilityValue('fan_mode', homeyFan);
    }

    // 7. Swing Mode (vertical and horizontal fanDirection)
    const vertSwing = this._extractValue(dev.getData('climateControl', 'fanControl', `/operationModes/${currentMode}/fanDirection/vertical/currentMode`));
    const horizSwing = this._extractValue(dev.getData('climateControl', 'fanControl', `/operationModes/${currentMode}/fanDirection/horizontal/currentMode`));

    let currentSwing = 'off';
    if (vertSwing === 'swing' && horizSwing === 'swing') {
      currentSwing = 'all';
    } else if (vertSwing === 'swing') {
      currentSwing = 'vertical';
    } else if (horizSwing === 'swing') {
      currentSwing = 'horizontal';
    } else {
      const genericSwing = this._extractValue(dev.getData('climateControl', 'fanControl', `/operationModes/${currentMode}/fanDirection/currentMode`));
      if (genericSwing) {
        currentSwing = CLOUD_SWING_DAIKIN_TO_HOMEY[genericSwing] || 'off';
      }
    }
    this._updateCapabilityValue('swing_mode', currentSwing);

    // 8. Special Modes (Powerful, Econo, Streamer)
    if (this.hasCapability('daikin_powerful_mode')) {
      const powerfulVal = this._extractValue(
        dev.getData('climateControl', 'powerfulMode')
        || dev.getData('climateControl', 'isPowerfulModeActive')
        || dev.getData('climateControl', 'specialModes', '/powerful')
      );
      if (powerfulVal !== undefined) {
        this._updateCapabilityValue('daikin_powerful_mode', (powerfulVal === 'on' || powerfulVal === true) ? 'on' : 'off');
      } else if (this.getCapabilityValue('daikin_powerful_mode') === null) {
        this._updateCapabilityValue('daikin_powerful_mode', 'off');
      }
    }

    if (this.hasCapability('daikin_econo_mode')) {
      const econoVal = this._extractValue(
        dev.getData('climateControl', 'econoMode')
        || dev.getData('climateControl', 'specialModes', '/econo')
      );
      if (econoVal !== undefined) {
        this._updateCapabilityValue('daikin_econo_mode', (econoVal === 'on' || econoVal === true) ? 'on' : 'off');
      } else if (this.getCapabilityValue('daikin_econo_mode') === null) {
        this._updateCapabilityValue('daikin_econo_mode', 'off');
      }
    }

    if (this.hasCapability('daikin_streamer_mode')) {
      const streamerVal = this._extractValue(
        dev.getData('climateControl', 'streamerMode')
        || dev.getData('climateControl', 'specialModes', '/streamer')
      );
      if (streamerVal !== undefined) {
        this._updateCapabilityValue('daikin_streamer_mode', (streamerVal === 'on' || streamerVal === true) ? 'on' : 'off');
      } else if (this.getCapabilityValue('daikin_streamer_mode') === null) {
        this._updateCapabilityValue('daikin_streamer_mode', 'off');
      }
    }

    // 9. Total Energy Metering (meter_power in kWh)
    const electricalData = dev.getData('climateControl', 'consumptionData', '/electrical')
      || dev.getData('climateControl', 'consumption', '/electrical')
      || dev.getData('climateControl', 'consumptionData')
      || dev.getData('climateControl', 'consumption')
      || dev.getData('consumption', 'electrical');
    if (electricalData) {
      const totalKwh = this._extractEnergyKwh(electricalData);
      if (totalKwh !== null && !isNaN(totalKwh)) {
        this._updateCapabilityValue('meter_power', totalKwh);
      }
    }
  }

  /**
   * Helper to extract scalar value from Daikin Cloud data object.
   *
   * @private
   * @param {any} dataObj - Raw data item from DaikinCloudDevice.
   * @returns {any} Value or undefined.
   */
  _extractValue(dataObj) {
    if (dataObj === null || dataObj === undefined) return undefined;
    if (typeof dataObj === 'object' && 'value' in dataObj) {
      return dataObj.value;
    }
    return dataObj;
  }

  /**
   * Helper to extract total energy in kWh from electrical consumption datapoint.
   *
   * @private
   * @param {object} electrical - Electrical data object.
   * @returns {number|null} Total kWh or null.
   */
  _extractEnergyKwh(electrical) {
    try {
      if (typeof electrical === 'number') return electrical;
      const data = (typeof electrical === 'object' && electrical !== null && 'value' in electrical) ? electrical.value : electrical;
      if (typeof data === 'number') return data;
      if (data && typeof data === 'object') {
        let total = 0;
        let hasData = false;

        const sumArray = (arr) => {
          if (Array.isArray(arr)) {
            return arr.reduce((acc, val) => (typeof val === 'number' && !isNaN(val) ? acc + val : acc), 0);
          }
          return 0;
        };

        if (data.heating) {
          if (typeof data.heating.total === 'number') {
            total += data.heating.total;
            hasData = true;
          } else if (Array.isArray(data.heating.m)) {
            total += sumArray(data.heating.m);
            hasData = true;
          }
        }

        if (data.cooling) {
          if (typeof data.cooling.total === 'number') {
            total += data.cooling.total;
            hasData = true;
          } else if (Array.isArray(data.cooling.m)) {
            total += sumArray(data.cooling.m);
            hasData = true;
          }
        }

        if (hasData) {
          return Math.round(total * 100) / 100;
        }
      }
    } catch (err) {
      this.error('Error calculating electrical energy:', err);
    }
    return null;
  }

  /**
   * Helper method to update a capability value safely if it exists on the paired device and has changed.
   *
   * @private
   * @param {string} capabilityId - The capability ID.
   * @param {any} value - The value to set.
   * @returns {void}
   */
  _updateCapabilityValue(capabilityId, value) {
    if (this.hasCapability(capabilityId) && this.getCapabilityValue(capabilityId) !== value) {
      this.setCapabilityValue(capabilityId, value).catch(this.error);
    }
  }

}

module.exports = DaikinCloudDevice;
