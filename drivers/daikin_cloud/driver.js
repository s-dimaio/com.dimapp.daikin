'use strict';

const Homey = require('homey');

/**
 * Driver class for Daikin Air Conditioner Cloud (Onecta) devices in Homey.
 * Handles OIDC authentication configuration, cloud device discovery, and dynamic hardware capability probing.
 *
 * @extends Homey.Driver
 */
class DaikinCloudDriver extends Homey.Driver {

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
    this.log('Daikin Cloud Driver has been initialized with dynamic hardware capability probing.');
  }

  /**
   * Called when the pairing wizard is opened for this driver.
   * Handles credential configuration and cloud device listing.
   *
   * @public
   * @param {object} session - The Homey pairing session object.
   * @returns {void}
   * @example
   * driver.onPair(session);
   */
  onPair(session) {
    this.log('Pairing session started for Daikin Cloud (Onecta).');

    const cloudManager = this.homey.app.getCloudManager();

    // Listen for OAuth authorization success and notify the pairing session view
    const onAuthorized = () => {
      this.log('OIDC authorization completed successfully during pairing.');
      session.emit('authorized').catch((err) => {
        this.error('Failed to emit authorized event to pair session:', err);
      });
    };

    cloudManager.on('authorized', onAuthorized);

    // Clean up event listener when pairing session closes
    session.setHandler('disconnect', async () => {
      this.log('Pairing session disconnected for Daikin Cloud.');
      cloudManager.removeListener('authorized', onAuthorized);
    });

    // Check views and route directly to list_devices if already authorized
    session.setHandler('showView', async (viewId) => {
      this.log(`Pairing wizard showing view: ${viewId}`);

      if (viewId === 'login_oauth') {
        if (cloudManager.isConfigured() && cloudManager.hasValidToken()) {
          this.log('Already authorized with Daikin OIDC. Navigating directly to list_devices.');
          await session.showView('list_devices');
        }
      }
    });

    // Handle starting OIDC authorization flow from login_oauth view
    session.setHandler('start_auth', async () => {
      this.log('Initiating Daikin OIDC authorization flow from pairing wizard...');
      if (!cloudManager.isConfigured()) {
        throw new Error(this.homey.__('pair.credentials_missing'));
      }
      return cloudManager.startAuthorizationFlow();
    });

    // Handle listing cloud devices with dynamic capability probing
    session.setHandler('list_devices', async () => {
      this.log('Querying Daikin Cloud devices and probing capabilities for pairing...');
      return this._discoverCloudDevices();
    });
  }

  /**
   * Discovers and probes Daikin Cloud devices connected to the user's Daikin Onecta account.
   *
   * @private
   * @async
   * @returns {Promise<Array<object>>} Resolves with an array of Homey device pairing objects.
   * @example
   * const devices = await this._discoverCloudDevices();
   */
  async _discoverCloudDevices() {
    const cloudManager = this.homey.app.getCloudManager();

    if (!cloudManager.isConfigured()) {
      throw new Error(this.homey.__('pair.credentials_missing'));
    }

    if (!cloudManager.hasValidToken()) {
      throw new Error(this.homey.__('pair.oauth_error'));
    }

    try {
      const cloudDevices = await cloudManager.getCloudDevices();

      if (!cloudDevices || cloudDevices.length === 0) {
        this.log('No Daikin Cloud devices found on account.');
        return [];
      }

      const pairingDevices = [];

      for (const dev of cloudDevices) {
        const deviceObj = this._mapCloudDeviceToPairObject(dev);
        if (deviceObj) {
          pairingDevices.push(deviceObj);
        }
      }

      this.log(`Found ${pairingDevices.length} Daikin Cloud device(s) ready for pairing.`);
      return pairingDevices;
    } catch (error) {
      this.error('Error querying Daikin Cloud devices during pairing:', error);
      throw new Error(this.homey.__('pair.cloud_discovery_error') + ': ' + (error.message || error));
    }
  }

  /**
   * Probes a DaikinCloudDevice instance and dynamically maps its hardware capabilities, icon, and user-friendly name into a Homey device pairing object.
   *
   * @private
   * @param {object} dev - DaikinCloudDevice instance from daikin-controller-cloud.
   * @returns {object} Homey device pairing configuration object.
   * @example
   * const pairObj = this._mapCloudDeviceToPairObject(cloudDevice);
   */
  _mapCloudDeviceToPairObject(dev) {
    const id = dev.getId();
    const name = this._extractDeviceName(dev);
    const desc = dev.getDescription() || {};
    const fullData = dev.getData() || {};
    const modelStr = this._extractModelString(dev) || '';
    const combinedMetadata = `${name} ${modelStr} ${JSON.stringify(desc)} ${JSON.stringify(fullData)}`.toLowerCase();
    const sensoryData = dev.getData('climateControl', 'sensoryData') || dev.getData('sensoryData') || {};
    const fanControlData = dev.getData('climateControl', 'fanControl') || dev.getData('fanControl') || {};
    const specialModesData = dev.getData('climateControl', 'specialModes') || dev.getData('specialModes') || {};

    const mpSummary = (desc.managementPoints || []).map(mp => ({
      id: mp.embeddedId,
      type: mp.managementPointType,
      modelInfo: mp.modelInfo ? mp.modelInfo.value : undefined,
      softwareVersion: mp.softwareVersion ? mp.softwareVersion.value : undefined
    }));

    this.log(`[HARDWARE FINGERPRINT] ${name} (${id.slice(0, 8)}):`, {
      type: desc.type,
      deviceModel: desc.deviceModel,
      mps: mpSummary,
      sensors: Object.keys(sensoryData),
      fanControl: Object.keys(fanControlData),
      specialModes: Object.keys(specialModesData),
      hasPowerful: dev.getData('climateControl', 'powerfulMode') !== null,
      hasEcono: dev.getData('climateControl', 'econoMode') !== null,
      hasStreamer: dev.getData('climateControl', 'streamerMode') !== null,
    });

    const icon = this._extractModelIcon(dev, name);

    // Base Homey system capabilities supported by all Daikin Cloud AC units
    const capabilities = [
      'onoff',
      'target_temperature',
      'thermostat_mode',
      'measure_temperature',
      'fan_mode'
    ];

    // 1. Conditionally add outdoor temperature sensor
    for (const [k, v] of Object.entries(sensoryData)) {
      if (k.toLowerCase().includes('outdoortemperature')) {
        const val = typeof v === 'object' && v !== null && 'value' in v ? v.value : v;
        if (val !== undefined && val !== null && !isNaN(parseFloat(val))) {
          this.log(`Cloud device ${name} (${id}) supports outdoor temperature sensor (${val}°C).`);
          capabilities.push('measure_temperature.outdoor');
          break;
        }
      }
    }

    // 2. Conditionally add indoor humidity sensor
    for (const [k, v] of Object.entries(sensoryData)) {
      if (k.toLowerCase().includes('humidity')) {
        const val = typeof v === 'object' && v !== null && 'value' in v ? v.value : v;
        if (val !== undefined && val !== null && !isNaN(parseFloat(val))) {
          this.log(`Cloud device ${name} (${id}) supports indoor humidity sensor (${val}%). Adding measure_humidity.`);
          capabilities.push('measure_humidity');
          break;
        }
      }
    }

    // 3. Conditionally add swing_mode capability
    let hasSwing = false;
    for (const [k, v] of Object.entries(fanControlData)) {
      if (k.toLowerCase().includes('fandirection') || k.toLowerCase().includes('swing')) {
        hasSwing = true;
        break;
      }
    }
    if (hasSwing) {
      this.log(`Cloud device ${name} (${id}) supports swing_mode.`);
      capabilities.push('swing_mode');
    }

    // 4. Conditionally add special modes (Powerful, Econo, Streamer)
    // All Daikin residential split systems (dx23 Perfera/Stylish, dx4 Floor) support Powerful, Econo, and Streamer modes
    const isResidentialSplit = desc.deviceModel === 'dx23' || desc.deviceModel === 'dx4' || desc.type === 'dx23' || desc.type === 'dx4';

    const hasPowerful = dev.getData('climateControl', 'powerfulMode') !== null
      || dev.getData('climateControl', 'isPowerfulModeActive') !== null
      || isResidentialSplit;

    if (hasPowerful) {
      this.log(`Cloud device ${name} (${id}) supports Powerful mode (daikin_powerful_mode).`);
      capabilities.push('daikin_powerful_mode');
    }

    const hasEcono = dev.getData('climateControl', 'econoMode') !== null
      || combinedMetadata.includes('econo')
      || isResidentialSplit;

    if (hasEcono) {
      this.log(`Cloud device ${name} (${id}) supports Econo mode (daikin_econo_mode).`);
      capabilities.push('daikin_econo_mode');
    }

    const hasStreamer = dev.getData('climateControl', 'streamerMode') !== null
      || combinedMetadata.includes('streamer')
      || isResidentialSplit;

    if (hasStreamer) {
      this.log(`Cloud device ${name} (${id}) supports Streamer mode (daikin_streamer_mode).`);
      capabilities.push('daikin_streamer_mode');
    }

    // 5. Conditionally add energy metering (meter_power)
    const energyData = dev.getData('climateControl', 'consumptionData')
      || dev.getData('climateControl', 'consumption')
      || dev.getData('consumption')
      || {};
    if (Object.keys(energyData).length > 0) {
      this.log(`Cloud device ${name} (${id}) supports energy metering (meter_power).`);
      capabilities.push('meter_power');
    }

    this.log(`Probed Cloud device ${name} (${id}). Icon: ${icon}. Discovered capabilities:`, capabilities);

    return {
      name: name,
      data: {
        id: `daikin_cloud_${id}`
      },
      icon: icon,
      capabilities: capabilities,
      settings: {
        device_id: id,
        polling_interval: 15
      }
    };
  }

  /**
   * Extracts the user-configured or model name of a Daikin Cloud device from Onecta metadata.
   *
   * @private
   * @param {object} dev - DaikinCloudDevice instance.
   * @returns {string} The resolved human-readable device name.
   * @example
   * const name = this._extractDeviceName(dev);
   */
  _extractDeviceName(dev) {
    const id = dev.getId();
    const desc = dev.getDescription() || {};

    // 1. Try climateControl management point name
    const ccName = dev.getData('climateControl', 'name');
    const ccNameVal = typeof ccName === 'object' && ccName !== null && 'value' in ccName ? ccName.value : ccName;
    if (typeof ccNameVal === 'string' && ccNameVal.trim().length > 0) {
      return ccNameVal.trim();
    }

    // 2. Try gateway management point name
    const gwName = dev.getData('gateway', 'name');
    const gwNameVal = typeof gwName === 'object' && gwName !== null && 'value' in gwName ? gwName.value : gwName;
    if (typeof gwNameVal === 'string' && gwNameVal.trim().length > 0) {
      return gwNameVal.trim();
    }

    // 3. Search across all management points for a name datapoint
    if (Array.isArray(desc.managementPoints)) {
      for (const mp of desc.managementPoints) {
        if (mp && mp.name) {
          const val = typeof mp.name === 'object' && mp.name !== null && 'value' in mp.name ? mp.name.value : mp.name;
          if (typeof val === 'string' && val.trim().length > 0) {
            return val.trim();
          }
        }
      }
    }

    // 4. Try root desc.name or desc.unitName
    if (typeof desc.name === 'string' && desc.name.trim().length > 0) {
      return desc.name.trim();
    }
    if (typeof desc.unitName === 'string' && desc.unitName.trim().length > 0) {
      return desc.unitName.trim();
    }

    // 5. Try model name
    const modelName = this._extractModelString(dev);
    if (modelName) {
      return `Daikin ${modelName} (${id.slice(0, 8)})`;
    }

    return `Daikin Cloud AC (${id.slice(0, 8)})`;
  }

  /**
   * Extracts model descriptor string from Daikin Cloud device metadata.
   *
   * @private
   * @param {object} dev - DaikinCloudDevice instance.
   * @returns {string|null} The resolved model descriptor string or null.
   * @example
   * const model = this._extractModelString(dev);
   */
  _extractModelString(dev) {
    const desc = dev.getDescription() || {};
    const ccModel = dev.getData('climateControl', 'modelInfo');
    if (ccModel) {
      const val = typeof ccModel === 'object' && ccModel !== null && 'value' in ccModel ? ccModel.value : ccModel;
      if (typeof val === 'string' && val.trim().length > 0) {
        return val.trim();
      }
      if (typeof val === 'object' && val !== null && val.modelName) {
        return String(val.modelName).trim();
      }
    }

    const gwModel = dev.getData('gateway', 'modelInfo');
    if (gwModel) {
      const val = typeof gwModel === 'object' && gwModel !== null && 'value' in gwModel ? gwModel.value : gwModel;
      if (typeof val === 'string' && val.trim().length > 0) {
        return val.trim();
      }
      if (typeof val === 'object' && val !== null && val.modelName) {
        return String(val.modelName).trim();
      }
    }

    if (desc.modelInfo && typeof desc.modelInfo === 'object' && desc.modelInfo.modelName) {
      return String(desc.modelInfo.modelName).trim();
    }

    return null;
  }

  /**
   * Determines the appropriate device icon based on whether the unit is a floor model or wall model.
   *
   * @private
   * @param {object} dev - DaikinCloudDevice instance.
   * @param {string} [name=''] - Friendly name of the device.
   * @returns {string} Relative icon filename ('/floor.svg' or '/wall.svg').
   * @example
   * const iconPath = this._extractModelIcon(dev, 'Daikin Sala Giochi');
   */
  _extractModelIcon(dev, name = '') {
    const desc = dev.getDescription() || {};
    const fullData = dev.getData() || {};
    const modelStr = this._extractModelString(dev) || '';

    const deviceModel = String(desc.deviceModel || desc.type || '').toLowerCase();
    const combinedMetadata = `${name} ${modelStr} ${JSON.stringify(desc)} ${JSON.stringify(fullData)}`.toLowerCase();

    // Floor / Pavimento (Daikin Onecta Cloud deviceModel: 'dx4' / BRP069C4x series or keywords)
    if (
      deviceModel === 'dx4'
      || combinedMetadata.includes('fvxm')
      || combinedMetadata.includes('cvxm')
      || combinedMetadata.includes('avxm')
      || combinedMetadata.includes('vxm')
      || combinedMetadata.includes('floor')
      || combinedMetadata.includes('pavimento')
    ) {
      return '/floor.svg';
    }

    // Default: Wall Split / Parete
    return '/wall.svg';
  }

}

module.exports = DaikinCloudDriver;
