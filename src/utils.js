import { format, subDays, isValid, parse } from 'date-fns';
import fs from 'fs-extra';
import path from 'path';
import { createObjectCsvWriter } from 'csv-writer';
import { config, getOutputPath } from './config.js';
import logger from './logger.js';

/**
 * Date utility functions
 */
export const DateUtils = {
  /**
   * Get date range for the last N days
   * @param {number} days - Number of days to go back
   * @returns {Object} Object with startDate and endDate
   */
  getLastNDays(days = config.dateRange.defaultDays) {
    const endDate = new Date();
    const startDate = subDays(endDate, days);
    
    return {
      startDate,
      endDate,
      formatted: {
        startDate: format(startDate, config.dateRange.format),
        endDate: format(endDate, config.dateRange.format),
      },
    };
  },

  /**
   * Parse date string to Date object
   * @param {string} dateString - Date string to parse
   * @param {string} formatString - Format of the input date string
   * @returns {Date|null} Parsed date or null if invalid
   */
  parseDate(dateString, formatString = config.dateRange.format) {
    try {
      const parsed = parse(dateString, formatString, new Date());
      return isValid(parsed) ? parsed : null;
    } catch (error) {
      logger.error('Date parsing failed', { dateString, formatString, error: error.message });
      return null;
    }
  },

  /**
   * Format date for display
   * @param {Date} date - Date to format
   * @param {string} formatString - Format string
   * @returns {string} Formatted date string
   */
  formatDate(date, formatString = config.dateRange.format) {
    try {
      return format(date, formatString);
    } catch (error) {
      logger.error('Date formatting failed', { date, formatString, error: error.message });
      return date.toISOString().split('T')[0]; // Fallback to ISO date
    }
  },

  /**
   * Validate date range
   * @param {Date} startDate - Start date
   * @param {Date} endDate - End date
   * @returns {boolean} True if valid range
   */
  isValidRange(startDate, endDate) {
    return isValid(startDate) && isValid(endDate) && startDate <= endDate;
  },
};

/**
 * File utility functions
 */
export const FileUtils = {
  /**
   * Ensure directory exists
   * @param {string} dirPath - Directory path
   */
  async ensureDir(dirPath) {
    try {
      await fs.ensureDir(dirPath);
      logger.debug('Directory ensured', { dirPath });
    } catch (error) {
      logger.error('Failed to ensure directory', { dirPath, error: error.message });
      throw error;
    }
  },

  /**
   * Generate filename for export
   * @param {string} source - Data source (priorities, surveys)
   * @param {Object} dateRange - Date range object
   * @param {string} extension - File extension
   * @returns {string} Generated filename
   */
  generateFilename(source, dateRange, extension = config.export.format) {
    const timestamp = format(new Date(), 'yyyyMMdd_HHmmss');
    const startDate = format(dateRange.startDate, 'yyyyMMdd');
    const endDate = format(dateRange.endDate, 'yyyyMMdd');
    
    return `${source}_${startDate}_${endDate}_${timestamp}.${extension}`;
  },

  /**
   * Get full file path for export
   * @param {string} filename - Filename
   * @param {string} subDir - Subdirectory (optional)
   * @returns {string} Full file path
   */
  getExportPath(filename, subDir = '') {
    const outputDir = getOutputPath(subDir);
    return path.join(outputDir, filename);
  },

  /**
   * Save data to CSV file
   * @param {Array} data - Array of objects to save
   * @param {string} filePath - Full file path
   * @param {Array} headers - CSV headers (optional)
   */
  async saveToCsv(data, filePath, headers = null) {
    try {
      await this.ensureDir(path.dirname(filePath));
      
      if (!data || data.length === 0) {
        throw new Error('No data to save');
      }

      // Auto-generate headers from first object if not provided
      const csvHeaders = headers || Object.keys(data[0]).map(key => ({
        id: key,
        title: key.charAt(0).toUpperCase() + key.slice(1).replace(/([A-Z])/g, ' $1'),
      }));

      const csvWriter = createObjectCsvWriter({
        path: filePath,
        header: csvHeaders,
      });

      await csvWriter.writeRecords(data);
      logger.logSuccess('Data saved to CSV', { filePath, recordCount: data.length });
      
      return {
        success: true,
        filePath,
        recordCount: data.length,
      };
    } catch (error) {
      logger.logError('Failed to save CSV', error, { filePath });
      throw error;
    }
  },

  /**
   * Save data to JSON file
   * @param {any} data - Data to save
   * @param {string} filePath - Full file path
   */
  async saveToJson(data, filePath) {
    try {
      await this.ensureDir(path.dirname(filePath));
      await fs.writeJson(filePath, data, { spaces: 2 });
      
      const recordCount = Array.isArray(data) ? data.length : 1;
      logger.logSuccess('Data saved to JSON', { filePath, recordCount });
      
      return {
        success: true,
        filePath,
        recordCount,
      };
    } catch (error) {
      logger.logError('Failed to save JSON', error, { filePath });
      throw error;
    }
  },

  /**
   * Save metadata for export
   * @param {Object} metadata - Metadata object
   * @param {string} exportFilePath - Path to the main export file
   */
  async saveMetadata(metadata, exportFilePath) {
    if (!config.export.includeMetadata) {
      return;
    }

    try {
      const metadataPath = exportFilePath.replace(/\.[^.]+$/, '.meta.json');
      const fullMetadata = {
        ...metadata,
        exportedAt: new Date().toISOString(),
        exportFilePath,
        version: '1.0.0',
      };

      await this.saveToJson(fullMetadata, metadataPath);
      return metadataPath;
    } catch (error) {
      logger.error('Failed to save metadata', { error: error.message, exportFilePath });
      // Don't throw - metadata is optional
    }
  },

  /**
   * Check if file exists
   * @param {string} filePath - File path to check
   * @returns {boolean} True if file exists
   */
  async fileExists(filePath) {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  },

  /**
   * Get file stats
   * @param {string} filePath - File path
   * @returns {Object|null} File stats or null if file doesn't exist
   */
  async getFileStats(filePath) {
    try {
      return await fs.stat(filePath);
    } catch {
      return null;
    }
  },
};

