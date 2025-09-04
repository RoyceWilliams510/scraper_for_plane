import { z } from 'zod';
// Stagehand page type
import { config, getPlainUrls } from './config.js';
import logger from './logger.js';
import { DateUtils, FileUtils, RetryUtils, ValidationUtils, PerformanceUtils } from './utils.js';
import type PlainAuthenticator from './auth.js';
import type { 
  LabelsData, 
  PrioritiesData, 
  FeedbackData, 
  ExtractedData,
  DateRange,
  PlainUrls,
  SaveResults,
  ExtractConfig
} from './types.js';

/**
 * Data extraction schemas for validation
 */
const LabelsDataSchema = z.object({
  label: z.string(),
  count: z.number(),
  percentage: z.number().optional(),
});

const PriorityDataSchema = z.object({
  priority: z.string(),
  volume: z.number(),
  medianFirstResponse: z.number().optional(),
  medianResolution: z.number().optional(),
});

const FeedbackDataSchema = z.object({
  sentiment: z.string(),
  threadUrl: z.string().optional(),
  priority: z.string().optional(),
  customer: z.string().optional(),
  date: z.string().optional(),
});

// Internal interfaces
interface FeedbackRow {
  sentiment: string;
  threadUrl: string;
  rowIndex: number;
}

interface ExtractionResults {
  labelsData: LabelsData[] | null;
  prioritiesData: PrioritiesData[] | null;
  feedbackData: FeedbackData[] | null;
  success: boolean;
  errors: string[];
}

/**
 * Comprehensive Plain.app data extractor for all analytics pages
 */
export class PlainAnalyticsExtractor {
  private auth: PlainAuthenticator;
  private page: any | null = null;
  private urls: PlainUrls | null = null;

  constructor(authenticator: PlainAuthenticator) {
    this.auth = authenticator;
  }

  /**
   * Initialize extractor
   */
  async initialize(): Promise<void> {
    await this.auth.ensureAuthenticated();
    this.page = this.auth.getPage();
    logger.logStep('Plain analytics extractor initialized');
  }

