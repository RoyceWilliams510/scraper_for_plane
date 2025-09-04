import { config } from './config.js';
import logger from './logger.js';
import { DateUtils } from './utils.js';

/**
 * Data processor for Plain.app analytics data
 * Handles calculations and data transformation for database insertion
 */
export class DataProcessor {
  constructor() {
    this.priorityMapping = {
      'Low': 'P3',
      'Normal': 'P2', 
      'High': 'P1',
      'Urgent': 'P0',
    };

    this.priorityGoals = {
      'P0': { resolution: 60, firstResponse: 15, csat: 95 },
      'P1': { resolution: 180, firstResponse: 60, csat: 95 },
      'P2': { resolution: 1440, firstResponse: 120, csat: 90 },
      'P3': { resolution: 1440, firstResponse: 180, csat: 90 },
    };
  }

  /**
   * Process all scraped data and prepare for database insertion
   * @param {Object} scrapedData - All scraped data from different sources
   * @param {Object} dateRange - Date range for the data
   * @returns {Object} Processed data ready for database insertion
   */
  async processAllData(scrapedData, dateRange) {
    try {
      logger.logStep('Processing all scraped data for database insertion');

      const { labelsData, prioritiesData, feedbackData } = scrapedData;

      // Process labels data (Lexi metrics)
      const lexiMetrics = this.processLabelsData(labelsData);

      // Process priorities data
      const priorityMetrics = this.processPrioritiesData(prioritiesData);

      // Process feedback data with priority mapping
      const feedbackMetrics = this.processFeedbackData(feedbackData);

      // Calculate derived metrics
      const calculations = this.calculateDerivedMetrics(lexiMetrics, priorityMetrics, feedbackMetrics);

      // Prepare week record
      const weekRecord = this.prepareWeekRecord(dateRange, calculations);

      // Prepare priority breakdown records
      const priorityBreakdowns = this.preparePriorityBreakdowns(priorityMetrics, feedbackMetrics);

      const result = {
        weekRecord,
        priorityBreakdowns,
        rawData: {
          lexiMetrics,
          priorityMetrics,
          feedbackMetrics,
          calculations,
        },
      };

      logger.logSuccess('Data processing completed', {
        weekRecord: !!weekRecord,
        priorityBreakdownCount: priorityBreakdowns.length,
      });

      return result;
    } catch (error) {
      logger.logError('Data processing failed', error);
      throw error;
    }
  }

  /**
   * Process labels data to extract Lexi metrics
   * @param {Array} labelsData - Raw labels data from scraping
   * @returns {Object} Processed Lexi metrics
   */
  processLabelsData(labelsData) {
    try {
      logger.logStep('Processing labels data for Lexi metrics');

      const lexiMetrics = {
        replied: 0,
        ignored: 0,
        handedOff: 0,
      };

      if (!labelsData || !Array.isArray(labelsData)) {
        logger.warn('No labels data provided, using default values');
        return lexiMetrics;
      }

      // Extract Lexi metrics from labels data
      labelsData.forEach(item => {
        const label = item.label?.toLowerCase() || '';
        const count = parseInt(item.count) || 0;

        if (label.includes('lexi') && label.includes('replied')) {
          lexiMetrics.replied += count;
        } else if (label.includes('lexi') && label.includes('ignored')) {
          lexiMetrics.ignored += count;
        } else if (label.includes('lexi') && label.includes('handed off')) {
          lexiMetrics.handedOff += count;
        }
      });

      logger.logSuccess('Labels data processed', lexiMetrics);
      return lexiMetrics;
    } catch (error) {
      logger.logError('Failed to process labels data', error);
      throw error;
    }
  }

  /**
   * Process priorities data to extract detailed metrics per priority level
   * @param {Array} prioritiesData - Raw priorities data from scraping
   * @returns {Object} Processed priority metrics
   */
  processPrioritiesData(prioritiesData) {
    try {
      logger.logStep('Processing priorities data');

      const priorityMetrics = {
        Low: { volume: 0, medianFirstResponse: 0, medianResolution: 0 },
        Normal: { volume: 0, medianFirstResponse: 0, medianResolution: 0 },
        High: { volume: 0, medianFirstResponse: 0, medianResolution: 0 },
        Urgent: { volume: 0, medianFirstResponse: 0, medianResolution: 0 },
      };

      if (!prioritiesData || !Array.isArray(prioritiesData)) {
        logger.warn('No priorities data provided, using default values');
        return priorityMetrics;
      }

      // Extract priority metrics
      prioritiesData.forEach(item => {
        const priority = item.priority || '';
        const volume = parseInt(item.volume || item.count) || 0;
        const medianFirstResponse = parseFloat(item.medianFirstResponse || item.median_first_response) || 0;
        const medianResolution = parseFloat(item.medianResolution || item.median_resolution) || 0;

        if (priorityMetrics[priority]) {
          priorityMetrics[priority] = {
            volume,
            medianFirstResponse,
            medianResolution,
          };
        }
      });

      logger.logSuccess('Priorities data processed', priorityMetrics);
      return priorityMetrics;
    } catch (error) {
      logger.logError('Failed to process priorities data', error);
      throw error;
    }
  }