/**
 * Retry utility with exponential backoff
 */
export const RetryUtils = {
  /**
   * Execute function with retry logic
   * @param {Function} fn - Function to execute
   * @param {Object} options - Retry options
   * @returns {any} Function result
   */
  async withRetry(fn, options = {}) {
    const {
      maxAttempts = config.app.maxRetries,
      delay = config.app.retryDelay,
      backoffFactor = 2,
      onRetry = null,
    } = options;

    let lastError;
    
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;
        
        if (attempt === maxAttempts) {
          break;
        }

        const retryDelay = delay * Math.pow(backoffFactor, attempt - 1);
        
        if (onRetry) {
          onRetry(attempt, maxAttempts, error);
        } else {
          logger.logRetry(attempt, maxAttempts, fn.name || 'anonymous function', error);
        }

        await this.sleep(retryDelay);
      }
    }

    throw lastError;
  },

  /**
   * Sleep for specified milliseconds
   * @param {number} ms - Milliseconds to sleep
   */
  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  },
};

/**
 * Validation utilities
 */
export const ValidationUtils = {
  /**
   * Validate extracted data
   * @param {Array} data - Data to validate
   * @param {Object} expectedSchema - Expected data schema
   * @returns {Object} Validation result
   */
  validateData(data, expectedSchema = {}) {
    const result = {
      isValid: true,
      errors: [],
      warnings: [],
      recordCount: 0,
    };

    if (!Array.isArray(data)) {
      result.isValid = false;
      result.errors.push('Data is not an array');
      return result;
    }

    result.recordCount = data.length;

    if (data.length === 0) {
      result.warnings.push('No data records found');
      return result;
    }

    // Check for consistent structure
    const firstRowKeys = Object.keys(data[0]);
    const inconsistentRows = data.filter((row, index) => {
      const rowKeys = Object.keys(row);
      return rowKeys.length !== firstRowKeys.length || 
             !rowKeys.every(key => firstRowKeys.includes(key));
    });

    if (inconsistentRows.length > 0) {
      result.warnings.push(`${inconsistentRows.length} rows have inconsistent structure`);
    }

    // Check for empty values
    const emptyValueCount = data.reduce((count, row) => {
      return count + Object.values(row).filter(value => 
        value === null || value === undefined || value === ''
      ).length;
    }, 0);

    if (emptyValueCount > 0) {
      result.warnings.push(`${emptyValueCount} empty values found`);
    }

    return result;
  },

  /**
   * Validate date range for Plain.app
   * @param {Object} dateRange - Date range object
   * @returns {Object} Validation result
   */
  validateDateRange(dateRange) {
    const result = {
      isValid: true,
      errors: [],
    };

    if (!dateRange.startDate || !dateRange.endDate) {
      result.isValid = false;
      result.errors.push('Start date and end date are required');
      return result;
    }

    if (!DateUtils.isValidRange(dateRange.startDate, dateRange.endDate)) {
      result.isValid = false;
      result.errors.push('Invalid date range: start date must be before or equal to end date');
    }

    // Check if date range is too far in the past (Plain.app might have limits)
    const maxDaysBack = 365; // Assume 1 year limit
    const daysDiff = Math.ceil((new Date() - dateRange.startDate) / (1000 * 60 * 60 * 24));
    
    if (daysDiff > maxDaysBack) {
      result.errors.push(`Date range too far back: ${daysDiff} days (max: ${maxDaysBack})`);
      result.isValid = false;
    }

    return result;
  },
};

/**
 * Performance monitoring utilities
 */
export const PerformanceUtils = {
  /**
   * Create a performance timer
   * @param {string} name - Timer name
   * @returns {Object} Timer object with stop method
   */
  createTimer(name) {
    const startTime = Date.now();
    
    return {
      stop() {
        const duration = Date.now() - startTime;
        logger.debug('Performance timer', { name, duration });
        return duration;
      },
      
      getDuration() {
        return Date.now() - startTime;
      },
    };
  },

  /**
   * Measure function execution time
   * @param {Function} fn - Function to measure
   * @param {string} name - Measurement name
   * @returns {any} Function result
   */
  async measure(fn, name = 'operation') {
    const timer = this.createTimer(name);
    try {
      const result = await fn();
      const duration = timer.stop();
      logger.info(`${name} completed`, { duration });
      return result;
    } catch (error) {
      const duration = timer.stop();
      logger.error(`${name} failed`, { duration, error: error.message });
      throw error;
    }
  },
};

export default {
  DateUtils,
  FileUtils,
  RetryUtils,
  ValidationUtils,
  PerformanceUtils,
};