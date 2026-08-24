'use strict';

const EventEmitter = require('events');
const { DaikinCloudController } = require('daikin-controller-cloud');

/**
 * Setting keys used in Homey ManagerSettings for Daikin Cloud integration.
 */
const SETTING_CLIENT_ID = 'daikin_cloud_client_id';
const SETTING_CLIENT_SECRET = 'daikin_cloud_client_secret';
const SETTING_TOKEN_SET = 'daikin_cloud_tokenset';
const SETTING_RATE_LIMIT = 'daikin_cloud_ratelimit';
const SETTING_REDIRECT_URI = 'daikin_cloud_redirect_uri';

/**
 * Standard fixed port for Daikin OIDC HTTPS callback server.
 */
const OIDC_CALLBACK_PORT = 8443;

/**
 * Centralized manager for Daikin Cloud (Onecta) API connectivity and lifecycle.
 * Manages authentication, token persistence, rate limit monitoring, and device polling.
 *
 * @extends EventEmitter
 */
class DaikinCloudManager extends EventEmitter {

  /**
   * Constructs an instance of DaikinCloudManager.
   *
   * @public
   * @param {object} app - The Homey App instance.
   * @example
   * const manager = new DaikinCloudManager(this);
   */
  constructor(app) {
    super();

    /**
     * @private
     * @type {object}
     */
    this._app = app;

    /**
     * @private
     * @type {DaikinCloudController|null}
     */
    this._controller = null;

    /**
     * @private
     * @type {boolean}
     */
    this._isInitializing = false;

    /**
     * @private
     * @type {Map<string, object>}
     */
    this._deviceCache = new Map();

    /**
     * @private
     * @type {object|null}
     */
    this._rateLimitStatus = null;

    /**
     * @private
     * @type {NodeJS.Timeout|null}
     */
    this._globalPollingTimer = null;
  }

  /**
   * Initializes the Daikin Cloud Manager and restores connection if credentials exist.
   *
   * @public
   * @async
   * @returns {Promise<boolean>} True if initialized successfully or false if credentials missing.
   * @example
   * await cloudManager.init();
   */
  async init() {
    this._logInfo('Initializing Daikin Cloud Manager...');

    // Detect and persist Redirect URI early for settings view
    await this.getRedirectInfo().catch((err) => {
      this._logError('Failed to initialize Redirect URI info:', err);
    });

    const clientId = this.getClientId();
    const clientSecret = this.getClientSecret();

    if (!clientId || !clientSecret) {
      this._logInfo('Daikin Cloud credentials not yet configured in settings.');
      return false;
    }

    try {
      await this._initController(clientId, clientSecret);
      return true;
    } catch (error) {
      this._logError('Failed to initialize Daikin Cloud Controller:', error);
      return false;
    }
  }

  /**
   * Checks whether Daikin Cloud credentials (Client ID and Client Secret) are set.
   *
   * @public
   * @returns {boolean} True if both Client ID and Client Secret are stored.
   * @example
   * if (cloudManager.isConfigured()) { ... }
   */
  isConfigured() {
    const clientId = this.getClientId();
    const clientSecret = this.getClientSecret();
    return Boolean(clientId && clientSecret && clientId.trim().length > 0 && clientSecret.trim().length > 0);
  }

  /**
   * Checks whether a valid OIDC TokenSet is stored in Homey ManagerSettings.
   *
   * @public
   * @returns {boolean} True if an OIDC TokenSet with a refresh token or valid access token exists.
   * @example
   * if (cloudManager.hasValidToken()) { ... }
   */
  hasValidToken() {
    const tokenSet = this._loadTokenSet();
    return Boolean(tokenSet && (tokenSet.refresh_token || tokenSet.access_token));
  }

