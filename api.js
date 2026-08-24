'use strict';

const fs = require('fs');

/**
 * Prefix path for app static assets and userdata on Homey web server.
 * @type {string}
 */
const APP_PATH_PREFIX = '/app/com.dimapp.daikin';

/**
 * Maximum number of rotated backup log files (index 1 to MAX_BACKUPS).
 * @type {number}
 */
const MAX_BACKUPS = 2;

/**
 * Computes the relative file name inside /userdata for a given index.
 *
 * @private
 * @param {number} index - File index (0 for active, 1+ for backups).
 * @returns {string} File name, e.g. 'daikin_debug.log' or 'daikin_debug.1.log'.
 */
function getLogFileName(index) {
  if (index === 0) {
    return 'daikin_debug.log';
  }
  return `daikin_debug.${index}.log`;
}

/**
 * Formats byte size into human-readable representation.
 *
 * @private
 * @param {number} bytes - Size in bytes.
 * @returns {string} Formatted size string.
 */
function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

/**
 * Web API handlers for the Daikin Homey App.
 * Provides endpoints for inspecting diagnostic log file status, generating download URLs,
 * and deleting individual or all log files.
 */
module.exports = {

  /**
   * Checks if log files exist and returns metadata for all files (main + backups).
   * GET /api/app/com.dimapp.daikin/log/status
   *
   * @public
   * @async
   * @param {object} context - API execution context provided by Homey SDK v3.
   * @param {object} context.homey - Homey app instance context.
   * @returns {Promise<object>} Status object with files array and total sizes.
   * @example
   * Homey.api('GET', '/log/status', (err, result) => { ... });
   */
  async getLogStatus({ homey }) {
    try {
      const logManager = homey.app.getLogManager();
      const files = [];
      let totalSize = 0;

      for (let i = 0; i <= MAX_BACKUPS; i++) {
        const filePath = logManager.getLogFilePath(i);
        if (fs.existsSync(filePath)) {
          const stats = fs.statSync(filePath);
          files.push({
            index: i,
            name: getLogFileName(i),
            path: filePath,
            size: stats.size,
            sizeFormatted: formatBytes(stats.size),
            modified: stats.mtime.toISOString(),
            isCurrent: i === 0
          });
          totalSize += stats.size;
        }
      }

      if (files.length === 0) {
        return {
          exists: false,
          debugEnabled: logManager.isDebugEnabled()
        };
      }

      return {
        exists: true,
        files: files,
        totalSize: totalSize,
        totalSizeFormatted: formatBytes(totalSize),
        debugEnabled: logManager.isDebugEnabled()
      };
    } catch (error) {
      if (homey.app && typeof homey.app.error === 'function') {
        homey.app.error('[API:getLogStatus] Error:', error.message || error);
      }
      return { exists: false, error: error.message || error };
    }
  },

  /**
   * Generates a direct HTTP download URL for a specific log file index.
   * GET /api/app/com.dimapp.daikin/log/download/:index
   *
   * @public
   * @async
   * @param {object} context - API execution context provided by Homey SDK v3.
   * @param {object} context.homey - Homey app instance context.
   * @param {object} context.params - Route parameters containing file index.
   * @returns {Promise<string>} Direct download URL string.
   * @example
   * Homey.api('GET', '/log/download/0', (err, url) => { ... });
   */
  async getLogDownloadFile({ homey, params }) {
    try {
      const index = parseInt(params.index, 10);
      if (isNaN(index) || index < 0 || index > MAX_BACKUPS) {
        throw new Error('Invalid file index');
      }

      const logManager = homey.app.getLogManager();
      const filePath = logManager.getLogFilePath(index);
      const fileName = getLogFileName(index);

      if (!fs.existsSync(filePath)) {
        throw new Error(`Log file not found: ${fileName}`);
      }

      // Get Homey's local IP address
      const localAddress = await homey.cloud.getLocalAddress();

      // Build the download URL and return it directly as string
      // Homey serves /userdata at /app/<app-id>/userdata/<filename> on HTTP port
      const downloadUrl = `http://${localAddress}${APP_PATH_PREFIX}/userdata/${fileName}`;

      if (homey.app && typeof homey.app.log === 'function') {
        homey.app.log(`[API:getLogDownloadFile] Generated download URL for ${fileName}: ${downloadUrl}`);
      }
      return downloadUrl;
    } catch (error) {
      if (homey.app && typeof homey.app.error === 'function') {
        homey.app.error('[API:getLogDownloadFile] Error:', error.message || error);
      }
      throw error;
    }
  },

  /**
   * Deletes a specific log file by index.
   * DELETE /api/app/com.dimapp.daikin/log/:index
   *
   * @public
   * @async
   * @param {object} context - API execution context provided by Homey SDK v3.
   * @param {object} context.homey - Homey app instance context.
   * @param {object} context.params - Route parameters containing file index.
   * @returns {Promise<object>} Deletion status and deleted file name.
   * @example
   * Homey.api('DELETE', '/log/1', (err, result) => { ... });
   */
  async deleteLogFile({ homey, params }) {
    try {
      if (params && params.index === 'all') {
        return this.deleteAllLogs({ homey });
      }

      const index = parseInt(params.index, 10);
      if (isNaN(index) || index < 0 || index > MAX_BACKUPS) {
        throw new Error('Invalid file index');
      }

      const logManager = homey.app.getLogManager();
      const filePath = logManager.getLogFilePath(index);
      const fileName = getLogFileName(index);

      if (index === 0) {
        logManager.clearWriteQueue();
      }

      if (!fs.existsSync(filePath)) {
        return { success: false, error: `File not found: ${fileName}` };
      }

      fs.unlinkSync(filePath);
      if (homey.app && typeof homey.app.log === 'function') {
        homey.app.log(`[API:deleteLogFile] Deleted file: ${fileName}`);
      }
      return { success: true, deletedFile: fileName };
    } catch (error) {
      if (homey.app && typeof homey.app.error === 'function') {
        homey.app.error('[API:deleteLogFile] Error:', error.message || error);
      }
      return { success: false, error: error.message || error };
    }
  },

  /**
   * Deletes all diagnostic log files (active + all backups).
   * DELETE /api/app/com.dimapp.daikin/log/all
   *
   * @public
   * @async
   * @param {object} context - API execution context provided by Homey SDK v3.
   * @param {object} context.homey - Homey app instance context.
   * @returns {Promise<object>} Operation result object.
   * @example
   * Homey.api('DELETE', '/log/all', (err, result) => { ... });
   */
  async deleteAllLogs({ homey }) {
    try {
      const logManager = homey.app.getLogManager();
      await logManager.clearLogs();
      return { success: true };
    } catch (error) {
      if (homey.app && typeof homey.app.error === 'function') {
        homey.app.error('[API:deleteAllLogs] Error:', error.message || error);
      }
      return { success: false, error: error.message || error };
    }
  }

};
