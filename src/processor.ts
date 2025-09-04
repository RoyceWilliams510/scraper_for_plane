import { config } from './config.js';
import logger from './logger.js';
import { DateUtils } from './utils.js';
import type { 
  LabelsData, 
  PrioritiesData, 
  FeedbackData, 
  ExtractedData,
  WeekRecord, 
  PriorityBreakdown, 
  ProcessedData,
  ProcessingResult,
  ValidationResult,
  SummaryReport,
  DateRange
} from './types.js';

// Internal interfaces for processing
interface LexiMetrics {
  replied: number;
  ignored: number;
  handedOff: number;
}

interface PriorityMetrics {
  [key: string]: {
    volume: number;
    medianFirstResponse: number;
    medianResolution: number;
  };
}

interface FeedbackMetrics {
  [key: string]: {
    positive: number;
    negative: number;
    total: number;
  };
}

interface CalculatedMetrics {
  newTickets: number;
  avgNewTicketsDay: number;
  notSlack: number;
  deflectedTicket: number;
  humanTouchPercent: number;
  aiResolvedPercent: number;
  p0Incidents: number;
  totalTickets: {
    urgent: number;
    high: number;
    normal: number;
    low: number;
  };
}

interface PriorityGoals {
  resolution: number;
  firstResponse: number;
  csat: number;
}

/**
 * Data processor for Plain.app analytics data
 * Handles calculations and data transformation for database insertion
 */
export class DataProcessor {
  private priorityMapping: Record<string, string>;
  private priorityGoals: Record<string, PriorityGoals>;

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
   */
  async processAllData(scrapedData: ExtractedData, dateRange: DateRange): Promise<ProcessingResult> {
    try {
      logger.logStep('Processing all scraped data for database insertion');

      const { labelsData, prioritiesData, feedbackData } = scrapedData;

      // Process labels data (Lexi metrics)
      const lexiMetrics = this.processLabelsData(labelsData || []);

      // Process priorities data
      const priorityMetrics = this.processPrioritiesData(prioritiesData || []);

      // Process feedback data with priority mapping
      const feedbackMetrics = this.processFeedbackData(feedbackData || []);

      // Calculate derived metrics
      const calculations = this.calculateDerivedMetrics(lexiMetrics, priorityMetrics, feedbackMetrics);

      // Prepare week record
      const weekRecord = this.prepareWeekRecord(dateRange, calculations);

      // Prepare priority breakdown records
      const priorityBreakdowns = this.preparePriorityBreakdowns(priorityMetrics, feedbackMetrics);

      const processedData: any = {
        weekRecord,
        priorityBreakdowns,
      };

      // Validate processed data
      const validation = this.validateProcessedData(processedData);

      // Generate summary report
      const summaryReport = this.generateSummaryReport({
        weekRecord,
        priorityBreakdowns,
        rawData: {
          lexiMetrics,
          priorityMetrics,
          feedbackMetrics,
          calculations,
        },
      });

      const result: ProcessingResult = {
        success: validation.isValid,
        processedData,
        validation,
        summaryReport,
        errors: validation.errors,
      };

      logger.logSuccess('Data processing completed', {
        weekRecord: !!weekRecord,
        priorityBreakdownCount: priorityBreakdowns.length,
        isValid: validation.isValid,
      });

      return result;
    } catch (error) {
      logger.logError('Data processing failed', error as Error);
      throw error;
    }
  }

