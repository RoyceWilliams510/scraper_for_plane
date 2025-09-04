import { z } from 'zod';

// Configuration Types
export interface Config {
  app: {
    outputDir: string;
    logLevel: 'debug' | 'info' | 'warn' | 'error';
    maxRetries: number;
    retryDelay: number;
    sessionTimeout: number;
  };
  browserbase: {
    apiKey: string;
    projectId: string;
  };
  plain: {
    baseUrl: string;
    email: string;
    password: string;
    workspaceId: string;
  };
  ai: {
    anthropicApiKey?: string;
    openaiApiKey?: string;
  };
  dateRange: {
    defaultDays: number;
    dateFormat: string;
  };
  browser: {
    headless: boolean;
    stealthMode: boolean;
    useProxy: boolean;
    viewport: {
      width: number;
      height: number;
    };
  };
  export: {
    format: 'csv' | 'json' | 'excel';
    includeMetadata: boolean;
    compressExports: boolean;
  };
  database: {
    supabaseUrl?: string;
    supabaseAnonKey?: string;
    supabaseServiceRoleKey?: string;
    enableUpload: boolean;
    batchSize: number;
  };
  processing: {
    threadDrillingEnabled: boolean;
    maxThreadsToProcess: number;
    threadProcessingDelay: number;
  };
}

// Date Range Types
export interface DateRange {
  startDate: Date;
  endDate: Date;
}

// Plain.app URL Types
export interface PlainUrls {
  labels: string;
  priorities: string;
  feedback: string;
  base: string;
  labelsBase?: string;
  prioritiesBase?: string;
  feedbackBase?: string;
}

// Extracted Data Types
export interface LabelsData {
  label: string;
  count: number;
  percentage?: number;
}

export interface PrioritiesData {
  priority: string;
  volume: number;
  medFirstResponseTime: string;
  medResolutionTime: string;
  csatScore?: number;
}

export interface FeedbackData {
  id: string;
  sentiment: 'positive' | 'negative' | 'neutral';
  priority?: string;
  content?: string;
  timestamp?: string;
}

export interface ExtractedData {
  success: boolean;
  labelsData?: LabelsData[];
  prioritiesData?: PrioritiesData[];
  feedbackData?: FeedbackData[];
  errors: string[];
  metadata: {
    dateRange: DateRange;
    extractionTime: string;
    sessionId?: string;
  };
}

// Database Types
export interface WeekRecord {
  id?: number;
  week_number: number;
  start_date: string;
  end_date: string;
  new_tickets: number;
  p0_incidents: number;
  avg_tickets_per_day: number;
  not_slack: number;
  deflected_ticket: number;
  human_touch_percent: number;
  ai_resolved_percent: number;
  lexi_replied: number;
  lexi_ignored: number;
  lexi_handed_off: number;
  created_at?: string;
  updated_at?: string;
}

export interface PriorityBreakdown {
  id?: number;
  week_id: number;
  priority: string;
  ticket_count: number;
  med_first_response_time: string;
  med_resolution_time: string;
  csat_percent: number;
  positive_sentiment_count: number;
  negative_sentiment_count: number;
  created_at?: string;
}

export interface ProcessedData {
  weekRecord: WeekRecord;
  priorityBreakdowns: PriorityBreakdown[];
}

// Stagehand Types (extending the library types)
export interface StagehandConfig {
  env: 'BROWSERBASE' | 'LOCAL';
  apiKey?: string;
  projectId?: string;
  headless?: boolean;
  logger?: (message: string) => void;
  modelName?: string;
  modelClientOptions?: {
    apiKey: string;
    temperature?: number;
    maxTokens?: number;
  };
  browserbaseSessionCreateParams?: {
    projectId: string;
    browserSettings?: {
      viewport?: {
        width: number;
        height: number;
      };
      blockAds?: boolean;
      solveCaptchas?: boolean;
      recordSession?: boolean;
    };
  };
}

export interface ActConfig {
  action: string;
  variables?: Record<string, string>;
  modelName?: string;
  modelClientOptions?: {
    apiKey: string;
  };
  domSettleTimeoutMs?: number;
  timeoutMs?: number;
  iframes?: boolean;
}

export interface ObserveConfig {
  instruction: string;
  modelName?: string;
  modelClientOptions?: {
    apiKey: string;
  };
  domSettleTimeoutMs?: number;
  drawOverlay?: boolean;
  iframes?: boolean;
}

export interface ExtractConfig<T = any> {
  instruction: string;
  schema: z.ZodSchema<T>;
  modelName?: string;
  modelClientOptions?: {
    apiKey: string;
  };
  domSettleTimeoutMs?: number;
}

// Authentication Types
export interface AuthResult {
  success: boolean;
  sessionId?: string;
  isAuthenticated: boolean;
}

// Processing Types
export interface ProcessingResult {
  success: boolean;
  processedData: ProcessedData;
  validation: ValidationResult;
  summaryReport: SummaryReport;
  errors: string[];
}

export interface ValidationResult {
  isValid: boolean;
  errors: string[];
  warnings: string[];
}

export interface SummaryReport {
  dateRange: {
    start: string;
    end: string;
  };
  totals: {
    newTickets: number;
    p0Incidents: number;
    avgTicketsPerDay: number;
  };
  automation: {
    humanTouchPercent: number;
    aiResolvedPercent: number;
  };
  lexiMetrics?: {
    replied: number;
    ignored: number;
    handedOff: number;
  };
  priorities: Array<{
    priority: string;
    ticketCount: number;
    csatPercent: number;
  }>;
}

// Database Operation Types
export interface DatabaseResult {
  operation: 'create' | 'update';
  week: WeekRecord;
  priorityBreakdowns: PriorityBreakdown[];
}

export interface DatabaseTestResult {
  connected: boolean;
  tablesAccessible: boolean;
  tests: Array<{
    table: string;
    status: 'success' | 'error';
    error?: string;
  }>;
}

// Utility Types
export interface SaveResult {
  filePath: string;
  recordCount: number;
  success: boolean;
}

export interface SaveResults {
  [key: string]: SaveResult;
}

// Error Types
export class ScraperError extends Error {
  constructor(
    message: string,
    public code?: string,
    public context?: Record<string, any>
  ) {
    super(message);
    this.name = 'ScraperError';
  }
}

export class AuthenticationError extends ScraperError {
  constructor(message: string, context?: Record<string, any>) {
    super(message, 'AUTH_ERROR', context);
    this.name = 'AuthenticationError';
  }
}

export class ExtractionError extends ScraperError {
  constructor(message: string, context?: Record<string, any>) {
    super(message, 'EXTRACTION_ERROR', context);
    this.name = 'ExtractionError';
  }
}

export class DatabaseError extends ScraperError {
  constructor(message: string, context?: Record<string, any>) {
    super(message, 'DATABASE_ERROR', context);
    this.name = 'DatabaseError';
  }
}