  /**
   * Extract data from Labels page (Lexi metrics)
   */
  async extractLabelsData(dateRange: DateRange): Promise<LabelsData[]> {
    const timer = PerformanceUtils.createTimer('extract-labels');
    
    try {
      if (!this.page) {
        throw new Error('Page not initialized');
      }

      logger.logStep('Extracting Labels data (Lexi metrics)');

      // Get URLs with date parameters
      this.urls = getPlainUrls(config.plain.workspaceId, dateRange);
      
      // Navigate to labels page
      logger.debug('🔗 Navigating to Labels page', { url: this.urls.labels });
      
      try {
        await this.page.goto(this.urls.labels, {
          waitUntil: 'domcontentloaded',
          timeout: 45000,
        });
        logger.debug('✅ Labels page navigation completed');

        logger.debug('⏳ Waiting for Labels page to fully load (networkidle)...');
        await this.page.waitForLoadState('networkidle', { timeout: 45000 });
        logger.debug('✅ Labels page fully loaded');
      } catch (error) {
        logger.error('❌ Labels page loading failed', { 
          error: (error as Error).message,
          targetUrl: this.urls.labels,
          currentUrl: this.page.url()
        });
        throw error;
      }
      
      // Take screenshot for debugging
      await this.page.screenshot({ path: 'debug-labels-page.png' });

      // Extract Lexi-related labels using AI
      const extractConfig: any = {
        instruction: 'Extract all label data including Lexi - Replied, Lexi - Ignored, and Lexi - Handed off with their counts',
        schema: z.object({
          labels: z.array(LabelsDataSchema),
          totalLabels: z.number().optional(),
        }),
      };

      const extractedData = await this.page.extract(extractConfig);

      if (extractedData && extractedData.labels && extractedData.labels.length > 0) {
        logger.logSuccess('Labels data extracted using AI', { 
          recordCount: extractedData.labels.length 
        });
        
        // Filter for Lexi-related labels
        const lexiLabels = extractedData.labels.filter(label => 
          label.label.toLowerCase().includes('lexi')
        );
        
        timer.stop();
        return lexiLabels;
      }

      // Fallback: Manual extraction
      logger.logStep('Trying manual labels extraction');
      
      const labelsData = await this.page.evaluate(() => {
        const data: LabelsData[] = [];
        
        // Look for various possible label data structures
        const tables = document.querySelectorAll('table');
        const lists = document.querySelectorAll('ul, ol');
        const cards = document.querySelectorAll('[class*="label"], [class*="metric"], [class*="stat"]');
        
        // Try tables first
        for (const table of tables) {
          const rows = table.querySelectorAll('tr');
          
          for (let i = 1; i < rows.length; i++) {
            const cells = rows[i].querySelectorAll('td, th');
            if (cells.length >= 2) {
              const label = cells[0]?.textContent?.trim() || '';
              const countText = cells[1]?.textContent?.trim() || '0';
              const count = parseInt(countText.replace(/[^\d]/g, '')) || 0;
              
              // Only include Lexi-related labels
              if (label.toLowerCase().includes('lexi') && count >= 0) {
                data.push({
                  label,
                  count,
                  percentage: undefined,
                });
              }
            }
          }
        }
        
        // Try cards/metrics if no table data
        if (data.length === 0) {
          for (const card of cards) {
            const labelEl = card.querySelector('[class*="label"], [class*="title"], h3, h4');
            const countEl = card.querySelector('[class*="count"], [class*="value"], [class*="number"]');
            
            if (labelEl && countEl) {
              const label = labelEl.textContent?.trim() || '';
              const countText = countEl.textContent?.trim() || '0';
              const count = parseInt(countText.replace(/[^\d]/g, '')) || 0;
              
              if (label.toLowerCase().includes('lexi') && count >= 0) {
                data.push({
                  label,
                  count,
                  percentage: undefined,
                });
              }
            }
          }
        }
        
        return data;
      });

      if (labelsData && labelsData.length > 0) {
        logger.logSuccess('Labels data extracted manually', { 
          recordCount: labelsData.length 
        });
        timer.stop();
        return labelsData;
      }

      throw new Error('No labels data found on the page');

    } catch (error) {
      timer.stop();
      logger.logError('Failed to extract labels data', error as Error);
      
      // Take screenshot for debugging
      if (this.page) {
        await this.page.screenshot({ path: 'debug-labels-extraction-failed.png' });
      }
      
      throw error;
    }
  }

