import * as dotenv from 'dotenv';
import { z } from 'zod';
import * as path from 'path';
import type { Config, DateRange, PlainUrls } from './types.js';

// Load environment variables
// Try .env.local first, then fallback to .env
const envFiles = ['.env.local', '.env'];
let envLoaded = false;

for (const envFile of envFiles) {
  try {
    const result = dotenv.config({ path: envFile });
    if (!result.error) {
      console.log(`Loaded environment from ${envFile}`);
      envLoaded = true;
      break;
    }
  } catch (error) {
    // Continue to next file
  }
}

if (!envLoaded) {
  console.warn('No .env or .env.local file found. Using system environment variables.');
}

// Configuration schema for validation
const ConfigSchema = z.object({
  // Browserbase Configuration
  browserbase: z.object({
    apiKey: z.string().min(1, 'Browserbase API key is required'),
    projectId: z.string().min(1, 'Browserbase project ID is required'),
  }),

  // Plain.app Configuration
  plain: z.object({
    email: z.string().email('Valid email is required'),
    password: z.string().min(1, 'Password is required'),
    workspaceId: z.string().min(1, 'Workspace ID is required'),
    baseUrl: z.string().url().default('https://app.plain.com'),
  }),

  // AI Model Configuration
  ai: z.object({
    anthropicApiKey: z.string().optional(),
    openaiApiKey: z.string().optional(),
  }),

  // Application Configuration
  app: z.object({
    logLevel: z.enum(['error', 'warn', 'info', 'debug']).default('info'),
    outputDir: z.string().default('./data/exports'),
    maxRetries: z.number().int().positive().default(3),
    retryDelay: z.number().int().positive().default(2000),
    sessionTimeout: z.number().int().positive().default(300000), // 5 minutes
  }),

  // Date Range Configuration
  dateRange: z.object({
    defaultDays: z.number().int().positive().default(7),
    dateFormat: z.string().default('YYYY-MM-DD'),
  }),

  // Browser Configuration
  browser: z.object({
    headless: z.boolean().default(true),
    stealthMode: z.boolean().default(true),
    useProxy: z.boolean().default(false),
    viewport: z.object({
      width: z.number().int().positive().default(1920),
      height: z.number().int().positive().default(1080),
    }),
  }),

  // Export Configuration
  export: z.object({
    format: z.enum(['csv', 'json', 'excel']).default('csv'),
    includeMetadata: z.boolean().default(true),
    compressExports: z.boolean().default(false),
  }),

  // Database Configuration
  database: z.object({
    supabaseUrl: z.string().url().optional(),
    supabaseAnonKey: z.string().optional(),
    supabaseServiceRoleKey: z.string().optional(),
    enableUpload: z.boolean().default(true),
    batchSize: z.number().int().positive().default(100),
  }),

  // Data Processing Configuration
  processing: z.object({
    threadDrillingEnabled: z.boolean().default(true),
    maxThreadsToProcess: z.number().int().positive().default(1000),
    threadProcessingDelay: z.number().int().positive().default(1000),
  }),
});

/**
 * Load and validate configuration from environment variables
 */
