import { z } from 'zod';
import { config, getPlainUrls } from './config.js';
import logger from './logger.js';
import { DateUtils, FileUtils, RetryUtils, ValidationUtils, PerformanceUtils } from './utils.js';

/**
 * Data extraction schemas for validation
 */
const PriorityDataSchema = z.object({
  priority: z.string(),
  count: z.number(),
  percentage: z.number().optional(),
  date: z.string().optional(),
});

const SurveyResponseSchema = z.object({
  question: z.string(),
  response: z.string(),
  rating: z.number().optional(),
  date: z.string().optional(),
  customer: z.string().optional(),
});

/**
 * Plain.app data extractor
 */
export class PlainDataExtractor {
  constructor(authenticator) {
    this.auth = authenticator;
    this.page = null;
    this.urls = getPlainUrls(config.plain.workspaceId);
  }

  /**
   * Initialize extractor
   */
  async initialize() {
    await this.auth.ensureAuthenticated();
    this.page = this.auth.getPage();
    logger.logStep('Data extractor initialized');
  }

  /**
   * Navigate to analytics page
   * @param {string} source - 'priorities' or 'surveys'
   */
  async navigateToAnalytics(source) {
    const url = this.urls[source === 'surveys' ? 'surveyResponses' : 'priorities'];
    
    logger.logStep(`Navigating to ${source} analytics`, { url });
    
    await this.page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });

    // Wait for the page to fully load
    await this.page.waitForLoadState('networkidle', { timeout: 15000 });
    
    logger.logSuccess(`Navigated to ${source} analytics page`);
  }

  /**
   * Set custom date range on the analytics page
   * @param {Object} dateRange - Date range object with startDate and endDate
   */
  async setDateRange(dateRange) {
    try {
      logger.logStep('Setting custom date range', {
        startDate: DateUtils.formatDate(dateRange.startDate),
        endDate: DateUtils.formatDate(dateRange.endDate),
      });

      // Look for date range selector
      await this.page.act({
        action: 'Click on the date range selector or date picker',
      });

      // Wait for date picker to appear
      await RetryUtils.sleep(1000);

      // Try to find and click custom date range option
      await this.page.act({
        action: 'Click on custom date range or custom option',
      });

      await RetryUtils.sleep(500);

      // Set start date
      const startDateStr = DateUtils.formatDate(dateRange.startDate, 'MM/dd/yyyy');
      await this.page.act({
        action: `Set the start date to ${startDateStr}`,
      });

      await RetryUtils.sleep(500);

      // Set end date
      const endDateStr = DateUtils.formatDate(dateRange.endDate, 'MM/dd/yyyy');
      await this.page.act({
        action: `Set the end date to ${endDateStr}`,
      });

      await RetryUtils.sleep(500);

      // Apply the date range
      await this.page.act({
        action: 'Click apply or confirm to set the date range',
      });

      // Wait for data to reload
      await this.page.waitForLoadState('networkidle', { timeout: 15000 });

      logger.logSuccess('Date range set successfully');
      
      // Take screenshot for verification
      await this.page.screenshot({ path: 'debug-date-range-set.png' });
      
    } catch (error) {
      logger.logError('Failed to set date range', error);
      
      // Try alternative approach - look for specific date inputs
      try {
        logger.logStep('Trying alternative date range approach');
        
        // Look for start date input
        await this.page.act({
          action: `Type ${DateUtils.formatDate(dateRange.startDate)} in the start date field`,
        });

        await RetryUtils.sleep(500);

        // Look for end date input
        await this.page.act({
          action: `Type ${DateUtils.formatDate(dateRange.endDate)} in the end date field`,
        });

        await RetryUtils.sleep(1000);

        // Submit or apply
        await this.page.act({
          action: 'Press Enter or click submit to apply the date range',
        });

        await this.page.waitForLoadState('networkidle', { timeout: 10000 });
        logger.logSuccess('Date range set using alternative method');
        
      } catch (altError) {
        logger.logError('Alternative date range method also failed', altError);
        throw new Error(`Failed to set date range: ${error.message}`);
      }
    }
  }

  /**
   * Extract priorities data from the analytics page
   * @param {Object} dateRange - Date range for the data
   * @returns {Array} Extracted priorities data
   */
  async extractPrioritiesData(dateRange) {
    try {
      logger.logStep('Extracting priorities data');

      // First, try to extract data using Stagehand's extract method
      const extractedData = await this.page.extract({
        instruction: 'Extract all priority data from the table including priority names, counts, and percentages',
        schema: z.object({
          priorities: z.array(PriorityDataSchema),
          totalCount: z.number().optional(),
          dateRange: z.string().optional(),
        }),
      });

      if (extractedData && extractedData.priorities && extractedData.priorities.length > 0) {
        logger.logSuccess('Priorities data extracted using AI', { 
          recordCount: extractedData.priorities.length 
        });
        return extractedData.priorities;
      }

      // Fallback: Try to find and extract table data manually
      logger.logStep('Trying manual table extraction');
      
      const tableData = await this.page.evaluate(() => {
        const tables = document.querySelectorAll('table');
        const data = [];
        
        for (const table of tables) {
          const rows = table.querySelectorAll('tr');
          
          for (let i = 1; i < rows.length; i++) { // Skip header row
            const cells = rows[i].querySelectorAll('td, th');
            if (cells.length >= 2) {
              const priority = cells[0]?.textContent?.trim() || '';
              const countText = cells[1]?.textContent?.trim() || '0';
              const count = parseInt(countText.replace(/[^\d]/g, '')) || 0;
              
              let percentage = null;
              if (cells[2]) {
                const percentText = cells[2]?.textContent?.trim() || '';
                const percentMatch = percentText.match(/(\d+(?:\.\d+)?)%/);
                if (percentMatch) {
                  percentage = parseFloat(percentMatch[1]);
                }
              }

              if (priority && count > 0) {
                data.push({
                  priority,
                  count,
                  percentage,
                  date: new Date().toISOString().split('T')[0],
                });
              }
            }
          }
        }
        
        return data;
      });

      if (tableData && tableData.length > 0) {
        logger.logSuccess('Priorities data extracted manually', { 
          recordCount: tableData.length 
        });
        return tableData;
      }

      throw new Error('No priorities data found on the page');

    } catch (error) {
      logger.logError('Failed to extract priorities data', error);
      
      // Take screenshot for debugging
      await this.page.screenshot({ path: 'debug-priorities-extraction-failed.png' });
      
      throw error;
    }
  }

  /**
   * Extract survey responses data from the analytics page
   * @param {Object} dateRange - Date range for the data
   * @returns {Array} Extracted survey responses data
   */
  async extractSurveyData(dateRange) {
    try {
      logger.logStep('Extracting survey responses data');

      // First, try to extract data using Stagehand's extract method
      const extractedData = await this.page.extract({
        instruction: 'Extract all survey response data including questions, responses, ratings, and customer information',
        schema: z.object({
          responses: z.array(SurveyResponseSchema),
          totalResponses: z.number().optional(),
          averageRating: z.number().optional(),
        }),
      });

      if (extractedData && extractedData.responses && extractedData.responses.length > 0) {
        logger.logSuccess('Survey data extracted using AI', { 
          recordCount: extractedData.responses.length 
        });
        return extractedData.responses;
      }

      // Fallback: Try to find and extract table/list data manually
      logger.logStep('Trying manual survey data extraction');
      
      const surveyData = await this.page.evaluate(() => {
        const data = [];
        
        // Look for various possible survey data structures
        const tables = document.querySelectorAll('table');
        const lists = document.querySelectorAll('ul, ol');
        const cards = document.querySelectorAll('[class*="card"], [class*="response"], [class*="survey"]');
        
        // Try tables first
        for (const table of tables) {
          const rows = table.querySelectorAll('tr');
          
          for (let i = 1; i < rows.length; i++) {
            const cells = rows[i].querySelectorAll('td, th');
            if (cells.length >= 2) {
              const question = cells[0]?.textContent?.trim() || '';
              const response = cells[1]?.textContent?.trim() || '';
              
              let rating = null;
              let customer = null;
              
              if (cells[2]) {
                const ratingText = cells[2]?.textContent?.trim() || '';
                const ratingMatch = ratingText.match(/(\d+(?:\.\d+)?)/);
                if (ratingMatch) {
                  rating = parseFloat(ratingMatch[1]);
                }
              }
              
              if (cells[3]) {
                customer = cells[3]?.textContent?.trim() || '';
              }

              if (question && response) {
                data.push({
                  question,
                  response,
                  rating,
                  customer,
                  date: new Date().toISOString().split('T')[0],
                });
              }
            }
          }
        }
        
        // If no table data, try to find survey cards or items
        if (data.length === 0) {
          for (const card of cards) {
            const questionEl = card.querySelector('[class*="question"], h3, h4, .title');
            const responseEl = card.querySelector('[class*="response"], [class*="answer"], p');
            const ratingEl = card.querySelector('[class*="rating"], [class*="score"]');
            
            if (questionEl && responseEl) {
              const question = questionEl.textContent?.trim() || '';
              const response = responseEl.textContent?.trim() || '';
              
              let rating = null;
              if (ratingEl) {
                const ratingText = ratingEl.textContent?.trim() || '';
                const ratingMatch = ratingText.match(/(\d+(?:\.\d+)?)/);
                if (ratingMatch) {
                  rating = parseFloat(ratingMatch[1]);
                }
              }
              
              data.push({
                question,
                response,
                rating,
                customer: null,
                date: new Date().toISOString().split('T')[0],
              });
            }
          }
        }
        
        return data;
      });

      if (surveyData && surveyData.length > 0) {
        logger.logSuccess('Survey data extracted manually', { 
          recordCount: surveyData.length 
        });
        return surveyData;
      }

      throw new Error('No survey response data found on the page');

    } catch (error) {
      logger.logError('Failed to extract survey data', error);
      
      // Take screenshot for debugging
      await this.page.screenshot({ path: 'debug-survey-extraction-failed.png' });
      
      throw error;
    }
  }

  /**
   * Export data from the page (look for export buttons)
   * @param {string} source - Data source type
   * @returns {string|null} Downloaded file path or null
   */
  async exportData(source) {
    try {
      logger.logStep(`Looking for export functionality for ${source}`);

      // Look for export buttons or download options
      const exportActions = [
        'Click the export button',
        'Click the download button',
        'Click export to CSV',
        'Click download CSV',
        'Click export data',
        'Right-click on the table and select export',
      ];

      for (const action of exportActions) {
        try {
          await this.page.act({ action });
          
          // Wait for download to potentially start
          await RetryUtils.sleep(3000);
          
          logger.logSuccess(`Export action completed: ${action}`);
          
          // Note: In a real implementation, you'd need to handle file downloads
          // This would require setting up download handling in Playwright
          return `exported_${source}_data.csv`; // Placeholder
          
        } catch (actionError) {
          logger.debug(`Export action failed: ${action}`, actionError);
          continue;
        }
      }

      logger.warn('No export functionality found');
      return null;

    } catch (error) {
      logger.logError('Export operation failed', error);
      return null;
    }
  }

  /**
   * Extract data from a specific source
   * @param {string} source - 'priorities' or 'surveys'
   * @param {Object} dateRange - Date range for extraction
   * @returns {Object} Extraction result
   */
  async extractFromSource(source, dateRange) {
    const timer = PerformanceUtils.createTimer(`extract-${source}`);
    
    try {
      logger.logSessionStart(this.auth.getSessionId(), source, {
        startDate: DateUtils.formatDate(dateRange.startDate),
        endDate: DateUtils.formatDate(dateRange.endDate),
      });

      // Validate date range
      const validation = ValidationUtils.validateDateRange(dateRange);
      if (!validation.isValid) {
        throw new Error(`Invalid date range: ${validation.errors.join(', ')}`);
      }

      // Navigate to the appropriate analytics page
      await this.navigateToAnalytics(source);

      // Set the date range
      await this.setDateRange(dateRange);

      // Extract data based on source type
      let extractedData;
      if (source === 'priorities') {
        extractedData = await this.extractPrioritiesData(dateRange);
      } else if (source === 'surveys') {
        extractedData = await this.extractSurveyData(dateRange);
      } else {
        throw new Error(`Unknown source: ${source}`);
      }

      // Validate extracted data
      const dataValidation = ValidationUtils.validateData(extractedData);
      if (!dataValidation.isValid) {
        throw new Error(`Data validation failed: ${dataValidation.errors.join(', ')}`);
      }

      // Log warnings if any
      if (dataValidation.warnings.length > 0) {
        dataValidation.warnings.forEach(warning => {
          logger.warn('Data validation warning', { warning });
        });
      }

      // Try to export data if possible
      const exportedFile = await this.exportData(source);

      // Generate filename and save data
      const filename = FileUtils.generateFilename(source, dateRange);
      const filePath = FileUtils.getExportPath(filename);

      // Save data to file
      const saveResult = await FileUtils.saveToCsv(extractedData, filePath);

      // Save metadata
      const metadata = {
        source,
        dateRange: {
          startDate: DateUtils.formatDate(dateRange.startDate),
          endDate: DateUtils.formatDate(dateRange.endDate),
        },
        extractedAt: new Date().toISOString(),
        recordCount: extractedData.length,
        sessionId: this.auth.getSessionId(),
        exportedFile,
        validation: dataValidation,
      };

      await FileUtils.saveMetadata(metadata, filePath);

      const duration = timer.stop();
      const result = {
        success: true,
        source,
        filePath,
        recordCount: extractedData.length,
        duration,
        metadata,
        data: extractedData,
      };

      logger.logSessionEnd(this.auth.getSessionId(), source, result);
      
      return result;

    } catch (error) {
      const duration = timer.stop();
      const result = {
        success: false,
        source,
        error: error.message,
        duration,
        recordCount: 0,
      };

      logger.logSessionEnd(this.auth.getSessionId(), source, result);
      throw error;
    }
  }

  /**
   * Extract data from both sources
   * @param {Object} dateRange - Date range for extraction
   * @returns {Object} Combined extraction results
   */
  async extractAll(dateRange) {
    const results = {
      priorities: null,
      surveys: null,
      success: false,
      errors: [],
    };

    // Extract priorities data
    try {
      results.priorities = await this.extractFromSource('priorities', dateRange);
      logger.logSuccess('Priorities extraction completed');
    } catch (error) {
      logger.logError('Priorities extraction failed', error);
      results.errors.push(`Priorities: ${error.message}`);
    }

    // Extract survey data
    try {
      results.surveys = await this.extractFromSource('surveys', dateRange);
      logger.logSuccess('Survey extraction completed');
    } catch (error) {
      logger.logError('Survey extraction failed', error);
      results.errors.push(`Surveys: ${error.message}`);
    }

    // Determine overall success
    results.success = (results.priorities?.success || results.surveys?.success) && results.errors.length === 0;

    if (results.success) {
      logger.logSuccess('All extractions completed successfully');
    } else {
      logger.warn('Some extractions failed', { errors: results.errors });
    }

    return results;
  }
}

export default PlainDataExtractor;
