'use strict';

const Homey = require('homey');
const http = require('http');
const { DaikinAC, DaikinDiscovery } = require('daikin-controller');

/**
 * Driver class for Daikin Air Conditioner local devices in Homey.
 * Manages local network UDP discovery, device pairing, and dynamic capability probing.
 *
 * @extends Homey.Driver
 */
class DaikinLocalDriver extends Homey.Driver {

  /**
   * Called when the driver is initialized.
   *
   * @public
   * @async
   * @returns {Promise<void>} Resolves when driver initialization completes.
   * @example
   * await driver.onInit();
   */
  async onInit() {
    this.log('Daikin Local Driver has been initialized.');
  }

  /**
   * Called when the pairing wizard is opened for this driver.
   * Handles UDP discovery and dynamic system capability probing for each discovered AC unit.
   *
   * @public
   * @param {object} session - The Homey pairing session object.
   * @returns {void}
   * @example
   * driver.onPair(session);
   */
  onPair(session) {
    this.log('Pairing session started for Daikin Local AC.');

    session.setHandler('list_devices', async () => {
      this.log('Starting Daikin UDP device discovery and capability probing...');
      return this._discoverDevices();
    });
  }

  /**
   * Discovers Daikin AC units on local network and probes their specific hardware capabilities.
   *
   * @private
   * @async
   * @returns {Promise<Array<object>>} Resolves with an array of Homey device pairing objects.
   * @example
   * const devices = await this._discoverDevices();
   */
  async _discoverDevices() {
    return new Promise((resolve) => {
      try {
        new DaikinDiscovery(Infinity, async (discoveredMap) => {
          this.log('UDP discovery completed. Probing discovered IP addresses:', discoveredMap);

          const ipList = Object.keys(discoveredMap || {});

          if (ipList.length === 0) {
            this.log('No devices found via UDP broadcast. Returning empty list.');
            return resolve([]);
          }

          const resultDevices = [];

          for (const ip of ipList) {
            // Pre-flight check: verify that the device responds to local HTTP REST API
            const basicDict = await this._fetchRawEndpoint(ip, '/common/basic_info');
            if (!basicDict || basicDict.ret !== 'OK') {
              this.log(`Device at IP ${ip} does not support local HTTP REST API (e.g. Daikin Cloud BRP069C4x adapter). Skipping local pairing.`);
              continue;
            }

            const logManager = this.homey.app.getLogManager ? this.homey.app.getLogManager() : null;
            const isDebug = logManager ? logManager.isDebugEnabled() : false;
            const options = {
              logger: isDebug ? (msg) => this.log(`[DaikinAC:Pairing] ${msg}`) : null
            };

            await new Promise((probeDone) => {
              const daikinInstance = new DaikinAC(ip, options, async (err) => {
                if (err) {
                  this.log(`Failed to initialize Daikin instance at IP ${ip}: ${err.message || err}`);
                  return probeDone();
                }

                if (isDebug && daikinInstance) {
                  daikinInstance.setRequestLogger((msg) => this.log(`[DaikinAC:PairingRequest] ${msg}`));
                }

                try {
                  const deviceObject = await this._probeDeviceCapabilities(daikinInstance, ip);
                  if (deviceObject) {
                    resultDevices.push(deviceObject);
                  }
                } catch (probeErr) {
                  this.error(`Error probing device at ${ip}: ${probeErr.message || probeErr}`);
                } finally {
                  probeDone();
                }
              });
            });
          }

          resolve(resultDevices);
        });
      } catch (error) {
        this.error('Error during Daikin UDP discovery:', error.message || error);
        resolve([]);
      }
    });
  }