function loadConfig(): Config {
  const rawConfig = {
    browserbase: {
      apiKey: process.env.BROWSERBASE_API_KEY,
      projectId: process.env.BROWSERBASE_PROJECT_ID,
    },
    plain: {
      email: process.env.PLAIN_EMAIL,
      password: process.env.PLAIN_PASSWORD,
      workspaceId: process.env.PLAIN_WORKSPACE_ID,
      baseUrl: process.env.PLAIN_BASE_URL || 'https://app.plain.com',
    },
    ai: {
      anthropicApiKey: process.env.ANTHROPIC_API_KEY,
      openaiApiKey: process.env.OPENAI_API_KEY,
    },
    app: {
      logLevel: (process.env.LOG_LEVEL as Config['app']['logLevel']) || 'info',
      outputDir: process.env.OUTPUT_DIR || './data/exports',
      maxRetries: parseInt(process.env.MAX_RETRIES || '3', 10),
      retryDelay: parseInt(process.env.RETRY_DELAY || '2000', 10),
      sessionTimeout: parseInt(process.env.SESSION_TIMEOUT || '300000', 10),
    },
    dateRange: {
      defaultDays: parseInt(process.env.DEFAULT_DATE_RANGE_DAYS || '7', 10),
      dateFormat: process.env.DATE_FORMAT || 'YYYY-MM-DD',
    },
    browser: {
      headless: process.env.HEADLESS !== 'false',
      stealthMode: process.env.STEALTH_MODE !== 'false',
      useProxy: process.env.USE_PROXY === 'true',
      viewport: {
        width: parseInt(process.env.VIEWPORT_WIDTH || '1920', 10),
        height: parseInt(process.env.VIEWPORT_HEIGHT || '1080', 10),
      },
    },
    export: {
      format: (process.env.EXPORT_FORMAT as Config['export']['format']) || 'csv',
      includeMetadata: process.env.INCLUDE_METADATA !== 'false',
      compressExports: process.env.COMPRESS_EXPORTS === 'true',
    },
    database: {
      supabaseUrl: process.env.SUPABASE_URL,
      supabaseAnonKey: process.env.SUPABASE_ANON_KEY,
      supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
      enableUpload: process.env.ENABLE_DATABASE_UPLOAD !== 'false',
      batchSize: parseInt(process.env.BATCH_SIZE || '100', 10),
    },
    processing: {
      threadDrillingEnabled: process.env.THREAD_DRILLING_ENABLED !== 'false',
      maxThreadsToProcess: parseInt(process.env.MAX_THREADS_TO_PROCESS || '1000', 10),
      threadProcessingDelay: parseInt(process.env.THREAD_PROCESSING_DELAY || '1000', 10),
    },
  };

  try {
    return ConfigSchema.parse(rawConfig) as Config;
  } catch (error) {
    console.error('Configuration validation failed:');
    if (error instanceof z.ZodError) {
      error.errors.forEach((err) => {
        console.error(`  - ${err.path.join('.')}: ${err.message}`);
      });
    }
    process.exit(1);
  }
}

/**
 * Get Plain.app URLs for different analytics pages with date formatting
 */
function getPlainUrls(workspaceId: string, dateRange?: DateRange | null): PlainUrls {
  const baseUrl = `https://app.plain.com/workspace/${workspaceId}/insights/reporting`;
  
  // Base URLs without date parameters
  const baseUrls = {
    labels: `${baseUrl}/labels/`,
    priorities: `${baseUrl}/priorities/`,
    feedback: `${baseUrl}/survey-responses/`,
    base: baseUrl,
  };

  // If no date range provided, return base URLs
  if (!dateRange) {
    return baseUrls;
  }

  // Format dates for Plain.app URL parameters
  // Format: YYYY-MM-DDTHH:mm:ss.sssZ
  const formatDateForUrl = (date: Date, isEndDate = false): string => {
    const isoString = date.toISOString();
    if (isEndDate) {
      // For end date, set to 23:59:59.999Z
      return isoString.replace(/T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'T23:59:59.999Z');
    } else {
      // For start date, set to 00:00:00.000Z
      return isoString.replace(/T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'T00:00:00.000Z');
    }
  };

  const fromDate = encodeURIComponent(formatDateForUrl(dateRange.startDate));
  const toDate = encodeURIComponent(formatDateForUrl(dateRange.endDate, true));
  const dateParams = `?from=${fromDate}&to=${toDate}&type=custom`;

  return {
    labels: `${baseUrls.labels}${dateParams}`,
    priorities: `${baseUrls.priorities}${dateParams}`,
    feedback: `${baseUrls.feedback}${dateParams}`,
    base: baseUrl,
    // Also provide base URLs without dates
    labelsBase: baseUrls.labels,
    prioritiesBase: baseUrls.priorities,
    feedbackBase: baseUrls.feedback,
  };
}

/**
 * Get absolute path for output directory
 */
function getOutputPath(relativePath = ''): string {
  const config = loadConfig();
  const outputDir = path.resolve(process.cwd(), config.app.outputDir);
  return relativePath ? path.join(outputDir, relativePath) : outputDir;
}

/**
 * Get log file path
 */
function getLogPath(filename = 'scraper.log'): string {
  return path.resolve(process.cwd(), 'logs', filename);
}

// Export the configuration and utility functions
const config = loadConfig();

export {
  config,
  ConfigSchema,
  loadConfig,
  getPlainUrls,
  getOutputPath,
  getLogPath,
};

export default config;
