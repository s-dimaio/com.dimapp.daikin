'use strict';

const Homey = require('homey');
const http = require('http');
const { DaikinAC, SpecialModeKind, SpecialModeState } = require('daikin-controller');

/**
 * Daikin Mode mapping constants between Homey thermostat_mode and Daikin mode codes.
 */
const MODE_HOMEY_TO_DAIKIN = {
  auto: 0,
  dry: 2,
  cool: 3,
  heat: 4,
  fan_only: 6
};

const MODE_DAIKIN_TO_HOMEY = {
  0: 'auto',
  1: 'auto',
  2: 'dry',
  3: 'cool',
  4: 'heat',
  6: 'fan_only',
  7: 'auto'
};

const FAN_RATE_HOMEY_TO_DAIKIN = {
  auto: 'A',
  quiet: 'B',
  '1': '3',
  '2': '4',
  '3': '5',
  '4': '6',
  '5': '7'
};

const FAN_RATE_DAIKIN_TO_HOMEY = {
  A: 'auto',
  B: 'quiet',
  '3': '1',
  '4': '2',
  '5': '3',
  '6': '4',
  '7': '5'
};

const FAN_DIR_HOMEY_TO_DAIKIN = {
  off: 0,
  vertical: 1,
  horizontal: 2,
  '3d': 3
};

const FAN_DIR_DAIKIN_TO_HOMEY = {
  0: 'off',
  1: 'vertical',
  2: 'horizontal',
  3: '3d'
};

/**
 * Homey Device class representing a local Daikin Air Conditioner unit.
 *
 * @extends Homey.Device
 */
class DaikinLocalDevice extends Homey.Device {

  /**
   * Called when the device is initialized in Homey.
   * Sets up DaikinAC instance, capability listeners, and starts adaptive polling.
   *
   * @public
   * @async
   * @returns {Promise<void>} Resolves when device initialization completes.
   * @example
   * await device.onInit();
   */
  async onInit() {
    this.log(`Initializing Daikin Local AC Device: ${this.getName()}`);

    /**
     * @private
     * @type {DaikinAC|null}
     */
    this._daikin = null;

    /**
     * @private
     * @type {NodeJS.Timeout|null}
     */
    this._pollingTimer = null;

    const settings = this.getSettings();
    const ip = settings.ip;

    if (!ip) {
      this.error('No IP address configured for Daikin Local AC device.');
      this.setUnavailable('No IP address configured.').catch(this.error);
      return;
    }

    this._initDaikinInstance(ip);
    this._registerCapabilityListeners();

    // Perform initial state sync to get actual power state and start adaptive polling
    await this._syncState();
    if (!this._pollingTimer) {
      this._startPollingTimer();
    }
  }

  /**
   * Called when the device is deleted from Homey.
   * Stops polling timers and cleans up DaikinAC instance.
   *
   * @public
   * @async
   * @returns {Promise<void>} Resolves when device teardown completes.
   * @example
   * await device.onDeleted();
   */
  async onDeleted() {
    this.log(`Deleting Daikin Local AC Device: ${this.getName()}`);
    this._stopPollingTimer();
    if (this._daikin) {
      this._daikin.stopUpdate();
      this._daikin = null;
    }
  }

  /**
   * Called when device settings are updated by the user in Homey UI.
   *
   * @public
   * @async
   * @param {object} options - Options object containing old and new settings.
   * @param {object} options.oldSettings - The previous settings object.
   * @param {object} options.newSettings - The updated settings object.
   * @param {string[]} options.changedKeys - List of setting keys that were modified.
   * @returns {Promise<void>} Resolves when settings are applied.
   * @example
   * await device.onSettings({ oldSettings, newSettings, changedKeys });
   */
  async onSettings({ oldSettings, newSettings, changedKeys }) {
    this.log('Settings changed:', changedKeys);

    if (changedKeys.includes('ip')) {
      this.log(`Updating IP address to: ${newSettings.ip}`);
      this._initDaikinInstance(newSettings.ip);
    }

    if (changedKeys.includes('update_interval_active') || changedKeys.includes('update_interval_idle')) {
      this._startPollingTimer();
    }

    await this._syncState();
  }