  /**
   * Extract data from Priorities page with detailed metrics
   */
  async extractPrioritiesData(dateRange: DateRange): Promise<PrioritiesData[]> {
    const timer = PerformanceUtils.createTimer('extract-priorities');
    
    try {
      if (!this.page) {
        throw new Error('Page not initialized');
      }

      logger.logStep('Extracting Priorities data with detailed metrics');

      // Get URLs with date parameters
      this.urls = getPlainUrls(config.plain.workspaceId, dateRange);
      
      // Navigate to priorities page
      logger.debug('🔗 Navigating to Priorities page', { url: this.urls.priorities });
      
      try {
        await this.page.goto(this.urls.priorities, {
          waitUntil: 'domcontentloaded',
          timeout: 45000,
        });
        logger.debug('✅ Priorities page navigation completed');

        logger.debug('⏳ Waiting for Priorities page to fully load (networkidle)...');
        await this.page.waitForLoadState('networkidle', { timeout: 45000 });
        logger.debug('✅ Priorities page fully loaded');
      } catch (error) {
        logger.error('❌ Priorities page loading failed', { 
          error: (error as Error).message,
          targetUrl: this.urls.priorities,
          currentUrl: this.page.url()
        });
        throw error;
      }
      
      // Take screenshot for debugging
      await this.page.screenshot({ path: 'debug-priorities-page.png' });

      // Extract priorities data using AI
      const extractConfig: any = {
        instruction: 'Extract priority data for Low, Normal, High, and Urgent priorities including volume, median first response time, and median resolution time',
        schema: z.object({
          priorities: z.array(PriorityDataSchema),
          totalVolume: z.number().optional(),
        }),
      };

      const extractedData = await this.page.extract(extractConfig);

      if (extractedData && extractedData.priorities && extractedData.priorities.length > 0) {
        logger.logSuccess('Priorities data extracted using AI', { 
          recordCount: extractedData.priorities.length 
        });
        timer.stop();
        return extractedData.priorities.map(p => ({
          priority: p.priority,
          volume: p.volume,
          medFirstResponseTime: String(p.medianFirstResponse || 0),
          medResolutionTime: String(p.medianResolution || 0),
          csatScore: undefined,
        }));
      }

      // Fallback: Manual extraction
      logger.logStep('Trying manual priorities extraction');
      
      const prioritiesData = await this.page.evaluate(() => {
        const data: Array<{
          priority: string;
          volume: number;
          medianFirstResponse: number;
          medianResolution: number;
        }> = [];
        const priorities = ['Low', 'Normal', 'High', 'Urgent'];
        
        // Look for priority data in tables
        const tables = document.querySelectorAll('table');
        
        for (const table of tables) {
          const rows = table.querySelectorAll('tr');
          const headers = Array.from(table.querySelectorAll('th')).map(th => th.textContent?.trim().toLowerCase() || '');
          
          // Find column indices
          const priorityCol = headers.findIndex(h => h.includes('priority'));
          const volumeCol = headers.findIndex(h => h.includes('volume') || h.includes('count'));
          const firstResponseCol = headers.findIndex(h => h.includes('first response'));
          const resolutionCol = headers.findIndex(h => h.includes('resolution') || h.includes('resolve'));
          
          for (let i = 1; i < rows.length; i++) {
            const cells = rows[i].querySelectorAll('td');
            
            if (cells.length > Math.max(priorityCol, volumeCol, firstResponseCol, resolutionCol)) {
              const priority = cells[priorityCol]?.textContent?.trim() || '';
              const volumeText = cells[volumeCol]?.textContent?.trim() || '0';
              const firstResponseText = cells[firstResponseCol]?.textContent?.trim() || '0';
              const resolutionText = cells[resolutionCol]?.textContent?.trim() || '0';
              
              const volume = parseInt(volumeText.replace(/[^\d]/g, '')) || 0;
              const medianFirstResponse = parseFloat(firstResponseText.replace(/[^\d.]/g, '')) || 0;
              const medianResolution = parseFloat(resolutionText.replace(/[^\d.]/g, '')) || 0;
              
              if (priorities.includes(priority)) {
                data.push({
                  priority,
                  volume,
                  medianFirstResponse,
                  medianResolution,
                });
              }
            }
          }
        }
        
        // If no data found, create default entries
        if (data.length === 0) {
          priorities.forEach(priority => {
            data.push({
              priority,
              volume: 0,
              medianFirstResponse: 0,
              medianResolution: 0,
            });
          });
        }
        
        return data;
      });

      const formattedData: PrioritiesData[] = prioritiesData.map(p => ({
        priority: p.priority,
        volume: p.volume,
        medFirstResponseTime: String(p.medianFirstResponse),
        medResolutionTime: String(p.medianResolution),
        csatScore: undefined,
      }));

      logger.logSuccess('Priorities data extracted', { 
        recordCount: formattedData.length 
      });
      
      timer.stop();
      return formattedData;

    } catch (error) {
      timer.stop();
      logger.logError('Failed to extract priorities data', error as Error);
      
      // Take screenshot for debugging
      if (this.page) {
        await this.page.screenshot({ path: 'debug-priorities-extraction-failed.png' });
      }
      
      throw error;
    }
  }

