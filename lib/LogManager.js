'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Key in Homey ManagerSettings for persisting the debug logging state.
 * @type {string}
 */
const SETTING_DEBUG_LOGGING = 'daikin_debug_logging';

/**
 * Maximum size per log file before rotation (2 MB).
 * @type {number}
 */
const MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024;

/**
 * Maximum number of rotated log files to retain (active + 2 rotated backups).
 * @type {number}
 */
const MAX_LOG_FILES = 3;

/**
 * Maximum in-memory log buffer queue size to prevent heap exhaustion.
 * @type {number}
 */
const MAX_QUEUE_SIZE = 2000;

/**
 * Base log filename.
 * @type {string}
 */
const BASE_LOG_FILENAME = 'daikin_debug.log';

/**
 * Manages persistent file logging in /userdata, debug configuration,
 * and automatic multi-file rotation with file listing and retrieval.
 */
class LogManager {

  /**
   * Constructs an instance of LogManager.
   *
   * @public
   * @param {object} app - The Homey App instance.
   * @example
   * const logManager = new LogManager(this);
   */
  constructor(app) {
    /**
     * @private
     * @type {object}
     */
    this._app = app;

    /**
     * @private
     * @type {boolean}
     */
    this._isDebugEnabled = false;

    /**
     * @private
     * @type {string}
     */
    this._logDirectory = this._resolveLogDirectory();

    /**
     * @private
     * @type {boolean}
     */
    this._isWriting = false;

    /**
     * @private
     * @type {Array<string>}
     */
    this._writeQueue = [];
  }

  /**
   * Initializes the LogManager by loading the persisted debug setting
   * and ensuring the /userdata log storage directory exists.
   *
   * @public
   * @async
   * @returns {Promise<void>} Resolves when initialization is complete.
   * @example
   * await logManager.init();
   */
  async init() {
    try {
      this._ensureLogDirectory();
      const savedSetting = this._app.homey.settings.get(SETTING_DEBUG_LOGGING);
      this._isDebugEnabled = Boolean(savedSetting);

      this._app.log(`[LogManager:init] Target log directory: ${this._logDirectory}`);
      this._app.log(`[LogManager:init] Debug logging is currently ${this._isDebugEnabled ? 'ENABLED' : 'DISABLED'}`);
    } catch (error) {
      this._app.error('[LogManager:init] Failed to initialize LogManager:', error.message || error);
    }
  }

  /**
   * Checks whether debug logging is currently enabled.
   *
   * @public
   * @returns {boolean} True if debug logging is enabled, false otherwise.
   * @example
   * if (logManager.isDebugEnabled()) { ... }
   */
  isDebugEnabled() {
    return this._isDebugEnabled;
  }

  /**
   * Updates the debug logging state in memory and persists it to Homey settings.
   *
   * @public
   * @async
   * @param {boolean} enabled - The desired debug logging state.
   * @returns {Promise<boolean>} True if updated successfully.
   * @example
   * await logManager.setDebugEnabled(true);
   */
  async setDebugEnabled(enabled) {
    this._isDebugEnabled = Boolean(enabled);
    this._app.homey.settings.set(SETTING_DEBUG_LOGGING, this._isDebugEnabled);
    this._app.log(`[LogManager:setDebugEnabled] Debug logging state changed to: ${this._isDebugEnabled}`);

    if (this._isDebugEnabled) {
      this.writeLog('INFO', 'LogManager:setDebugEnabled', 'Debug logging has been enabled by user.');
    }

    return this._isDebugEnabled;
  }