  /**
   * Initializes or re-initializes the DaikinAC controller instance.
   * Configures deep library and HTTP request logging if debug logging is enabled.
   *
   * @private
   * @param {string} ip - The local IP address of the Daikin AC unit.
   * @returns {void}
   * @example
   * this._initDaikinInstance('192.168.1.50');
   */
  _initDaikinInstance(ip) {
    if (this._daikin) {
      this._daikin.stopUpdate();
      this._daikin = null;
    }

    const logManager = this.homey.app.getLogManager ? this.homey.app.getLogManager() : null;
    const isDebugEnabled = logManager ? logManager.isDebugEnabled() : false;

    const options = {
      logger: isDebugEnabled ? (msg) => this._logLibraryDebug(msg) : null
    };

    this.log(`[DaikinLocalDevice:_initDaikinInstance] Connecting DaikinAC client to IP: ${ip} (deepDebug: ${isDebugEnabled})`);

    this._daikin = new DaikinAC(ip, options, (err) => {
      if (err) {
        this.error(`[DaikinLocalDevice:_initDaikinInstance] Error connecting to Daikin AC at ${ip}:`, err.message || err);
        if (logManager) {
          logManager.writeLog('ERROR', `DaikinLocalDevice:${this.getName()}`, `Error connecting to ${ip}: ${err.message || err}`);
        }
        this.setUnavailable(`Connection error: ${err.message || err}`).catch(this.error);
        return;
      }

      if (isDebugEnabled && this._daikin) {
        this._daikin.setRequestLogger((msg) => this._logLibraryDebug(msg));
      }

      this.setAvailable().catch(this.error);
      this.log(`[DaikinLocalDevice:_initDaikinInstance] Successfully connected to Daikin AC at ${ip}`);
      if (logManager) {
        logManager.writeLog('INFO', `DaikinLocalDevice:${this.getName()}`, `Successfully connected to Daikin AC at ${ip}`);
      }
    });
  }

  /**
   * Forwards low-level DaikinAC library output to both Homey console and persistent LogManager.
   *
   * @private
   * @param {string} message - Raw message from DaikinAC library.
   * @returns {void}
   */
  _logLibraryDebug(message) {
    if (message === null || message === undefined || message === 'null' || message === '') {
      return;
    }
    const logManager = this.homey.app.getLogManager ? this.homey.app.getLogManager() : null;
    if (logManager && logManager.isDebugEnabled()) {
      logManager.writeLog('DEBUG', `DaikinAC:${this.getName()}`, message);
      this.log(`[DaikinAC:Lib] ${message}`);
    }
  }

  /**
   * Dynamically toggles DaikinAC library logging and request logging at runtime.
   *
   * @public
   * @param {boolean} enabled - Whether debug logging is enabled.
   * @returns {void}
   * @example
   * device.updateDebugLoggingState(true);
   */
  updateDebugLoggingState(enabled) {
    if (!this._daikin) {
      return;
    }

    if (enabled) {
      this._daikin.logger = (msg) => this._logLibraryDebug(msg);
      this._daikin.setRequestLogger((msg) => this._logLibraryDebug(msg));
      this.log(`[DaikinLocalDevice:updateDebugLoggingState] Enabled deep DaikinAC library logging for ${this.getName()}`);
    } else {
      this._daikin.logger = null;
      this._daikin.setRequestLogger(null);
      this.log(`[DaikinLocalDevice:updateDebugLoggingState] Disabled DaikinAC library logging for ${this.getName()}`);
    }
  }