  /**
   * Extract data from Feedback page with thread drilling
   */
  async extractFeedbackData(dateRange: DateRange): Promise<FeedbackData[]> {
    const timer = PerformanceUtils.createTimer('extract-feedback');
    
    try {
      if (!this.page) {
        throw new Error('Page not initialized');
      }

      logger.logStep('Extracting Feedback data with thread drilling');

      // Get URLs with date parameters
      this.urls = getPlainUrls(config.plain.workspaceId, dateRange);
      
      // Navigate to feedback page
      logger.debug('🔗 Navigating to Feedback page', { url: this.urls.feedback });
      
      try {
        await this.page.goto(this.urls.feedback, {
          waitUntil: 'domcontentloaded',
          timeout: 45000,
        });
        logger.debug('✅ Feedback page navigation completed');

        logger.debug('⏳ Waiting for Feedback page to fully load (networkidle)...');
        await this.page.waitForLoadState('networkidle', { timeout: 45000 });
        logger.debug('✅ Feedback page fully loaded');
      } catch (error) {
        logger.error('❌ Feedback page loading failed', { 
          error: (error as Error).message,
          targetUrl: this.urls.feedback,
          currentUrl: this.page.url()
        });
        throw error;
      }
      
      // Take screenshot for debugging
      await this.page.screenshot({ path: 'debug-feedback-page.png' });

      // First, get all feedback rows
      const feedbackRows = await this.page.evaluate(() => {
        const rows: FeedbackRow[] = [];
        const tables = document.querySelectorAll('table');
        
        for (const table of tables) {
          const tableRows = table.querySelectorAll('tr');
          
          for (let i = 1; i < tableRows.length; i++) {
            const cells = tableRows[i].querySelectorAll('td');
            if (cells.length >= 1) {
              // Look for clickable elements (links, buttons) in the row
              const clickableElements = tableRows[i].querySelectorAll('a, button, [role="button"], [onclick]');
              
              if (clickableElements.length > 0) {
                const sentiment = cells[0]?.textContent?.trim() || '';
                const threadUrl = (clickableElements[0] as HTMLAnchorElement)?.href || '';
                
                rows.push({
                  sentiment,
                  threadUrl,
                  rowIndex: i,
                });
              }
            }
          }
        }
        
        return rows;
      });

      logger.logStep(`Found ${feedbackRows.length} feedback rows for processing`);

      const feedbackData: FeedbackData[] = [];
      const maxThreadsToProcess = Math.min(feedbackRows.length, config.processing.maxThreadsToProcess);

      // Process each feedback row with thread drilling
      for (let i = 0; i < maxThreadsToProcess; i++) {
        const row = feedbackRows[i];
        
        try {
          logger.logStep(`Processing feedback row ${i + 1}/${maxThreadsToProcess}`);
          
          // Extract priority from thread if thread drilling is enabled
          let priority = 'Normal'; // Default priority
          
          if (config.processing.threadDrillingEnabled && row.threadUrl) {
            priority = await this.extractPriorityFromThread(row.threadUrl);
          }
          
          feedbackData.push({
            id: `feedback-${i}`,
            sentiment: this.normalizeSentiment(row.sentiment),
            priority,
            content: undefined,
            timestamp: DateUtils.formatDate(new Date()),
          });
          
          // Add delay between thread processing to avoid overwhelming the server
          if (i < maxThreadsToProcess - 1) {
            await RetryUtils.sleep(config.processing.threadProcessingDelay);
          }
          
        } catch (error) {
          logger.warn(`Failed to process feedback row ${i + 1}`, { error: (error as Error).message });
          
          // Add with default values
          feedbackData.push({
            id: `feedback-${i}`,
            sentiment: this.normalizeSentiment(row.sentiment),
            priority: 'Normal',
            content: undefined,
            timestamp: DateUtils.formatDate(new Date()),
          });
        }
      }

      logger.logSuccess('Feedback data extracted with thread drilling', { 
        recordCount: feedbackData.length,
        threadsProcessed: maxThreadsToProcess,
      });
      
      timer.stop();
      return feedbackData;

    } catch (error) {
      timer.stop();
      logger.logError('Failed to extract feedback data', error as Error);
      
      // Take screenshot for debugging
      if (this.page) {
        await this.page.screenshot({ path: 'debug-feedback-extraction-failed.png' });
      }
      
      throw error;
    }
  }