  /**
   * Process feedback data with priority mapping from thread drilling
   * @param {Array} feedbackData - Raw feedback data with priority information
   * @returns {Object} Processed feedback metrics by priority
   */
  processFeedbackData(feedbackData) {
    try {
      logger.logStep('Processing feedback data with priority mapping');

      const feedbackMetrics = {
        Low: { positive: 0, negative: 0, total: 0 },
        Normal: { positive: 0, negative: 0, total: 0 },
        High: { positive: 0, negative: 0, total: 0 },
        Urgent: { positive: 0, negative: 0, total: 0 },
      };

      if (!feedbackData || !Array.isArray(feedbackData)) {
        logger.warn('No feedback data provided, using default values');
        return feedbackMetrics;
      }

      // Process feedback with priority mapping
      feedbackData.forEach(item => {
        const sentiment = item.sentiment?.toLowerCase() || '';
        const priority = item.priority || 'Normal'; // Default to Normal if not specified
        
        if (feedbackMetrics[priority]) {
          feedbackMetrics[priority].total += 1;
          
          if (sentiment.includes('positive') || sentiment.includes('good') || sentiment.includes('satisfied')) {
            feedbackMetrics[priority].positive += 1;
          } else if (sentiment.includes('negative') || sentiment.includes('bad') || sentiment.includes('dissatisfied')) {
            feedbackMetrics[priority].negative += 1;
          }
          // Neutral sentiments are ignored as per requirements
        }
      });

      logger.logSuccess('Feedback data processed', feedbackMetrics);
      return feedbackMetrics;
    } catch (error) {
      logger.logError('Failed to process feedback data', error);
      throw error;
    }
  }

  /**
   * Calculate derived metrics based on processed data
   * @param {Object} lexiMetrics - Processed Lexi metrics
   * @param {Object} priorityMetrics - Processed priority metrics
   * @param {Object} feedbackMetrics - Processed feedback metrics
   * @returns {Object} Calculated derived metrics
   */
  calculateDerivedMetrics(lexiMetrics, priorityMetrics, feedbackMetrics) {
    try {
      logger.logStep('Calculating derived metrics');

      // Calculate total tickets by priority
      const totalTickets = {
        urgent: priorityMetrics.Urgent?.volume || 0,
        high: priorityMetrics.High?.volume || 0,
        normal: priorityMetrics.Normal?.volume || 0,
        low: priorityMetrics.Low?.volume || 0,
      };

      // Calculate totals
      const newTickets = totalTickets.urgent + totalTickets.high + totalTickets.normal + totalTickets.low;
      const avgNewTicketsDay = Math.floor((newTickets / 7) * 100) / 100; // Floor to 2 decimal places

      // Calculate not_slack = (new_tickets - (ignored + replied))
      const notSlack = newTickets - (lexiMetrics.ignored + lexiMetrics.replied);

      // Calculate deflected_ticket = replied - handed_off
      const deflectedTicket = lexiMetrics.replied - lexiMetrics.handedOff;

      // Calculate human_touch_percent = (not_slack - deflected_ticket) / not_slack
      const humanTouchPercent = notSlack > 0 ? ((notSlack - deflectedTicket) / notSlack) * 100 : 0;

      // Calculate ai_resolved_percent = 100 - human_touch_percent
      const aiResolvedPercent = 100 - humanTouchPercent;

      const calculations = {
        newTickets,
        avgNewTicketsDay,
        notSlack,
        deflectedTicket,
        humanTouchPercent: Math.floor(humanTouchPercent * 100) / 100, // Floor to 2 decimal places
        aiResolvedPercent: Math.floor(aiResolvedPercent * 100) / 100, // Floor to 2 decimal places
        p0Incidents: totalTickets.urgent,
        totalTickets,
      };

      logger.logSuccess('Derived metrics calculated', calculations);
      return calculations;
    } catch (error) {
      logger.logError('Failed to calculate derived metrics', error);
      throw error;
    }
  }

  /**
   * Prepare week record for database insertion
   * @param {Object} dateRange - Date range for the week
   * @param {Object} calculations - Calculated metrics
   * @returns {Object} Week record ready for database insertion
   */
  prepareWeekRecord(dateRange, calculations) {
    try {
      logger.logStep('Preparing week record for database insertion');

      const weekStarting = DateUtils.formatDate(dateRange.startDate, 'yyyy-MM-dd');
      const weekEnding = DateUtils.formatDate(dateRange.endDate, 'yyyy-MM-dd');

      const weekRecord = {
        week_starting: weekStarting,
        week_ending: weekEnding,
        // week_number will be calculated by database client
        p0_incidents: calculations.p0Incidents,
        new_tickets: calculations.newTickets,
        avg_new_tickets_day: calculations.avgNewTicketsDay,
        human_touch_percent: calculations.humanTouchPercent,
        ai_resolved_percent: calculations.aiResolvedPercent,
      };

      logger.logSuccess('Week record prepared', weekRecord);
      return weekRecord;
    } catch (error) {
      logger.logError('Failed to prepare week record', error);
      throw error;
    }
  }