  /**
   * Registers Homey capability listeners for native system and special mode capabilities.
   *
   * @private
   * @returns {void}
   * @example
   * this._registerCapabilityListeners();
   */
  _registerCapabilityListeners() {
    if (this.hasCapability('onoff')) {
      this.registerCapabilityListener('onoff', async (value) => {
        this.log(`Capability onoff changed to: ${value}`);
        return this._sendControlCommand({ power: value });
      });
    }

    if (this.hasCapability('target_temperature')) {
      this.registerCapabilityListener('target_temperature', async (value) => {
        this.log(`Capability target_temperature changed to: ${value}`);
        return this._sendControlCommand({ targetTemperature: value });
      });
    }

    if (this.hasCapability('thermostat_mode')) {
      this.registerCapabilityListener('thermostat_mode', async (value) => {
        this.log(`Capability thermostat_mode changed to: ${value}`);
        const daikinMode = MODE_HOMEY_TO_DAIKIN[value];
        if (daikinMode !== undefined) {
          return this._sendControlCommand({ power: true, mode: daikinMode });
        }
      });
    }

    if (this.hasCapability('fan_mode')) {
      this.registerCapabilityListener('fan_mode', async (value) => {
        this.log(`Capability fan_mode changed to: ${value}`);
        const daikinFanRate = FAN_RATE_HOMEY_TO_DAIKIN[value];
        if (daikinFanRate !== undefined) {
          return this._sendControlCommand({ fanRate: daikinFanRate });
        }
      });
    }

    if (this.hasCapability('swing_mode')) {
      this.registerCapabilityListener('swing_mode', async (value) => {
        this.log(`Capability swing_mode changed to: ${value}`);
        const daikinFanDir = FAN_DIR_HOMEY_TO_DAIKIN[value];
        if (daikinFanDir !== undefined) {
          return this._sendControlCommand({ fanDirection: daikinFanDir });
        }
      });
    }

    // Powerful Mode Picker (daikin_powerful_mode: 'on' / 'off')
    if (this.hasCapability('daikin_powerful_mode')) {
      this.registerCapabilityListener('daikin_powerful_mode', async (value) => {
        this.log(`Capability daikin_powerful_mode changed to: ${value}`);
        return this._setSpecialMode(SpecialModeKind.POWERFUL, value === 'on' ? SpecialModeState.ON : SpecialModeState.OFF);
      });
    }

    // Econo Mode Picker (daikin_econo_mode: 'on' / 'off')
    if (this.hasCapability('daikin_econo_mode')) {
      this.registerCapabilityListener('daikin_econo_mode', async (value) => {
        this.log(`Capability daikin_econo_mode changed to: ${value}`);
        return this._setSpecialMode(SpecialModeKind.ECONO, value === 'on' ? SpecialModeState.ON : SpecialModeState.OFF);
      });
    }

    // Streamer Air Purifier Picker (daikin_streamer_mode: 'on' / 'off')
    if (this.hasCapability('daikin_streamer_mode')) {
      this.registerCapabilityListener('daikin_streamer_mode', async (value) => {
        this.log(`Capability daikin_streamer_mode changed to: ${value}`);
        return this._setSpecialMode(SpecialModeKind.STREAMER, value === 'on' ? SpecialModeState.ON : SpecialModeState.OFF);
      });
    }
  }

  /**
   * Sends control parameters to Daikin AC unit using direct HTTP GET request for BRP069 compatibility.
   *
   * @private
   * @async
   * @param {object} paramsToUpdate - Object containing control properties to update.
   * @returns {Promise<void>} Resolves when HTTP command is completed and verified.
   * @example
   * await this._sendControlCommand({ power: true, mode: 0, targetTemperature: 25 });
   */
  async _sendControlCommand(paramsToUpdate) {
    if (!this._daikin) {
      throw new Error('Daikin client is not initialized.');
    }

    return new Promise((resolve, reject) => {
      this._daikin.getACControlInfo((err) => {
        if (err) {
          this.error('Failed to get AC control info before sending command:', err);
          return reject(err);
        }

        const info = this._daikin.currentACControlInfo || {};

        // Merge parameter updates into current control state
        if (paramsToUpdate.power !== undefined) info.power = paramsToUpdate.power;
        if (paramsToUpdate.mode !== undefined) info.mode = paramsToUpdate.mode;
        if (paramsToUpdate.targetTemperature !== undefined) info.targetTemperature = paramsToUpdate.targetTemperature;
        if (paramsToUpdate.fanRate !== undefined) info.fanRate = paramsToUpdate.fanRate;
        if (paramsToUpdate.fanDirection !== undefined) info.fanDirection = paramsToUpdate.fanDirection;

        const pow = info.power ? 1 : 0;
        const mode = info.mode !== undefined ? info.mode : 0;
        const tempVal = (typeof info.targetTemperature === 'number' && !isNaN(info.targetTemperature))
          ? info.targetTemperature
          : parseFloat(info.targetTemperature) || 25;
        const stemp = tempVal.toFixed(1);
        const shum = info.targetHumidity !== undefined ? info.targetHumidity : 0;
        const f_rate = info.fanRate !== undefined ? info.fanRate : 'A';
        const f_dir = info.fanDirection !== undefined ? info.fanDirection : 0;

        const settings = this.getSettings();
        const ip = settings.ip;

        if (!ip) {
          return reject(new Error('No IP address configured.'));
        }

        const url = `http://${ip}/aircon/set_control_info?pow=${pow}&mode=${mode}&stemp=${stemp}&shum=${shum}&f_rate=${f_rate}&f_dir=${f_dir}`;
        this.log(`[Control Command] Sending HTTP GET command to ${ip}: ${url}`);

        http.get(url, (res) => {
          let data = '';
          res.on('data', (chunk) => { data += chunk; });
          res.on('end', () => {
            if (data.includes('ret=OK')) {
              this.log(`[Control Command] Daikin ${ip} successfully executed command: ${data.trim()}`);
              this._startPollingTimer();
              setTimeout(() => this._syncState().catch(this.error), 1000);
              resolve();
            } else {
              this.error(`[Control Command] Daikin ${ip} returned error response: ${data.trim()}`);
              reject(new Error(`Daikin error response: ${data.trim()}`));
            }
          });
        }).on('error', (httpErr) => {
          this.error(`[Control Command] HTTP GET request to ${ip} failed:`, httpErr);
          reject(httpErr);
        });
      });
    });
  }