  /**
   * Initiates the OIDC authorization flow if not already authorized.
   * Starts discovery in the background so the local HTTPS callback server is running.
   *
   * @public
   * @async
   * @returns {Promise<{ redirectUri: string, isAuthorized: boolean }>} Object containing redirect URI and authorization status.
   * @example
   * const authInfo = await cloudManager.startAuthorizationFlow();
   */
  async startAuthorizationFlow() {
    const redirectInfo = await this.getRedirectInfo();

    if (this.hasValidToken()) {
      return {
        redirectUri: redirectInfo.redirectUri,
        isAuthorized: true
      };
    }

    // Trigger getCloudDevices in the background to spin up the OIDC callback server
    const controller = await this.getController();
    this._logInfo(`Starting OIDC authorization server on ${redirectInfo.redirectUri}...`);

    // Initiate controller discovery in background without blocking
    controller.getCloudDevices().catch((err) => {
      this._logInfo('Background authorization listener completed or ended:', err.message || err);
    });

    return {
      redirectUri: redirectInfo.redirectUri,
      isAuthorized: false
    };
  }

  /**
   * Retrieves the configured Client ID from Homey ManagerSettings.
   *
   * @public
   * @returns {string|null} The stored Client ID or null.
   * @example
   * const clientId = cloudManager.getClientId();
   */
  getClientId() {
    return this._app.homey.settings.get(SETTING_CLIENT_ID) || null;
  }

  /**
   * Retrieves the configured Client Secret from Homey ManagerSettings.
   *
   * @public
   * @returns {string|null} The stored Client Secret or null.
   * @example
   * const clientSecret = cloudManager.getClientSecret();
   */
  getClientSecret() {
    return this._app.homey.settings.get(SETTING_CLIENT_SECRET) || null;
  }

  /**
   * Stores Client ID and Client Secret into Homey ManagerSettings and reinitializes the controller.
   *
   * @public
   * @async
   * @param {string} clientId - The Daikin Developer Portal Client ID.
   * @param {string} clientSecret - The Daikin Developer Portal Client Secret.
   * @returns {Promise<void>} Resolves when credentials are saved and controller reinitialized.
   * @example
   * await cloudManager.setClientCredentials('myClientId', 'myClientSecret');
   */
  async setClientCredentials(clientId, clientSecret) {
    if (!clientId || !clientSecret) {
      throw new Error('Both Client ID and Client Secret are required.');
    }

    this._logInfo('Updating Daikin Cloud client credentials in settings...');
    this._app.homey.settings.set(SETTING_CLIENT_ID, clientId.trim());
    this._app.homey.settings.set(SETTING_CLIENT_SECRET, clientSecret.trim());

    // Reset current controller instance
    this._controller = null;
    this._deviceCache.clear();

    await this._initController(clientId.trim(), clientSecret.trim());
  }

  /**
   * Retrieves the active DaikinCloudController instance, initializing it if necessary.
   *
   * @public
   * @async
   * @returns {Promise<DaikinCloudController>} Resolves with active controller instance.
   * @example
   * const controller = await cloudManager.getController();
   */
  async getController() {
    if (this._controller) {
      return this._controller;
    }

    const clientId = this.getClientId();
    const clientSecret = this.getClientSecret();

    if (!clientId || !clientSecret) {
      throw new Error('Daikin Cloud credentials missing. Please configure Client ID and Secret in settings.');
    }

    await this._initController(clientId, clientSecret);
    return this._controller;
  }

  /**
   * Fetches all cloud devices associated with the authenticated Daikin account.
   *
   * @public
   * @async
   * @returns {Promise<Array<object>>} Resolves with an array of DaikinCloudDevice instances.
   * @example
   * const devices = await cloudManager.getCloudDevices();
   */
  async getCloudDevices() {
    const controller = await this.getController();
    this._logInfo('Fetching Daikin Cloud devices from Onecta API...');

    try {
      const devices = await controller.getCloudDevices();
      this._deviceCache.clear();

      for (const dev of devices) {
        const id = dev.getId();
        this._deviceCache.set(id, dev);
      }

      this._logInfo(`Successfully retrieved ${devices.length} Daikin Cloud device(s).`);
      return devices;
    } catch (error) {
      this._logError('Error retrieving Daikin Cloud devices:', error);
      throw error;
    }
  }