  /**
   * Writes a formatted and sanitized entry to the persistent log file if debug is enabled.
   *
   * @public
   * @param {string} level - Log level ('INFO', 'DEBUG', 'WARN', 'ERROR').
   * @param {string} tag - Context identifier, e.g. 'DaikinAC:getControlInfo'.
   * @param {string|object} message - The message or object to log.
   * @returns {void}
   * @example
   * logManager.writeLog('DEBUG', 'DaikinAC:doGet', 'Call GET /aircon/get_control_info');
   */
  writeLog(level, tag, message) {
    if (!this._isDebugEnabled && level === 'DEBUG') {
      return;
    }

    if (message === null || message === undefined) {
      return;
    }

    let textContent = typeof message === 'object' ? JSON.stringify(message) : String(message);
    if (!textContent || textContent === 'null' || textContent === 'undefined') {
      return;
    }

    const timestamp = new Date().toISOString();
    textContent = this._sanitize(textContent);

    const logLine = `[${timestamp}] [${level.toUpperCase()}] [${tag}] ${textContent}\n`;

    if (this._isDebugEnabled) {
      this._enqueueWrite(logLine);
    }
  }

  /**
   * Lists all existing diagnostic log files with metadata (name, size, modified date).
   *
   * @public
   * @async
   * @returns {Promise<Array<{ name: string, size: number, sizeFormatted: string, modified: string, isCurrent: boolean }>>} Array of file descriptors.
   * @example
   * const files = await logManager.listLogFiles();
   */
  async listLogFiles() {
    try {
      this._ensureLogDirectory();
      const files = [];

      for (let i = 0; i < MAX_LOG_FILES; i++) {
        const filePath = this._getLogFilePath(i);
        const fileName = path.basename(filePath);

        if (fs.existsSync(filePath)) {
          const stats = await fs.promises.stat(filePath);
          files.push({
            name: fileName,
            size: stats.size,
            sizeFormatted: this._formatBytes(stats.size),
            modified: stats.mtime.toISOString(),
            isCurrent: i === 0
          });
        }
      }

      return files;
    } catch (error) {
      this._app.error('[LogManager:listLogFiles] Failed to list log files:', error.message || error);
      return [];
    }
  }

  /**
   * Reads and returns the content of a specific log file.
   * Validates the filename to prevent directory traversal vulnerabilities.
   *
   * @public
   * @async
   * @param {string} filename - The name of the log file to read.
   * @returns {Promise<{ name: string, content: string, size: number }>} File content object.
   * @example
   * const fileData = await logManager.getLogFileContent('daikin_debug.log');
   */
  async getLogFileContent(filename) {
    try {
      const sanitizedName = path.basename(filename || BASE_LOG_FILENAME);

      // Verify filename pattern
      if (!/^daikin_debug(\.\d+)?\.log$/.test(sanitizedName)) {
        throw new Error(`Invalid log filename requested: ${sanitizedName}`);
      }

      const filePath = path.join(this._logDirectory, sanitizedName);
      if (!fs.existsSync(filePath)) {
        return { name: sanitizedName, content: '', size: 0 };
      }

      const content = await fs.promises.readFile(filePath, 'utf8');
      const stats = await fs.promises.stat(filePath);

      return {
        name: sanitizedName,
        content: content || '',
        size: stats.size
      };
    } catch (error) {
      this._app.error(`[LogManager:getLogFileContent] Error reading ${filename}:`, error.message || error);
      throw error;
    }
  }

  /**
   * Deletes a specific log file or all log files if no filename is specified.
   *
   * @public
   * @async
   * @param {string} [filename] - Specific log filename to delete.
   * @returns {Promise<boolean>} True if deletion succeeded.
   * @example
   * await logManager.deleteLogFile('daikin_debug.1.log');
   */
  async deleteLogFile(filename) {
    try {
      if (!filename || filename === 'all') {
        return this.clearLogs();
      }

      const sanitizedName = path.basename(filename);
      if (!/^daikin_debug(\.\d+)?\.log$/.test(sanitizedName)) {
        throw new Error(`Invalid log filename to delete: ${sanitizedName}`);
      }

      const filePath = path.join(this._logDirectory, sanitizedName);
      if (fs.existsSync(filePath)) {
        await fs.promises.unlink(filePath).catch(() => {});
      }

      this._app.log(`[LogManager:deleteLogFile] Deleted log file: ${sanitizedName}`);
      return true;
    } catch (error) {
      this._app.error(`[LogManager:deleteLogFile] Error deleting ${filename}:`, error.message || error);
      throw error;
    }
  }