  /**
   * Sets a special mode (Powerful, Econo, or Streamer) on the Daikin AC unit using direct HTTP GET for BRP069 compatibility.
   *
   * @private
   * @async
   * @param {number} kind - Special mode kind (0=STREAMER, 1=POWERFUL, 2=ECONO).
   * @param {number} state - State value (0=OFF, 1=ON).
   * @returns {Promise<void>} Resolves when the HTTP GET command finishes.
   * @example
   * await this._setSpecialMode(SpecialModeKind.POWERFUL, SpecialModeState.ON);
   */
  async _setSpecialMode(kind, state) {
    const settings = this.getSettings();
    const ip = settings.ip;

    if (!ip) {
      throw new Error('No IP address configured for Daikin Local AC device.');
    }

    let queryPath = '';
    let capabilityId = '';

    if (kind === SpecialModeKind.STREAMER) {
      queryPath = `set_special_mode?en_streamer=${state}`;
      capabilityId = 'daikin_streamer_mode';
    } else if (kind === SpecialModeKind.POWERFUL) {
      queryPath = `set_special_mode?set_spmode=${state}&spmode_kind=1`;
      capabilityId = 'daikin_powerful_mode';
    } else if (kind === SpecialModeKind.ECONO) {
      queryPath = `set_special_mode?set_spmode=${state}&spmode_kind=2`;
      capabilityId = 'daikin_econo_mode';
    }

    const url = `http://${ip}/aircon/${queryPath}`;
    this.log(`[Special Mode Command] Sending HTTP GET to ${ip}: ${url}`);

    // Update capability value if the device possesses this capability
    if (capabilityId && this.hasCapability(capabilityId)) {
      this.setCapabilityValue(capabilityId, state === 1 ? 'on' : 'off').catch(this.error);
    }

    return new Promise((resolve, reject) => {
      http.get(url, (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          if (data.includes('ret=OK')) {
            this.log(`[Special Mode Command] Daikin ${ip} successfully executed special mode: ${data.trim()}`);
            setTimeout(() => this._syncState().catch(this.error), 1000);
            resolve();
          } else {
            this.error(`[Special Mode Command] Daikin ${ip} returned error: ${data.trim()}`);
            reject(new Error(`Daikin error response: ${data.trim()}`));
          }
        });
      }).on('error', (httpErr) => {
        this.error(`[Special Mode Command] HTTP GET request to ${ip} failed:`, httpErr);
        reject(httpErr);
      });
    });
  }

  /**
   * Starts or updates the adaptive polling timer based on the current AC power state.
   *
   * @private
   * @returns {void}
   * @example
   * this._startPollingTimer();
   */
  _startPollingTimer() {
    this._stopPollingTimer();

    const settings = this.getSettings();
    const isPoweredOn = this.getCapabilityValue('onoff') === true;

    const intervalSeconds = isPoweredOn
      ? (settings.update_interval_active || 5)
      : (settings.update_interval_idle || 30);

    const intervalMs = Math.max(3000, intervalSeconds * 1000);

    this.log(`Starting adaptive polling timer with interval: ${intervalSeconds}s (Power: ${isPoweredOn ? 'ON' : 'OFF'})`);

    this._pollingTimer = setInterval(() => {
      this._syncState().catch(this.error);
    }, intervalMs);
  }

  /**
   * Stops the active adaptive polling timer.
   *
   * @private
   * @returns {void}
   * @example
   * this._stopPollingTimer();
   */
  _stopPollingTimer() {
    if (this._pollingTimer) {
      clearInterval(this._pollingTimer);
      this._pollingTimer = null;
    }
  }

  /**
   * Synchronizes device state from the Daikin AC unit to paired Homey capabilities.
   *
   * @private
   * @async
   * @returns {Promise<void>} Resolves when state synchronization completes.
   * @example
   * await this._syncState();
   */
  async _syncState() {
    if (!this._daikin) return;

    return new Promise((resolve) => {
      this._daikin.getACControlInfo((err) => {
        if (err) {
          this.error('Error fetching AC Control Info during sync:', err);
          this.setUnavailable(`Communication error: ${err.message || err}`).catch(this.error);
          return resolve();
        }

        this.setAvailable().catch(this.error);

        const info = this._daikin.currentACControlInfo;
        let isPowerOn = false;

        if (info) {
          isPowerOn = info.power === true || info.power === 1 || info.power === '1';
          const targetTemp = typeof info.targetTemperature === 'number' ? info.targetTemperature : parseFloat(info.targetTemperature);
          const daikinMode = info.mode;
          const homeyMode = MODE_DAIKIN_TO_HOMEY[daikinMode] || 'auto';
          const fanRate = FAN_RATE_DAIKIN_TO_HOMEY[info.fanRate] || 'auto';
          const fanDir = FAN_DIR_DAIKIN_TO_HOMEY[info.fanDirection] || 'off';
          const tempDisplay = (!isNaN(targetTemp) && targetTemp > 0) ? `${targetTemp}°C` : (info.targetTemperature ? `Auto (${info.targetTemperature})` : 'Auto');

          this.log(`[State Sync] Power: ${isPowerOn ? 'ON' : 'OFF'} | Mode: ${homeyMode} (Daikin code: ${daikinMode}) | Temp: ${tempDisplay} | Fan: ${fanRate} | Swing: ${fanDir}`);

          const previousPower = this.getCapabilityValue('onoff');
          this._updateCapabilityValue('onoff', isPowerOn);

          // If power state changed during sync, adjust polling timer
          if (previousPower !== isPowerOn) {
            this.log(`Power state changed from ${previousPower} to ${isPowerOn}. Restarting adaptive polling timer.`);
            this._startPollingTimer();
          }

          if (!isNaN(targetTemp) && targetTemp > 0) {
            this._updateCapabilityValue('target_temperature', targetTemp);
          }
          this._updateCapabilityValue('thermostat_mode', homeyMode);
          this._updateCapabilityValue('fan_mode', fanRate);
          this._updateCapabilityValue('swing_mode', fanDir);

          // Parse special mode states from adv field ('2'=Powerful, '12'=Econo, '13'=Streamer)
          const advStr = String(info.specialMode || info.adv || '');
          const advTokens = advStr.split('/').map((t) => t.trim());
          const isPowerful = advTokens.includes('2') || advTokens.includes('POWERFUL');
          const isEcono = advTokens.includes('12') || advTokens.includes('ECONO');
          const isStreamer = advTokens.includes('13') || advTokens.includes('STREAMER') || Boolean(info.en_streamer);

          if (this.hasCapability('daikin_powerful_mode')) {
            this._updateCapabilityValue('daikin_powerful_mode', isPowerful ? 'on' : 'off');
          }
          if (this.hasCapability('daikin_econo_mode')) {
            this._updateCapabilityValue('daikin_econo_mode', isEcono ? 'on' : 'off');
          }
          if (this.hasCapability('daikin_streamer_mode')) {
            this._updateCapabilityValue('daikin_streamer_mode', isStreamer ? 'on' : 'off');
          }
        }

        this._daikin.getACSensorInfo((sensorErr) => {
          if (!sensorErr && this._daikin.currentACSensorInfo) {
            const sensorInfo = this._daikin.currentACSensorInfo;
            const indoorTemp = typeof sensorInfo.indoorTemperature === 'number' ? sensorInfo.indoorTemperature : parseFloat(sensorInfo.indoorTemperature);
            const outdoorTemp = typeof sensorInfo.outdoorTemperature === 'number' ? sensorInfo.outdoorTemperature : parseFloat(sensorInfo.outdoorTemperature);

            if (!isNaN(indoorTemp)) {
              this._updateCapabilityValue('measure_temperature', indoorTemp);
            }

            if (!isNaN(outdoorTemp)) {
              this._updateCapabilityValue('measure_temperature.outdoor', outdoorTemp);
            }

            // Sync indoor humidity if available on device
            const rawHum = sensorInfo.indoorHumidity !== undefined ? sensorInfo.indoorHumidity : (sensorInfo.humidity !== undefined ? sensorInfo.humidity : sensorInfo.hum);
            if (rawHum !== undefined && rawHum !== null && rawHum !== '-' && rawHum !== '--') {
              const humVal = typeof rawHum === 'number' ? rawHum : parseFloat(rawHum);
              if (!isNaN(humVal)) {
                this._updateCapabilityValue('measure_humidity', humVal);
              }
            }

            // Sync instantaneous power (measure_power in Watts)
            const rawCmpFreq = (sensorInfo.cmpfreq !== undefined && sensorInfo.cmpfreq !== null)
              ? parseInt(sensorInfo.cmpfreq, 10)
              : (sensorInfo.cmpFrequency !== undefined ? parseInt(sensorInfo.cmpFrequency, 10) : NaN);

            if (!isNaN(rawCmpFreq)) {
              let estimatedWatts = 0;

              if (isPowerOn) {
                if (rawCmpFreq > 0) {
                  estimatedWatts = Math.round(25 + (rawCmpFreq * 35));
                } else {
                  estimatedWatts = 15;
                }
                this.log(`[Power Monitor] AC Power: ON | Compressor Freq: ${rawCmpFreq} Hz -> Calculated Instantaneous Power: ${estimatedWatts} W`);
              } else {
                estimatedWatts = 0;
                this.log('[Power Monitor] AC Power: OFF -> Calculated Instantaneous Power: 0 W');
              }

              this._updateCapabilityValue('measure_power', estimatedWatts);
            }
          }

          // Sync Energy Metering (meter_power in kWh)
          if (this._daikin) {
            this._daikin.getACYearPowerExtended((exErr, exInfo) => {
              let totalTenths = 0;
              let hasValidData = false;

              if (!exErr && exInfo) {
                const arrays = [exInfo.heatCurrentYear, exInfo.coolCurrentYear, exInfo.heatPreviousYear, exInfo.coolPreviousYear];
                for (const arr of arrays) {
                  if (Array.isArray(arr)) {
                    hasValidData = true;
                    totalTenths += arr.reduce((acc, val) => acc + (typeof val === 'number' ? val : parseFloat(val) || 0), 0);
                  }
                }
              }

              if (hasValidData) {
                const totalKwh = Math.round((totalTenths / 10) * 100) / 100;
                this._updateCapabilityValue('meter_power', totalKwh);
                return resolve();
              }

              // Fallback to standard getACYearPower
              this._daikin.getACYearPower((powerErr, powerInfo) => {
                if (!powerErr && powerInfo && Array.isArray(powerInfo.currentYear)) {
                  const prevSum = Array.isArray(powerInfo.previousYear) ? powerInfo.previousYear.reduce((a, v) => a + (parseFloat(v) || 0), 0) : 0;
                  const currSum = powerInfo.currentYear.reduce((a, v) => a + (parseFloat(v) || 0), 0);
                  const totalKwh = Math.round(((prevSum + currSum) / 10) * 100) / 100;
                  this._updateCapabilityValue('meter_power', totalKwh);
                }
                resolve();
              });
            });
          } else {
            resolve();
          }
        });
      });
    });
  }

  /**
   * Helper method to update a Homey capability value safely if it exists on the paired device and has changed.
   *
   * @private
   * @param {string} capabilityId - The Homey capability ID to update.
   * @param {any} value - The new capability value.
   * @returns {void}
   * @example
   * this._updateCapabilityValue('onoff', true);
   */
  _updateCapabilityValue(capabilityId, value) {
    if (this.hasCapability(capabilityId) && this.getCapabilityValue(capabilityId) !== value) {
      this.setCapabilityValue(capabilityId, value).catch(this.error);
    }
  }

}

module.exports = DaikinLocalDevice;