  /**
   * Extract priority information from a thread/ticket URL
   */
  async extractPriorityFromThread(threadUrl: string): Promise<string> {
    try {
      if (!this.page) {
        throw new Error('Page not initialized');
      }

      logger.debug('Extracting priority from thread', { threadUrl });

      // Navigate to thread URL
      await this.page.goto(threadUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 45000,
      });

      await this.page.waitForLoadState('networkidle', { timeout: 30000 });

      // Try to extract priority using AI
      const extractConfig: any = {
        instruction: 'Find the priority level of this ticket/thread (Low, Normal, High, or Urgent)',
        schema: z.object({
          priority: z.string(),
        }),
      };

      const priorityData = await this.page.extract(extractConfig);

      if (priorityData && priorityData.priority) {
        const priority = priorityData.priority;
        const validPriorities = ['Low', 'Normal', 'High', 'Urgent'];
        
        // Find matching priority (case insensitive)
        const matchedPriority = validPriorities.find(p => 
          p.toLowerCase() === priority.toLowerCase()
        );
        
        if (matchedPriority) {
          logger.debug('Priority extracted from thread', { priority: matchedPriority });
          return matchedPriority;
        }
      }

      // Fallback: Manual extraction
      const priority = await this.page.evaluate(() => {
        const priorityElements = document.querySelectorAll('[class*="priority"], [data-priority], [title*="priority"]');
        
        for (const element of priorityElements) {
          const text = element.textContent?.toLowerCase() || '';
          const title = (element as HTMLElement).title?.toLowerCase() || '';
          const dataValue = element.getAttribute('data-priority')?.toLowerCase() || '';
          
          const allText = `${text} ${title} ${dataValue}`;
          
          if (allText.includes('urgent')) return 'Urgent';
          if (allText.includes('high')) return 'High';
          if (allText.includes('low')) return 'Low';
          if (allText.includes('normal')) return 'Normal';
        }
        
        return 'Normal'; // Default
      });

      logger.debug('Priority extracted from thread (manual)', { priority });
      return priority;

    } catch (error) {
      logger.debug('Failed to extract priority from thread, using default', { 
        error: (error as Error).message,
        threadUrl 
      });
      return 'Normal'; // Default priority on error
    }
  }

  /**
   * Navigate back to feedback page after thread drilling
   */
  async navigateBackToFeedback(dateRange: DateRange): Promise<void> {
    try {
      if (!this.page || !this.urls) {
        return;
      }

      logger.debug('Navigating back to feedback page');
      
      await this.page.goto(this.urls.feedback, {
        waitUntil: 'domcontentloaded',
        timeout: 45000,
      });

      await this.page.waitForLoadState('networkidle', { timeout: 30000 });
      
    } catch (error) {
      logger.warn('Failed to navigate back to feedback page', error);
    }
  }

  /**
   * Extract data from all sources
   */
  async extractAllData(dateRange: DateRange): Promise<ExtractedData> {
    const timer = PerformanceUtils.createTimer('extract-all-data');
    
    try {
      logger.logStep('Starting extraction from all Plain.app analytics sources');

      const results: ExtractionResults = {
        labelsData: null,
        prioritiesData: null,
        feedbackData: null,
        success: false,
        errors: [],
      };

      // Extract Labels data (Lexi metrics)
      try {
        results.labelsData = await this.extractLabelsData(dateRange);
        logger.logSuccess('Labels extraction completed');
      } catch (error) {
        logger.logError('Labels extraction failed', error as Error);
        results.errors.push(`Labels: ${(error as Error).message}`);
      }

      // Extract Priorities data
      try {
        results.prioritiesData = await this.extractPrioritiesData(dateRange);
        logger.logSuccess('Priorities extraction completed');
      } catch (error) {
        logger.logError('Priorities extraction failed', error as Error);
        results.errors.push(`Priorities: ${(error as Error).message}`);
      }

      // Extract Feedback data with thread drilling
      try {
        results.feedbackData = await this.extractFeedbackData(dateRange);
        logger.logSuccess('Feedback extraction completed');
      } catch (error) {
        logger.logError('Feedback extraction failed', error as Error);
        results.errors.push(`Feedback: ${(error as Error).message}`);
      }

      // Determine overall success
      const hasAnyData = results.labelsData || results.prioritiesData || results.feedbackData;
      results.success = hasAnyData && results.errors.length === 0;

      const duration = timer.stop();

      const extractedData: ExtractedData = {
        success: results.success,
        labelsData: results.labelsData,
        prioritiesData: results.prioritiesData,
        feedbackData: results.feedbackData,
        errors: results.errors,
        metadata: {
          dateRange,
          extractionTime: new Date().toISOString(),
          sessionId: this.auth.getSessionId(),
        },
      };

      if (results.success) {
        logger.logSuccess('All data extractions completed successfully', { duration });
      } else {
        logger.warn('Data extraction completed with some errors', { 
          errors: results.errors,
          duration 
        });
      }

      return extractedData;

    } catch (error) {
      timer.stop();
      logger.logError('Failed to extract all data', error as Error);
      throw error;
    }
  }

  /**
   * Save extracted data to files
   */
  async saveExtractedData(extractedData: ExtractedData, dateRange: DateRange): Promise<SaveResults> {
    try {
      logger.logStep('Saving extracted data to files');

      const saveResults: SaveResults = {};

      // Save Labels data
      if (extractedData.labelsData) {
        const filename = FileUtils.generateFilename('labels', dateRange);
        const filePath = FileUtils.getExportPath(filename);
        saveResults.labels = await FileUtils.saveToCsv(extractedData.labelsData, filePath);
      }

      // Save Priorities data
      if (extractedData.prioritiesData) {
        const filename = FileUtils.generateFilename('priorities', dateRange);
        const filePath = FileUtils.getExportPath(filename);
        saveResults.priorities = await FileUtils.saveToCsv(extractedData.prioritiesData, filePath);
      }

      // Save Feedback data
      if (extractedData.feedbackData) {
        const filename = FileUtils.generateFilename('feedback', dateRange);
        const filePath = FileUtils.getExportPath(filename);
        saveResults.feedback = await FileUtils.saveToCsv(extractedData.feedbackData, filePath);
      }

      logger.logSuccess('All extracted data saved to files');
      return saveResults;

    } catch (error) {
      logger.logError('Failed to save extracted data', error as Error);
      throw error;
    }
  }

  /**
   * Normalize sentiment values to standard format
   */
  private normalizeSentiment(sentiment: string): 'positive' | 'negative' | 'neutral' {
    const normalizedSentiment = sentiment.toLowerCase().trim();
    
    if (normalizedSentiment.includes('positive') || 
        normalizedSentiment.includes('good') || 
        normalizedSentiment.includes('satisfied') ||
        normalizedSentiment.includes('happy')) {
      return 'positive';
    }
    
    if (normalizedSentiment.includes('negative') || 
        normalizedSentiment.includes('bad') || 
        normalizedSentiment.includes('dissatisfied') ||
        normalizedSentiment.includes('unhappy')) {
      return 'negative';
    }
    
    return 'neutral';
  }
}

export default PlainAnalyticsExtractor;