  /**
   * Clears the in-memory write buffer.
   *
   * @public
   * @returns {void}
   * @example
   * logManager.clearWriteQueue();
   */
  clearWriteQueue() {
    this._writeQueue = [];
  }

  /**
   * Returns the absolute path of a log file by its rotation index.
   *
   * @public
   * @param {number} index - The rotation index (0 to MAX_LOG_FILES - 1).
   * @returns {string} The absolute path to the log file.
   * @example
   * const path = logManager.getLogFilePath(0);
   */
  getLogFilePath(index) {
    return this._getLogFilePath(index);
  }

  /**
   * Clears and deletes all stored log files and resets the write buffer.
   *
   * @public
   * @async
   * @returns {Promise<boolean>} True if all log files were cleared successfully.
   * @example
   * await logManager.clearLogs();
   */
  async clearLogs() {
    try {
      this._writeQueue = [];

      for (let i = 0; i < MAX_LOG_FILES; i++) {
        const filePath = this._getLogFilePath(i);
        if (fs.existsSync(filePath)) {
          await fs.promises.unlink(filePath).catch(() => {});
        }
      }

      this._app.log('[LogManager:clearLogs] All diagnostic log files cleared successfully.');
      return true;
    } catch (error) {
      this._app.error('[LogManager:clearLogs] Failed to clear log files:', error.message || error);
      throw error;
    }
  }

  /**
   * Resolves the persistent log directory path on Homey filesystem.
   * On Homey Pro and production runtime, /userdata is the official persistent writable folder.
   *
   * @private
   * @returns {string} The resolved absolute directory path.
   */
  _resolveLogDirectory() {
    // Official Homey writable folder on Homey Pro runtime
    if (fs.existsSync('/userdata')) {
      return '/userdata';
    }
    if (this._app.homey && this._app.homey.dir) {
      return path.join(this._app.homey.dir, 'userdata');
    }
    return path.join(process.cwd(), 'userdata');
  }

  /**
   * Ensures the log directory exists on the filesystem.
   *
   * @private
   * @returns {void}
   */
  _ensureLogDirectory() {
    if (!fs.existsSync(this._logDirectory)) {
      try {
        fs.mkdirSync(this._logDirectory, { recursive: true });
      } catch (err) {
        // May already exist in container
      }
    }
  }

  /**
   * Computes the file path for a given rotation index.
   * Index 0 is the active file ('daikin_debug.log'), Index 1 is 'daikin_debug.1.log', etc.
   *
   * @private
   * @param {number} index - The rotation index (0 to MAX_LOG_FILES - 1).
   * @returns {string} The absolute path to the log file.
   */
  _getLogFilePath(index) {
    if (index === 0) {
      return path.join(this._logDirectory, BASE_LOG_FILENAME);
    }
    return path.join(this._logDirectory, `daikin_debug.${index}.log`);
  }