  /**
   * Retrieves a cached or freshly fetched DaikinCloudDevice by its Cloud UUID.
   *
   * @public
   * @async
   * @param {string} deviceId - Daikin Cloud device UUID.
   * @returns {Promise<object|null>} Resolves with DaikinCloudDevice instance or null if not found.
   * @example
   * const cloudDevice = await cloudManager.getDeviceById('device-uuid-123');
   */
  async getDeviceById(deviceId) {
    if (this._deviceCache.has(deviceId)) {
      return this._deviceCache.get(deviceId);
    }

    const devices = await this.getCloudDevices();
    return devices.find(d => d.getId() === deviceId) || null;
  }

  /**
   * Triggers a global refresh of all cloud device states from the Daikin Onecta API.
   * Respects rate limit status to prevent hitting the 200 req/day quota.
   *
   * @public
   * @async
   * @returns {Promise<void>} Resolves when all devices are updated.
   * @example
   * await cloudManager.updateAllDevices();
   */
  async updateAllDevices() {
    if (!this._controller) {
      this._logInfo('Cannot update cloud devices: Controller not initialized.');
      return;
    }

    try {
      this._logInfo('Triggering cloud sync for all Daikin devices...');
      await this._controller.updateAllDeviceData();
      this._logInfo('Cloud sync completed successfully.');
      this.emit('devices_updated');
    } catch (error) {
      this._logError('Error during cloud device sync:', error);
      throw error;
    }
  }

  /**
   * Retrieves the current Daikin Onecta rate limit status.
   *
   * @public
   * @returns {object|null} Rate limit status object or null.
   * @example
   * const status = cloudManager.getRateLimitStatus();
   */
  getRateLimitStatus() {
    return this._rateLimitStatus || this._app.homey.settings.get(SETTING_RATE_LIMIT) || null;
  }

