import winston from 'winston';
import * as path from 'path';
import * as fs from 'fs-extra';
import { config, getLogPath } from './config.js';
import type { DateRange } from './types.js';

// Ensure logs directory exists
const logsDir = path.dirname(getLogPath());
await fs.ensureDir(logsDir);

// Custom format for console output
const consoleFormat = winston.format.combine(
  winston.format.colorize(),
  winston.format.timestamp({ format: 'HH:mm:ss' }),
  winston.format.printf(({ timestamp, level, message, ...meta }) => {
    const metaStr = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
    return `${timestamp} [${level}] ${message}${metaStr}`;
  })
);

// Custom format for file output
const fileFormat = winston.format.combine(
  winston.format.timestamp({ format: 'yyyy-MM-dd HH:mm:ss' }),
  winston.format.errors({ stack: true }),
  winston.format.json()
);

// Session result interface
interface SessionResult {
  success: boolean;
  duration?: number;
  recordCount?: number;
  filePath?: string;
  errors?: string[];
}

// Extended logger interface
interface ExtendedLogger extends winston.Logger {
  addSessionContext: (sessionId: string, source: string) => winston.Logger;
  logStep: (step: string, details?: Record<string, any>) => void;
  logSuccess: (action: string, details?: Record<string, any>) => void;
  logError: (action: string, error: Error, details?: Record<string, any>) => void;
  logRetry: (attempt: number, maxAttempts: number, action: string, error: Error) => void;
  logSessionStart: (sessionId: string, source: string, dateRange: DateRange) => void;
  logSessionEnd: (sessionId: string, source: string, result: SessionResult) => void;
}

// Create logger instance
const logger = winston.createLogger({
  level: config.app.logLevel,
  defaultMeta: { service: 'plain-scraper' },
  transports: [
    // Console transport
    new winston.transports.Console({
      format: consoleFormat,
    }),
    
    // File transport for all logs
    new winston.transports.File({
      filename: getLogPath('scraper.log'),
      format: fileFormat,
      maxsize: 5242880, // 5MB
      maxFiles: 5,
    }),
    
    // Separate file for errors
    new winston.transports.File({
      filename: getLogPath('error.log'),
      level: 'error',
      format: fileFormat,
      maxsize: 5242880, // 5MB
      maxFiles: 5,
    }),
  ],
}) as ExtendedLogger;

// Add session-specific logging
logger.addSessionContext = (sessionId: string, source: string): winston.Logger => {
  return logger.child({
    sessionId,
    source,
    timestamp: new Date().toISOString(),
  });
};

// Utility methods for common logging patterns
logger.logStep = (step: string, details: Record<string, any> = {}): void => {
  logger.info(`Step: ${step}`, details);
};

logger.logSuccess = (action: string, details: Record<string, any> = {}): void => {
  logger.info(`✓ Success: ${action}`, details);
};

logger.logError = (action: string, error: Error, details: Record<string, any> = {}): void => {
  logger.error(`✗ Error: ${action}`, {
    error: error.message,
    stack: error.stack,
    ...details,
  });
};

logger.logRetry = (attempt: number, maxAttempts: number, action: string, error: Error): void => {
  logger.warn(`Retry ${attempt}/${maxAttempts}: ${action}`, {
    error: error.message,
    nextRetryIn: config.app.retryDelay,
  });
};

logger.logSessionStart = (sessionId: string, source: string, dateRange: DateRange): void => {
  logger.info('Session started', {
    sessionId,
    source,
    dateRange,
    timestamp: new Date().toISOString(),
  });
};

logger.logSessionEnd = (sessionId: string, source: string, result: SessionResult): void => {
  const level = result.success ? 'info' : 'error';
  logger.log(level, 'Session completed', {
    sessionId,
    source,
    success: result.success,
    duration: result.duration,
    recordCount: result.recordCount,
    filePath: result.filePath,
    errors: result.errors,
    timestamp: new Date().toISOString(),
  });
};

export default logger;