  /**
   * Process labels data to extract Lexi metrics
   */
  processLabelsData(labelsData: LabelsData[]): LexiMetrics {
    try {
      logger.logStep('Processing labels data for Lexi metrics');

      const lexiMetrics: LexiMetrics = {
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
        const count = parseInt(String(item.count)) || 0;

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
      logger.logError('Failed to process labels data', error as Error);
      throw error;
    }
  }

  /**
   * Process priorities data to extract detailed metrics per priority level
   */
  processPrioritiesData(prioritiesData: PrioritiesData[]): PriorityMetrics {
    try {
      logger.logStep('Processing priorities data');

      const priorityMetrics: PriorityMetrics = {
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
        const volume = parseInt(String(item.volume)) || 0;
        const medianFirstResponse = this.parseTimeString(item.medFirstResponseTime) || 0;
        const medianResolution = this.parseTimeString(item.medResolutionTime) || 0;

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
      logger.logError('Failed to process priorities data', error as Error);
      throw error;
    }
  }

  /**
   * Process feedback data with priority mapping from thread drilling
   */
  processFeedbackData(feedbackData: FeedbackData[]): FeedbackMetrics {
    try {
      logger.logStep('Processing feedback data with priority mapping');

      const feedbackMetrics: FeedbackMetrics = {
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
      logger.logError('Failed to process feedback data', error as Error);
      throw error;
    }
  }

  /**
   * Calculate derived metrics based on processed data
   */
  calculateDerivedMetrics(lexiMetrics: LexiMetrics, priorityMetrics: PriorityMetrics, feedbackMetrics: FeedbackMetrics): CalculatedMetrics {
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

      const calculations: CalculatedMetrics = {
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
      logger.logError('Failed to calculate derived metrics', error as Error);
      throw error;
    }
  }

  /**
   * Prepare week record for database insertion
   */
  prepareWeekRecord(dateRange: DateRange, calculations: CalculatedMetrics): Omit<WeekRecord, 'id' | 'created_at' | 'updated_at'> {
    try {
      logger.logStep('Preparing week record for database insertion');

      const startDate = DateUtils.formatDate(dateRange.startDate, 'yyyy-MM-dd');
      const endDate = DateUtils.formatDate(dateRange.endDate, 'yyyy-MM-dd');

      const weekRecord: Omit<WeekRecord, 'id' | 'created_at' | 'updated_at'> = {
        week_number: 0, // Will be calculated by database client
        start_date: startDate,
        end_date: endDate,
        new_tickets: calculations.newTickets,
        p0_incidents: calculations.p0Incidents,
        avg_tickets_per_day: calculations.avgNewTicketsDay,
        not_slack: calculations.notSlack,
        deflected_ticket: calculations.deflectedTicket,
        human_touch_percent: calculations.humanTouchPercent,
        ai_resolved_percent: calculations.aiResolvedPercent,
        lexi_replied: 0, // Will be set from lexiMetrics if needed
        lexi_ignored: 0, // Will be set from lexiMetrics if needed
        lexi_handed_off: 0, // Will be set from lexiMetrics if needed
      };

      logger.logSuccess('Week record prepared', weekRecord);
      return weekRecord;
    } catch (error) {
      logger.logError('Failed to prepare week record', error as Error);
      throw error;
    }
  }

  /**
   * Prepare priority breakdown records for database insertion
   */
  preparePriorityBreakdowns(priorityMetrics: PriorityMetrics, feedbackMetrics: FeedbackMetrics): Omit<PriorityBreakdown, 'id' | 'created_at' | 'week_id'>[] {
    try {
      logger.logStep('Preparing priority breakdown records');

      const priorityBreakdowns: Omit<PriorityBreakdown, 'id' | 'created_at' | 'week_id'>[] = [];

      // Process each priority level
      Object.keys(this.priorityMapping).forEach(plainPriority => {
        const dbPriority = this.priorityMapping[plainPriority];
        const goals = this.priorityGoals[dbPriority];
        
        const priorityData = priorityMetrics[plainPriority] || { volume: 0, medianFirstResponse: 0, medianResolution: 0 };
        const feedbackData = feedbackMetrics[plainPriority] || { positive: 0, negative: 0, total: 0 };

        // Calculate positive CSAT percentage
        const csatPercent = feedbackData.total > 0 
          ? Math.floor((feedbackData.positive / feedbackData.total) * 10000) / 100 // Floor to 2 decimal places
          : 0;

        const breakdown: Omit<PriorityBreakdown, 'id' | 'created_at' | 'week_id'> = {
          priority: dbPriority,
          ticket_count: priorityData.volume,
          med_first_response_time: this.formatTimeForDatabase(priorityData.medianFirstResponse),
          med_resolution_time: this.formatTimeForDatabase(priorityData.medianResolution),
          csat_percent: csatPercent,
          positive_sentiment_count: feedbackData.positive,
          negative_sentiment_count: feedbackData.negative,
        };

        priorityBreakdowns.push(breakdown);
      });

      logger.logSuccess('Priority breakdown records prepared', { count: priorityBreakdowns.length });
      return priorityBreakdowns;
    } catch (error) {
      logger.logError('Failed to prepare priority breakdown records', error as Error);
      throw error;
    }
  }

  /**
   * Validate processed data before database insertion
   */
  validateProcessedData(processedData: ProcessedData): ValidationResult {
    try {
      logger.logStep('Validating processed data');

      const errors: string[] = [];
      const warnings: string[] = [];

      const { weekRecord, priorityBreakdowns } = processedData;

      // Validate week record
      if (!weekRecord) {
        errors.push('Week record is missing');
      } else {
        if (!weekRecord.start_date || !weekRecord.end_date) {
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
          if (breakdown.csat_percent < 0 || breakdown.csat_percent > 100) {
            warnings.push(`Priority breakdown ${index} has CSAT percentage outside expected range`);
          }
        });
      }

      const result: ValidationResult = {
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
      logger.logError('Data validation failed', error as Error);
      throw error;
    }
  }

  /**
   * Generate summary report of processed data
   */
  generateSummaryReport(data: {
    weekRecord: Omit<WeekRecord, 'id' | 'created_at' | 'updated_at'>;
    priorityBreakdowns: Omit<PriorityBreakdown, 'id' | 'created_at' | 'week_id'>[];
    rawData: {
      lexiMetrics: LexiMetrics;
      priorityMetrics: PriorityMetrics;
      feedbackMetrics: FeedbackMetrics;
      calculations: CalculatedMetrics;
    };
  }): SummaryReport {
    try {
      const { weekRecord, priorityBreakdowns, rawData } = data;

      const summary: SummaryReport = {
        dateRange: {
          start: weekRecord.start_date,
          end: weekRecord.end_date,
        },
        totals: {
          newTickets: weekRecord.new_tickets,
          p0Incidents: weekRecord.p0_incidents,
          avgTicketsPerDay: weekRecord.avg_tickets_per_day,
        },
        automation: {
          humanTouchPercent: weekRecord.human_touch_percent,
          aiResolvedPercent: weekRecord.ai_resolved_percent,
        },
        priorities: priorityBreakdowns.map(p => ({
          priority: p.priority,
          ticketCount: p.ticket_count,
          csatPercent: p.csat_percent,
        })),
        lexiMetrics: rawData.lexiMetrics,
      };

      logger.logSuccess('Summary report generated');
      return summary;
    } catch (error) {
      logger.logError('Failed to generate summary report', error as Error);
      throw error;
    }
  }

  /**
   * Parse time string to minutes (helper method)
   */
  private parseTimeString(timeStr: string): number {
    if (!timeStr) return 0;
    
    // Handle various time formats (e.g., "2h 30m", "90m", "1.5h")
    const str = timeStr.toLowerCase().replace(/\s+/g, '');
    
    let totalMinutes = 0;
    
    // Extract hours
    const hoursMatch = str.match(/(\d+(?:\.\d+)?)h/);
    if (hoursMatch) {
      totalMinutes += parseFloat(hoursMatch[1]) * 60;
    }
    
    // Extract minutes
    const minutesMatch = str.match(/(\d+(?:\.\d+)?)m/);
    if (minutesMatch) {
      totalMinutes += parseFloat(minutesMatch[1]);
    }
    
    // If no units found, assume it's already in minutes
    if (!hoursMatch && !minutesMatch) {
      totalMinutes = parseFloat(str) || 0;
    }
    
    return Math.round(totalMinutes);
  }

  /**
   * Format time for database storage (helper method)
   */
  private formatTimeForDatabase(minutes: number): string {
    if (minutes === 0) return '0m';
    
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    
    if (hours > 0 && remainingMinutes > 0) {
      return `${hours}h ${remainingMinutes}m`;
    } else if (hours > 0) {
      return `${hours}h`;
    } else {
      return `${remainingMinutes}m`;
    }
  }
}

export default DataProcessor;
