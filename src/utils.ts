import { format, subDays, isValid, parse } from 'date-fns';
import * as fs from 'fs-extra';
import * as path from 'path';
import { createObjectCsvWriter } from 'csv-writer';
import { config, getOutputPath } from './config.js';
import logger from './logger.js';
import type { DateRange, SaveResult } from './types.js';

// Interfaces for utility functions
interface DateRangeResult {
  startDate: Date;
  endDate: Date;
  formatted: {
    startDate: string;
    endDate: string;
  };
}

interface ValidationResult {
  isValid: boolean;
  errors: string[];
  warnings?: string[];
  recordCount?: number;
}

interface Timer {
  stop(): number;
  getDuration(): number;
}

interface RetryOptions {
  maxAttempts?: number;
  delay?: number;
  backoffFactor?: number;
  onRetry?: (attempt: number, maxAttempts: number, error: Error) => void;
}

interface CsvHeader {
  id: string;
  title: string;
}

/**
 * Date utility functions
 */
export const DateUtils = {
  /**
   * Get date range for the last N days
   */
  getLastNDays(days: number = config.dateRange.defaultDays): DateRangeResult {
    const endDate = new Date();
    const startDate = subDays(endDate, days);
    
    return {
      startDate,
      endDate,
      formatted: {
        startDate: format(startDate, config.dateRange.dateFormat),
        endDate: format(endDate, config.dateRange.dateFormat),
      },
    };
  },

  /**
   * Parse date string to Date object
   */
  parseDate(dateString: string, formatString: string = config.dateRange.dateFormat): Date | null {
    try {
      const parsed = parse(dateString, formatString, new Date());
      return isValid(parsed) ? parsed : null;
    } catch (error) {
      logger.error('Date parsing failed', { dateString, formatString, error: (error as Error).message });
      return null;
    }
  },

  /**
   * Format date for display
   */
  formatDate(date: Date, formatString: string = config.dateRange.dateFormat): string {
    try {
      return format(date, formatString);
    } catch (error) {
      logger.error('Date formatting failed', { date, formatString, error: (error as Error).message });
      return date.toISOString().split('T')[0]; // Fallback to ISO date
    }
  },

  /**
   * Validate date range
   */
  isValidRange(startDate: Date, endDate: Date): boolean {
    return isValid(startDate) && isValid(endDate) && startDate <= endDate;
  },
};

/**
 * File utility functions
 */
export const FileUtils = {
  /**
   * Ensure directory exists
   */
  async ensureDir(dirPath: string): Promise<void> {
    try {
      await fs.ensureDir(dirPath);
      logger.debug('Directory ensured', { dirPath });
    } catch (error) {
      logger.error('Failed to ensure directory', { dirPath, error: (error as Error).message });
      throw error;
    }
  },

  /**
   * Generate filename for export
   */
  generateFilename(source: string, dateRange: DateRange, extension: string = config.export.format): string {
    const timestamp = format(new Date(), 'yyyyMMdd_HHmmss');
    const startDate = format(dateRange.startDate, 'yyyyMMdd');
    const endDate = format(dateRange.endDate, 'yyyyMMdd');
    
    return `${source}_${startDate}_${endDate}_${timestamp}.${extension}`;
  },

  /**
   * Get full file path for export
   */
  getExportPath(filename: string, subDir: string = ''): string {
    const outputDir = getOutputPath(subDir);
    return path.join(outputDir, filename);
  },

  /**
   * Save data to CSV file
   */
  async saveToCsv(data: Record<string, any>[], filePath: string, headers?: CsvHeader[]): Promise<SaveResult> {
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
      logger.logError('Failed to save CSV', error as Error, { filePath });
      throw error;
    }
  },

  /**
   * Save data to JSON file
   */
  async saveToJson(data: any, filePath: string): Promise<SaveResult> {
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
      logger.logError('Failed to save JSON', error as Error, { filePath });
      throw error;
    }
  },

  /**
   * Save metadata for export
   */
  async saveMetadata(metadata: Record<string, any>, exportFilePath: string): Promise<string | undefined> {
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
      logger.error('Failed to save metadata', { error: (error as Error).message, exportFilePath });
      // Don't throw - metadata is optional
    }
  },

  /**
   * Check if file exists
   */
  async fileExists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  },

  /**
   * Get file stats
   */
  async getFileStats(filePath: string): Promise<fs.Stats | null> {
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
   */
  async withRetry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
    const {
      maxAttempts = config.app.maxRetries,
      delay = config.app.retryDelay,
      backoffFactor = 2,
      onRetry = null,
    } = options;

    let lastError: Error;
    
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await fn();
      } catch (error) {
        lastError = error as Error;
        
        if (attempt === maxAttempts) {
          break;
        }

        const retryDelay = delay * Math.pow(backoffFactor, attempt - 1);
        
        if (onRetry) {
          onRetry(attempt, maxAttempts, lastError);
        } else {
          logger.logRetry(attempt, maxAttempts, fn.name || 'anonymous function', lastError);
        }

        await this.sleep(retryDelay);
      }
    }

    throw lastError!;
  },

  /**
   * Sleep for specified milliseconds
   */
  sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  },
};

/**
 * Validation utilities
 */
export const ValidationUtils = {
  /**
   * Validate extracted data
   */
  validateData(data: any[], expectedSchema: Record<string, any> = {}): ValidationResult {
    const result: ValidationResult = {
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
      result.warnings!.push('No data records found');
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
      result.warnings!.push(`${inconsistentRows.length} rows have inconsistent structure`);
    }

    // Check for empty values
    const emptyValueCount = data.reduce((count, row) => {
      return count + Object.values(row).filter(value => 
        value === null || value === undefined || value === ''
      ).length;
    }, 0);

    if (emptyValueCount > 0) {
      result.warnings!.push(`${emptyValueCount} empty values found`);
    }

    return result;
  },

  /**
   * Validate date range for Plain.app
   */
  validateDateRange(dateRange: DateRange): ValidationResult {
    const result: ValidationResult = {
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
    const daysDiff = Math.ceil((new Date().getTime() - dateRange.startDate.getTime()) / (1000 * 60 * 60 * 24));
    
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
   */
  createTimer(name: string): Timer {
    const startTime = Date.now();
    
    return {
      stop(): number {
        const duration = Date.now() - startTime;
        logger.debug('Performance timer', { name, duration });
        return duration;
      },
      
      getDuration(): number {
        return Date.now() - startTime;
      },
    };
  },

  /**
   * Measure function execution time
   */
  async measure<T>(fn: () => Promise<T>, name: string = 'operation'): Promise<T> {
    const timer = this.createTimer(name);
    try {
      const result = await fn();
      const duration = timer.stop();
      logger.info(`${name} completed`, { duration });
      return result;
    } catch (error) {
      const duration = timer.stop();
      logger.error(`${name} failed`, { duration, error: (error as Error).message });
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
