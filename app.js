'use strict';

const Homey = require('homey');
const DaikinCloudManager = require('./lib/DaikinCloudManager');
const LogManager = require('./lib/LogManager');

/**
 * Root Application class for Daikin Homey App.
 * Manages app lifecycle, initialization, local driver coordination, Daikin Cloud integration,
 * and diagnostic logging management.
 *
 * @extends Homey.App
 */
class DaikinApp extends Homey.App {

  /**
   * Called when the app is initialized.
   *
   * @public
   * @async
   * @returns {Promise<void>} Resolves when app initialization is complete.
   * @example
   * await app.onInit();
   */
  async onInit() {
    this.log('[DaikinApp:onInit] Daikin Homey App is initializing...');

    /**
     * Diagnostic and persistent file log manager.
     * @public
     * @type {LogManager}
     */
    this.logManager = new LogManager(this);
    await this.logManager.init();

    /**
     * Centralized manager for Daikin Cloud connectivity.
     * @public
     * @type {DaikinCloudManager}
     */
    this.cloudManager = new DaikinCloudManager(this);

    // Initialize cloud manager asynchronously
    this.cloudManager.init().catch((err) => {
      this.error('[DaikinApp:onInit] Error during initial Daikin Cloud Manager setup:', err.message || err);
    });

    // Listen for debug logging setting changes
    this._registerSettingsListeners();

    this.log('[DaikinApp:onInit] Daikin Homey App has been initialized successfully.');
  }

  /**
   * Returns the DaikinCloudManager instance for cloud device operations.
   *
   * @public
   * @returns {DaikinCloudManager} The Daikin Cloud Manager instance.
   * @example
   * const cloudManager = app.getCloudManager();
   */
  getCloudManager() {
    return this.cloudManager;
  }

  /**
   * Returns the LogManager instance for diagnostic log operations.
   *
   * @public
   * @returns {LogManager} The Log Manager instance.
   * @example
   * const logManager = app.getLogManager();
   */
  getLogManager() {
    return this.logManager;
  }

  /**
   * Registers listeners on Homey ManagerSettings to react to configuration changes in real time.
   *
   * @private
   * @returns {void}
   */
  _registerSettingsListeners() {
    this.homey.settings.on('set', (key) => {
      if (key === 'daikin_debug_logging') {
        const isEnabled = Boolean(this.homey.settings.get('daikin_debug_logging'));
        this.log(`[DaikinApp:_registerSettingsListeners] Debug logging setting changed to: ${isEnabled}`);
        this.logManager.setDebugEnabled(isEnabled);
        this._notifyDriversDebugState(isEnabled);
      }
    });
  }

  /**
   * Notifies active drivers and devices when the debug logging state changes at runtime.
   *
   * @private
   * @param {boolean} isEnabled - The new debug state.
   * @returns {void}
   */
  _notifyDriversDebugState(isEnabled) {
    try {
      const localDriver = this.homey.drivers.getDriver('daikin_local');
      if (localDriver && typeof localDriver.getDevices === 'function') {
        const devices = localDriver.getDevices();
        for (const device of devices) {
          if (typeof device.updateDebugLoggingState === 'function') {
            device.updateDebugLoggingState(isEnabled);
          }
        }
      }
    } catch (error) {
      this.error('[DaikinApp:_notifyDriversDebugState] Error updating driver debug state:', error.message);
    }
  }

}

module.exports = DaikinApp;