  /**
   * Prepare priority breakdown records for database insertion
   * @param {Object} priorityMetrics - Processed priority metrics
   * @param {Object} feedbackMetrics - Processed feedback metrics
   * @returns {Array} Priority breakdown records ready for database insertion
   */
  preparePriorityBreakdowns(priorityMetrics, feedbackMetrics) {
    try {
      logger.logStep('Preparing priority breakdown records');

      const priorityBreakdowns = [];

      // Process each priority level
      Object.keys(this.priorityMapping).forEach(plainPriority => {
        const dbPriority = this.priorityMapping[plainPriority];
        const goals = this.priorityGoals[dbPriority];
        
        const priorityData = priorityMetrics[plainPriority] || { volume: 0, medianFirstResponse: 0, medianResolution: 0 };
        const feedbackData = feedbackMetrics[plainPriority] || { positive: 0, negative: 0, total: 0 };

        // Calculate positive CSAT percentage
        const positiveCsatPercent = feedbackData.total > 0 
          ? Math.floor((feedbackData.positive / feedbackData.total) * 10000) / 100 // Floor to 2 decimal places
          : 0;

        const breakdown = {
          priority: dbPriority,
          ticket_count: priorityData.volume,
          median_first_response: priorityData.medianFirstResponse,
          median_resolution_time: priorityData.medianResolution,
          resolution_goal: goals.resolution,
          first_response_goal: goals.firstResponse,
          csat_goal: goals.csat,
          positive_csat_percent: positiveCsatPercent,
        };

        priorityBreakdowns.push(breakdown);
      });

      logger.logSuccess('Priority breakdown records prepared', { count: priorityBreakdowns.length });
      return priorityBreakdowns;
    } catch (error) {
      logger.logError('Failed to prepare priority breakdown records', error);
      throw error;
    }
  }

  /**
   * Validate processed data before database insertion
   * @param {Object} processedData - Processed data to validate
   * @returns {Object} Validation result
   */
  validateProcessedData(processedData) {
    try {
      logger.logStep('Validating processed data');

      const errors = [];
      const warnings = [];

      const { weekRecord, priorityBreakdowns } = processedData;

      // Validate week record
      if (!weekRecord) {
        errors.push('Week record is missing');
      } else {
        if (!weekRecord.week_starting || !weekRecord.week_ending) {
          errors.push('Week start and end dates are required');
        }
        if (weekRecord.new_tickets < 0) {
          errors.push('New tickets count cannot be negative');
        }
        if (weekRecord.human_touch_percent < 0 || weekRecord.human_touch_percent > 100) {
          warnings.push('Human touch percentage is outside expected range (0-100)');
        }
      }

      // Validate priority breakdowns
      if (!priorityBreakdowns || priorityBreakdowns.length === 0) {
        errors.push('Priority breakdowns are missing');
      } else {
        priorityBreakdowns.forEach((breakdown, index) => {
          if (!breakdown.priority) {
            errors.push(`Priority breakdown ${index} is missing priority field`);
          }
          if (breakdown.ticket_count < 0) {
            errors.push(`Priority breakdown ${index} has negative ticket count`);
          }
          if (breakdown.positive_csat_percent < 0 || breakdown.positive_csat_percent > 100) {
            warnings.push(`Priority breakdown ${index} has CSAT percentage outside expected range`);
          }
        });
      }

      const result = {
        isValid: errors.length === 0,
        errors,
        warnings,
      };

      if (result.isValid) {
        logger.logSuccess('Data validation passed');
      } else {
        logger.warn('Data validation failed', result);
      }

      return result;
    } catch (error) {
      logger.logError('Data validation failed', error);
      throw error;
    }
  }

  /**
   * Generate summary report of processed data
   * @param {Object} processedData - Processed data
   * @returns {Object} Summary report
   */
  generateSummaryReport(processedData) {
    try {
      const { weekRecord, priorityBreakdowns, rawData } = processedData;

      const summary = {
        dateRange: {
          start: weekRecord.week_starting,
          end: weekRecord.week_ending,
        },
        totals: {
          newTickets: weekRecord.new_tickets,
          p0Incidents: weekRecord.p0_incidents,
          avgTicketsPerDay: weekRecord.avg_new_tickets_day,
        },
        automation: {
          humanTouchPercent: weekRecord.human_touch_percent,
          aiResolvedPercent: weekRecord.ai_resolved_percent,
        },
        priorities: priorityBreakdowns.map(p => ({
          priority: p.priority,
          ticketCount: p.ticket_count,
          csatPercent: p.positive_csat_percent,
          medianFirstResponse: p.median_first_response,
          medianResolution: p.median_resolution_time,
        })),
        lexiMetrics: rawData.lexiMetrics,
      };

      logger.logSuccess('Summary report generated');
      return summary;
    } catch (error) {
      logger.logError('Failed to generate summary report', error);
      throw error;
    }
  }
}

export default DataProcessor;