  /**
   * Formats byte size into human-readable representation.
   *
   * @private
   * @param {number} bytes - Number of bytes.
   * @returns {string} Formatted string, e.g. "124.5 KB".
   */
  _formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }

  /**
   * Adds a log line to the internal write queue and triggers non-blocking processing loop.
   * Caps the queue length to prevent unbounded memory growth.
   *
   * @private
   * @param {string} line - The log line to write.
   * @returns {void}
   */
  _enqueueWrite(line) {
    this._writeQueue.push(line);

    // Prevent memory heap exhaustion if I/O is blocked
    if (this._writeQueue.length > MAX_QUEUE_SIZE) {
      this._writeQueue.splice(0, this._writeQueue.length - MAX_QUEUE_SIZE);
    }

    this._scheduleProcessing();
  }

  /**
   * Schedules asynchronous processing of the log queue on the next event loop tick.
   *
   * @private
   * @returns {void}
   */
  _scheduleProcessing() {
    if (this._isWriting) {
      return;
    }

    this._isWriting = true;

    setImmediate(async () => {
      try {
        await this._processWriteQueue();
      } catch (err) {
        this._app.error('[LogManager:_scheduleProcessing] Error writing log batch:', err.message || err);
      } finally {
        this._isWriting = false;
        if (this._writeQueue.length > 0) {
          this._scheduleProcessing();
        }
      }
    });
  }

  /**
   * Asynchronously drains the write queue in batches, rotating log files if max size is exceeded.
   *
   * @private
   * @async
   * @returns {Promise<void>}
   */
  async _processWriteQueue() {
    if (this._writeQueue.length === 0) {
      return;
    }

    this._ensureLogDirectory();
    const activeFilePath = this._getLogFilePath(0);

    while (this._writeQueue.length > 0) {
      // Check current file size before writing
      await this._checkAndRotateFile(activeFilePath);

      // Write up to 100 lines per batch
      const batch = this._writeQueue.splice(0, 100).join('');
      await fs.promises.appendFile(activeFilePath, batch, 'utf8');

      // Check size post-write
      await this._checkAndRotateFile(activeFilePath);
    }
  }

  /**
   * Checks whether the active log file exceeds MAX_FILE_SIZE_BYTES and rotates files accordingly.
   * Rotation shifts files: file (active) -> file.1 -> file.2. The oldest file (file.3+) is removed.
   *
   * @private
   * @async
   * @param {string} activeFilePath - Path to the active log file.
   * @returns {Promise<void>}
   */
  async _checkAndRotateFile(activeFilePath) {
    try {
      if (!fs.existsSync(activeFilePath)) {
        return;
      }

      const stats = await fs.promises.stat(activeFilePath).catch(() => null);
      if (!stats || stats.size < MAX_FILE_SIZE_BYTES) {
        return;
      }

      // Delete oldest backup (e.g. index 2 for MAX_LOG_FILES = 3)
      const oldestIndex = MAX_LOG_FILES - 1;
      const oldestPath = this._getLogFilePath(oldestIndex);
      if (fs.existsSync(oldestPath)) {
        await fs.promises.unlink(oldestPath).catch(() => {});
      }

      // Shift existing backups (e.g. 1 -> 2)
      for (let i = oldestIndex - 1; i >= 1; i--) {
        const currentPath = this._getLogFilePath(i);
        const nextPath = this._getLogFilePath(i + 1);
        if (fs.existsSync(currentPath)) {
          if (fs.existsSync(nextPath)) {
            await fs.promises.unlink(nextPath).catch(() => {});
          }
          await fs.promises.rename(currentPath, nextPath).catch(() => {});
        }
      }

      // Rename active file (0) to first backup (1)
      const firstBackupPath = this._getLogFilePath(1);
      if (fs.existsSync(firstBackupPath)) {
        await fs.promises.unlink(firstBackupPath).catch(() => {});
      }
      await fs.promises.rename(activeFilePath, firstBackupPath).catch(() => {});
    } catch (error) {
      // Silent error catching during rotation to avoid recursion
    }
  }

  /**
   * Sanitizes sensitive information (tokens, secrets, passwords, PII) from log strings.
   * Uses bounded regexes with word boundaries to guarantee fast execution and zero backtracking.
   *
   * @private
   * @param {string} text - Raw string to sanitize.
   * @returns {string} Sanitized string.
   */
  _sanitize(text) {
    if (!text || typeof text !== 'string') {
      return text;
    }

    return text
      // Mask Bearer authorization headers
      .replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+/gi, 'Bearer ***MASKED***')
      // Mask sensitive key-value pairs (JSON, query params, key=val, key="val", key: "val")
      .replace(/\b(password|client_secret|client_id|access_token|refresh_token|id_token|code)(["']?\s*[:=]\s*["']?)([^"'\s&,;]{1,500})(["']?)/gi, '$1$2***MASKED***$4')
      // Mask email addresses
      .replace(/\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,10}\b/gi, '***@***.***');
  }

}

module.exports = LogManager;
