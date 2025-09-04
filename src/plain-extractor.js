import { z } from 'zod';
import { config, getPlainUrls } from './config.js';
import logger from './logger.js';
import { DateUtils, FileUtils, RetryUtils, ValidationUtils, PerformanceUtils } from './utils.js';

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

/**
 * Comprehensive Plain.app data extractor for all analytics pages
 */
export class PlainAnalyticsExtractor {
  constructor(authenticator) {
    this.auth = authenticator;
    this.page = null;
    this.urls = null;
  }

  /**
   * Initialize extractor
   */
  async initialize() {
    await this.auth.ensureAuthenticated();
    this.page = this.auth.getPage();
    logger.logStep('Plain analytics extractor initialized');
  }

  /**
   * Extract data from Labels page (Lexi metrics)
   * @param {Object} dateRange - Date range for extraction
   * @returns {Array} Extracted labels data
   */
  async extractLabelsData(dateRange) {
    const timer = PerformanceUtils.createTimer('extract-labels');
    
    try {
      logger.logStep('Extracting Labels data (Lexi metrics)');

      // Get URLs with date parameters
      this.urls = getPlainUrls(config.plain.workspaceId, dateRange);
      
      // Navigate to labels page
      await this.page.goto(this.urls.labels, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });

      await this.page.waitForLoadState('networkidle', { timeout: 15000 });
      
      // Take screenshot for debugging
      await this.page.screenshot({ path: 'debug-labels-page.png' });

      // Extract Lexi-related labels using AI
      const extractedData = await this.page.extract({
        instruction: 'Extract all label data including Lexi - Replied, Lexi - Ignored, and Lexi - Handed off with their counts',
        schema: z.object({
          labels: z.array(LabelsDataSchema),
          totalLabels: z.number().optional(),
        }),
      });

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
        const data = [];
        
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
                  percentage: null,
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
                  percentage: null,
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
      logger.logError('Failed to extract labels data', error);
      
      // Take screenshot for debugging
      await this.page.screenshot({ path: 'debug-labels-extraction-failed.png' });
      
      throw error;
    }
  }

  /**
   * Extract data from Priorities page with detailed metrics
   * @param {Object} dateRange - Date range for extraction
   * @returns {Array} Extracted priorities data
   */
  async extractPrioritiesData(dateRange) {
    const timer = PerformanceUtils.createTimer('extract-priorities');
    
    try {
      logger.logStep('Extracting Priorities data with detailed metrics');

      // Get URLs with date parameters
      this.urls = getPlainUrls(config.plain.workspaceId, dateRange);
      
      // Navigate to priorities page
      await this.page.goto(this.urls.priorities, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });

      await this.page.waitForLoadState('networkidle', { timeout: 15000 });
      
      // Take screenshot for debugging
      await this.page.screenshot({ path: 'debug-priorities-page.png' });

      // Extract priorities data using AI
      const extractedData = await this.page.extract({
        instruction: 'Extract priority data for Low, Normal, High, and Urgent priorities including volume, median first response time, and median resolution time',
        schema: z.object({
          priorities: z.array(PriorityDataSchema),
          totalVolume: z.number().optional(),
        }),
      });

      if (extractedData && extractedData.priorities && extractedData.priorities.length > 0) {
        logger.logSuccess('Priorities data extracted using AI', { 
          recordCount: extractedData.priorities.length 
        });
        timer.stop();
        return extractedData.priorities;
      }

      // Fallback: Manual extraction
      logger.logStep('Trying manual priorities extraction');
      
      const prioritiesData = await this.page.evaluate(() => {
        const data = [];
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

      logger.logSuccess('Priorities data extracted', { 
        recordCount: prioritiesData.length 
      });
      
      timer.stop();
      return prioritiesData;

    } catch (error) {
      timer.stop();
      logger.logError('Failed to extract priorities data', error);
      
      // Take screenshot for debugging
      await this.page.screenshot({ path: 'debug-priorities-extraction-failed.png' });
      
      throw error;
    }
  }

  /**
   * Extract data from Feedback page with thread drilling
   * @param {Object} dateRange - Date range for extraction
   * @returns {Array} Extracted feedback data with priority information
   */
  async extractFeedbackData(dateRange) {
    const timer = PerformanceUtils.createTimer('extract-feedback');
    
    try {
      logger.logStep('Extracting Feedback data with thread drilling');

      // Get URLs with date parameters
      this.urls = getPlainUrls(config.plain.workspaceId, dateRange);
      
      // Navigate to feedback page
      await this.page.goto(this.urls.feedback, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });

      await this.page.waitForLoadState('networkidle', { timeout: 15000 });
      
      // Take screenshot for debugging
      await this.page.screenshot({ path: 'debug-feedback-page.png' });

      // First, get all feedback rows
      const feedbackRows = await this.page.evaluate(() => {
        const rows = [];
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
                const threadUrl = clickableElements[0]?.href || '';
                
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

      const feedbackData = [];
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
            sentiment: row.sentiment,
            threadUrl: row.threadUrl,
            priority,
            customer: null, // Could be extracted from thread if needed
            date: DateUtils.formatDate(new Date()),
          });
          
          // Add delay between thread processing to avoid overwhelming the server
          if (i < maxThreadsToProcess - 1) {
            await RetryUtils.sleep(config.processing.threadProcessingDelay);
          }
          
        } catch (error) {
          logger.warn(`Failed to process feedback row ${i + 1}`, { error: error.message });
          
          // Add with default values
          feedbackData.push({
            sentiment: row.sentiment,
            threadUrl: row.threadUrl,
            priority: 'Normal',
            customer: null,
            date: DateUtils.formatDate(new Date()),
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
      logger.logError('Failed to extract feedback data', error);
      
      // Take screenshot for debugging
      await this.page.screenshot({ path: 'debug-feedback-extraction-failed.png' });
      
      throw error;
    }
  }

  /**
   * Extract priority information from a thread/ticket URL
   * @param {string} threadUrl - URL of the thread to extract priority from
   * @returns {string} Priority level (Low, Normal, High, Urgent)
   */
  async extractPriorityFromThread(threadUrl) {
    try {
      logger.debug('Extracting priority from thread', { threadUrl });

      // Navigate to thread URL
      await this.page.goto(threadUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 15000,
      });

      await this.page.waitForLoadState('networkidle', { timeout: 10000 });

      // Try to extract priority using AI
      const priorityData = await this.page.extract({
        instruction: 'Find the priority level of this ticket/thread (Low, Normal, High, or Urgent)',
        schema: z.object({
          priority: z.string(),
        }),
      });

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
          const title = element.title?.toLowerCase() || '';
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
        error: error.message,
        threadUrl 
      });
      return 'Normal'; // Default priority on error
    }
  }

  /**
   * Navigate back to feedback page after thread drilling
   */
  async navigateBackToFeedback(dateRange) {
    try {
      logger.debug('Navigating back to feedback page');
      
      await this.page.goto(this.urls.feedback, {
        waitUntil: 'domcontentloaded',
        timeout: 15000,
      });

      await this.page.waitForLoadState('networkidle', { timeout: 10000 });
      
    } catch (error) {
      logger.warn('Failed to navigate back to feedback page', error);
    }
  }

  /**
   * Extract data from all sources
   * @param {Object} dateRange - Date range for extraction
   * @returns {Object} Combined extraction results
   */
  async extractAllData(dateRange) {
    const timer = PerformanceUtils.createTimer('extract-all-data');
    
    try {
      logger.logStep('Starting extraction from all Plain.app analytics sources');

      const results = {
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
        logger.logError('Labels extraction failed', error);
        results.errors.push(`Labels: ${error.message}`);
      }

      // Extract Priorities data
      try {
        results.prioritiesData = await this.extractPrioritiesData(dateRange);
        logger.logSuccess('Priorities extraction completed');
      } catch (error) {
        logger.logError('Priorities extraction failed', error);
        results.errors.push(`Priorities: ${error.message}`);
      }

      // Extract Feedback data with thread drilling
      try {
        results.feedbackData = await this.extractFeedbackData(dateRange);
        logger.logSuccess('Feedback extraction completed');
      } catch (error) {
        logger.logError('Feedback extraction failed', error);
        results.errors.push(`Feedback: ${error.message}`);
      }

      // Determine overall success
      const hasAnyData = results.labelsData || results.prioritiesData || results.feedbackData;
      results.success = hasAnyData && results.errors.length === 0;

      const duration = timer.stop();

      if (results.success) {
        logger.logSuccess('All data extractions completed successfully', { duration });
      } else {
        logger.warn('Data extraction completed with some errors', { 
          errors: results.errors,
          duration 
        });
      }

      return results;

    } catch (error) {
      timer.stop();
      logger.logError('Failed to extract all data', error);
      throw error;
    }
  }

  /**
   * Save extracted data to files
   * @param {Object} extractedData - All extracted data
   * @param {Object} dateRange - Date range for the extraction
   * @returns {Object} File save results
   */
  async saveExtractedData(extractedData, dateRange) {
    try {
      logger.logStep('Saving extracted data to files');

      const saveResults = {};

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
      logger.logError('Failed to save extracted data', error);
      throw error;
    }
  }
}

export default PlainAnalyticsExtractor;