  /**
   * Helper method to perform a lightweight HTTP GET and return parsed key-value pairs from Daikin CSV responses.
   *
   * @private
   * @async
   * @param {string} ip - IP address of the Daikin unit.
   * @param {string} endpointPath - Path to query (e.g. '/aircon/get_model_info').
   * @returns {Promise<object>} Parsed dictionary of response keys and values.
   * @example
   * const modelDict = await this._fetchRawEndpoint('192.168.1.50', '/aircon/get_model_info');
   */
  async _fetchRawEndpoint(ip, endpointPath) {
    return new Promise((resolve) => {
      const req = http.get(`http://${ip}${endpointPath}`, { timeout: 2500 }, (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          const dict = {};
          const pairs = data.trim().split(',');
          for (const pair of pairs) {
            const idx = pair.indexOf('=');
            if (idx !== -1) {
              dict[pair.slice(0, idx)] = pair.slice(idx + 1);
            }
          }
          resolve(dict);
        });
      });
      req.on('error', () => resolve({}));
      req.on('timeout', () => {
        req.destroy();
        resolve({});
      });
    });
  }

  /**
   * Probes a specific Daikin AC unit for friendly name, MAC address, and supported hardware capabilities.
   *
   * @private
   * @async
   * @param {DaikinAC} daikinInstance - The initialized DaikinAC client instance.
   * @param {string} ip - Local IP address of the Daikin unit.
   * @returns {Promise<object|null>} Homey pairing device object or null if unreachable.
   * @example
   * const deviceObj = await this._probeDeviceCapabilities(daikinInstance, '192.168.1.50');
   */
  async _probeDeviceCapabilities(daikinInstance, ip) {
    return new Promise((resolve) => {
      daikinInstance.getCommonBasicInfo(async (basicErr, basicInfo) => {
        if (basicErr) {
          this.log(`Failed to fetch basic info for ${ip}: ${basicErr.message || basicErr}`);
          return resolve(null);
        }

        const rawName = (basicInfo && basicInfo.name) ? decodeURIComponent(basicInfo.name) : '';
        const name = (rawName && rawName.trim().length > 0) ? rawName : `Daikin AC (${ip})`;
        const mac = (basicInfo && basicInfo.macAddress) ? basicInfo.macAddress : ip.replace(/\./g, '_');

        // Fetch raw model info endpoint to accurately read en_spmode bitmask
        const rawModelDict = await this._fetchRawEndpoint(ip, '/aircon/get_model_info');

        daikinInstance.getACModelInfo((modelErr, modelInfo) => {
          daikinInstance.getACSensorInfo((sensorErr, sensorInfo) => {
            daikinInstance.getACYearPower((powerErr, powerInfo) => {
              // Base Homey system capabilities supported by all Daikin AC units
              const capabilities = [
                'onoff',
                'target_temperature',
                'thermostat_mode',
                'measure_temperature',
                'fan_mode'
              ];

              // 1. Outdoor temperature sensor
              if (!sensorErr && sensorInfo && sensorInfo.outdoorTemperature !== undefined && sensorInfo.outdoorTemperature !== null) {
                const otempVal = parseFloat(sensorInfo.outdoorTemperature);
                if (!isNaN(otempVal)) {
                  this.log(`Device at ${ip} supports outdoor temperature sensor (${otempVal}°C).`);
                  capabilities.push('measure_temperature.outdoor');
                }
              }

              // 2. Indoor humidity sensor (e.g. Daikin Stylish)
              if (!sensorErr && sensorInfo) {
                const rawHum = sensorInfo.indoorHumidity !== undefined ? sensorInfo.indoorHumidity : (sensorInfo.humidity !== undefined ? sensorInfo.humidity : sensorInfo.hum);
                if (rawHum !== undefined && rawHum !== null && rawHum !== '-' && rawHum !== '--') {
                  const humVal = parseFloat(rawHum);
                  if (!isNaN(humVal)) {
                    this.log(`Device at ${ip} supports indoor humidity sensor (${humVal}%). Adding measure_humidity.`);
                    capabilities.push('measure_humidity');
                  }
                }
              }

              // 3. Swing mode (s_fdir > 0)
              const sFdirVal = rawModelDict.s_fdir !== undefined
                ? parseInt(rawModelDict.s_fdir, 10)
                : (modelInfo && modelInfo.sFanDirection !== undefined ? parseInt(modelInfo.sFanDirection, 10) : 0);
              if (!isNaN(sFdirVal) && sFdirVal > 0) {
                this.log(`Device at ${ip} supports swing_mode (s_fdir: ${sFdirVal}).`);
                capabilities.push('swing_mode');
              }

              // 4. Special modes based on en_spmode bitmask: Bit 0 (1) = Streamer, Bit 1 (2) = Econo, Bit 2 (4) = Powerful
              const rawEnSpmode = rawModelDict.en_spmode !== undefined
                ? parseInt(rawModelDict.en_spmode, 10)
                : (modelInfo && modelInfo.enSpmode !== undefined ? parseInt(modelInfo.enSpmode, 10) : 7);

              if (!isNaN(rawEnSpmode)) {
                if ((rawEnSpmode & 4) !== 0) {
                  this.log(`Device at ${ip} supports Powerful mode (daikin_powerful_mode).`);
                  capabilities.push('daikin_powerful_mode');
                }
                if ((rawEnSpmode & 2) !== 0) {
                  this.log(`Device at ${ip} supports Econo mode (daikin_econo_mode).`);
                  capabilities.push('daikin_econo_mode');
                }
                if ((rawEnSpmode & 1) !== 0) {
                  this.log(`Device at ${ip} supports Streamer mode (daikin_streamer_mode).`);
                  capabilities.push('daikin_streamer_mode');
                }
              }

              // 5. Energy metering
              if ((!powerErr && powerInfo && Array.isArray(powerInfo.currentYear)) || rawModelDict.elec === '1') {
                this.log(`Device at ${ip} supports energy metering (meter_power).`);
                capabilities.push('meter_power');
              }

              // 6. Instantaneous power from compressor frequency
              if (!sensorErr && sensorInfo && (sensorInfo.cmpfreq !== undefined || sensorInfo.cmpFrequency !== undefined)) {
                const rawFreq = sensorInfo.cmpfreq !== undefined ? sensorInfo.cmpfreq : sensorInfo.cmpFrequency;
                if (rawFreq !== null && rawFreq !== undefined && !isNaN(parseInt(rawFreq, 10))) {
                  this.log(`Device at ${ip} supports compressor frequency monitoring (cmpfreq: ${rawFreq} Hz). Adding measure_power.`);
                  capabilities.push('measure_power');
                }
              }

              const icon = this._extractModelIcon(name, basicInfo, modelInfo, rawModelDict);

              this.log(`Probed device ${name} at ${ip}. Icon: ${icon}. Discovered capabilities:`, capabilities);

              resolve({
                name: name,
                data: {
                  id: `daikin_local_${mac}`
                },
                icon: icon,
                capabilities: capabilities,
                settings: {
                  ip: ip,
                  update_interval_active: 5,
                  update_interval_idle: 30
                }
              });
            });
          });
        });
      });
    });
  }

  /**
   * Determines the appropriate device icon based on whether the unit is a floor model or wall model.
   *
   * @private
   * @param {string} [name=''] - Device name.
   * @param {object} [basicInfo={}] - Common basic info response.
   * @param {object} [modelInfo={}] - AC model info response.
   * @param {object} [rawModelDict={}] - Raw model info dictionary.
   * @returns {string} Relative icon filename ('/floor.svg' or '/wall.svg').
   * @example
   * const iconPath = this._extractModelIcon('Daikin Sala Giochi', basicInfo, modelInfo, rawModelDict);
   */
  _extractModelIcon(name = '', basicInfo = {}, modelInfo = {}, rawModelDict = {}) {
    const combined = `${name || ''} ${JSON.stringify(basicInfo || {})} ${JSON.stringify(modelInfo || {})} ${JSON.stringify(rawModelDict || {})}`.toLowerCase();

    // Floor / Pavimento (FVXM, CVXM, AVXM, VXM, floor, pavimento)
    if (
      combined.includes('fvxm')
      || combined.includes('cvxm')
      || combined.includes('avxm')
      || combined.includes('vxm')
      || combined.includes('floor')
      || combined.includes('pavimento')
    ) {
      return '/floor.svg';
    }

    // Default: Wall Split / Parete
    return '/wall.svg';
  }

}

module.exports = DaikinLocalDriver;