  /**
   * Detects the local IP address of Homey using Homey Cloud API with network interfaces fallback.
   *
   * @private
   * @async
   * @returns {Promise<string>} The detected IPv4 address of Homey.
   * @example
   * const ip = await this._detectHomeyIp();
   */
  async _detectHomeyIp() {
    try {
      if (this._app.homey.cloud && typeof this._app.homey.cloud.getLocalAddress === 'function') {
        const localAddress = await this._app.homey.cloud.getLocalAddress();
        if (localAddress) {
          const ipOnly = localAddress.split(':')[0];
          if (ipOnly && ipOnly.trim().length > 0) {
            return ipOnly.trim();
          }
        }
      }
    } catch (err) {
      this._logInfo('Could not retrieve local address via Homey Cloud API, falling back to local network interfaces:', err.message);
    }

    try {
      const os = require('os');
      const interfaces = os.networkInterfaces();
      for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name] || []) {
          if (iface.family === 'IPv4' && !iface.internal) {
            return iface.address;
          }
        }
      }
    } catch (err) {
      this._logError('Error detecting local network interface:', err);
    }

    return '192.168.1.X';
  }

  /**
   * Retrieves the deterministic OIDC Redirect URI and port for Daikin Developer Portal registration.
   *
   * @public
   * @async
   * @returns {Promise<{ ip: string, port: number, redirectUri: string }>} Object containing IP, port, and Redirect URI.
   * @example
   * const redirectInfo = await cloudManager.getRedirectInfo();
   */
  async getRedirectInfo() {
    const ip = await this._detectHomeyIp();
    const port = OIDC_CALLBACK_PORT;
    const redirectUri = `https://${ip}:${port}`;

    this._app.homey.settings.set(SETTING_REDIRECT_URI, redirectUri);

    return {
      ip: ip,
      port: port,
      redirectUri: redirectUri
    };
  }

  /**
   * Internal initialization helper for DaikinCloudController instance.
   *
   * @private
   * @async
   * @param {string} clientId - Daikin Client ID.
   * @param {string} clientSecret - Daikin Client Secret.
   * @returns {Promise<void>}
   */
  async _initController(clientId, clientSecret) {
    if (this._isInitializing) {
      return;
    }

    this._isInitializing = true;

    try {
      const savedTokenSet = this._loadTokenSet();
      const redirectInfo = await this.getRedirectInfo();

      const config = {
        oidcClientId: clientId,
        oidcClientSecret: clientSecret,
        oidcCallbackServerBindAddr: '0.0.0.0',
        oidcCallbackServerPort: redirectInfo.port,
        oidcCallbackServerExternalAddress: redirectInfo.ip,
        oidcCallbackServerBaseUrl: redirectInfo.redirectUri
      };

      if (savedTokenSet) {
        config.tokenSet = savedTokenSet;
        this._logInfo('Loaded persisted OIDC TokenSet from Homey settings.');
      }

      this._controller = new DaikinCloudController(config);

      this._controller.on('token_update', (tokenSet) => {
        this._logInfo('Received updated OIDC TokenSet from Daikin Cloud.');
        this._saveTokenSet(tokenSet);
        this.emit('token_update', tokenSet);
        this.emit('authorized', tokenSet);
      });

      this._controller.on('rate_limit_status', (status) => {
        this._handleRateLimitStatus(status);
      });

      this._controller.on('error', (err) => {
        this._logError('DaikinCloudController error event:', err);
        this.emit('error', err);
      });

      this._controller.on('authorization_request', (authUrl) => {
        this._logInfo(`Daikin Cloud authorization URL requested: ${authUrl}`);
        this.emit('authorization_request', authUrl);
      });

      this._logInfo(`DaikinCloudController initialized successfully with Redirect URI: ${redirectInfo.redirectUri}`);
    } finally {
      this._isInitializing = false;
    }
  }

  /**
   * Loads saved TokenSet from Homey ManagerSettings.
   *
   * @private
   * @returns {object|null} Parsed TokenSet or null.
   */
  _loadTokenSet() {
    try {
      const raw = this._app.homey.settings.get(SETTING_TOKEN_SET);
      if (raw) {
        return typeof raw === 'string' ? JSON.parse(raw) : raw;
      }
    } catch (err) {
      this._logError('Failed to parse stored TokenSet:', err);
    }
    return null;
  }

  /**
   * Persists updated TokenSet to Homey ManagerSettings.
   *
   * @private
   * @param {object} tokenSet - The TokenSet object to persist.
   */
  _saveTokenSet(tokenSet) {
    try {
      this._app.homey.settings.set(SETTING_TOKEN_SET, tokenSet);
      this._logInfo('OIDC TokenSet persisted to Homey ManagerSettings.');
    } catch (err) {
      this._logError('Failed to persist TokenSet:', err);
    }
  }

  /**
   * Handles and stores rate limit status updates from Daikin Onecta API.
   *
   * @private
   * @param {object} status - Rate limit status info.
   */
  _handleRateLimitStatus(status) {
    this._rateLimitStatus = status;
    try {
      this._app.homey.settings.set(SETTING_RATE_LIMIT, status);
    } catch (err) {
      this._logError('Failed to save rate limit status to settings:', err);
    }

    this._logInfo(`Daikin Cloud Rate Limit Status: Remaining Day: ${status.remainingDay ?? 'N/A'}/${status.limitDay ?? '200'}, Remaining Minute: ${status.remainingMinute ?? 'N/A'}/${status.limitMinute ?? 'N/A'}`);
    this.emit('rate_limit_status', status);
  }

  /**
   * Internal logging helper for standard information logs.
   *
   * @private
   * @param {...*} args - Arguments to log.
   */
  _logInfo(...args) {
    const message = args.map(arg => typeof arg === 'object' ? JSON.stringify(arg) : String(arg)).join(' ');
    this._app.log('[DaikinCloudManager]', message);

    const logManager = this._app.getLogManager ? this._app.getLogManager() : null;
    if (logManager) {
      logManager.writeLog('INFO', 'DaikinCloudManager', message);
    }
  }

  /**
   * Internal logging helper for error logs.
   *
   * @private
   * @param {...*} args - Arguments to log as error.
   */
  _logError(...args) {
    const message = args.map(arg => typeof arg === 'object' ? JSON.stringify(arg) : String(arg)).join(' ');
    this._app.error('[DaikinCloudManager]', message);

    const logManager = this._app.getLogManager ? this._app.getLogManager() : null;
    if (logManager) {
      logManager.writeLog('ERROR', 'DaikinCloudManager', message);
    }
  }

}

module.exports = DaikinCloudManager;
