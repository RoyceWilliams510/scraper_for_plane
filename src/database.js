import { createClient } from '@supabase/supabase-js';
import { config } from './config.js';
import logger from './logger.js';

/**
 * Database client for Supabase integration
 */
export class DatabaseClient {
  constructor() {
    this.supabase = null;
    this.isConnected = false;
  }

  /**
   * Initialize Supabase client
   */
  async initialize() {
    try {
      if (!config.database.supabaseUrl || !config.database.supabaseServiceRoleKey) {
        throw new Error('Supabase URL and Service Role Key are required');
      }

      this.supabase = createClient(
        config.database.supabaseUrl,
        config.database.supabaseServiceRoleKey,
        {
          auth: {
            autoRefreshToken: false,
            persistSession: false,
          },
        }
      );

      // Test connection
      const { data, error } = await this.supabase
        .from('weeks')
        .select('count', { count: 'exact', head: true });

      if (error && error.code !== 'PGRST116') { // PGRST116 is "table not found" which is ok
        throw error;
      }

      this.isConnected = true;
      logger.logSuccess('Database connection established');
      
      return true;
    } catch (error) {
      logger.logError('Failed to initialize database connection', error);
      throw error;
    }
  }

  /**
   * Insert a new week record
   * @param {Object} weekData - Week data to insert
   * @returns {Object} Inserted week record with ID
   */
  async insertWeek(weekData) {
    try {
      logger.logStep('Inserting week record', weekData);

      const { data, error } = await this.supabase
        .from('weeks')
        .insert([weekData])
        .select()
        .single();

      if (error) {
        throw error;
      }

      logger.logSuccess('Week record inserted', { weekId: data.id });
      return data;
    } catch (error) {
      logger.logError('Failed to insert week record', error, weekData);
      throw error;
    }
  }

  /**
   * Insert priority breakdown records
   * @param {Array} priorityBreakdowns - Array of priority breakdown data
   * @returns {Array} Inserted priority breakdown records
   */
  async insertPriorityBreakdowns(priorityBreakdowns) {
    try {
      logger.logStep('Inserting priority breakdown records', { count: priorityBreakdowns.length });

      const { data, error } = await this.supabase
        .from('priority_breakdowns')
        .insert(priorityBreakdowns)
        .select();

      if (error) {
        throw error;
      }

      logger.logSuccess('Priority breakdown records inserted', { count: data.length });
      return data;
    } catch (error) {
      logger.logError('Failed to insert priority breakdown records', error, { priorityBreakdowns });
      throw error;
    }
  }

  /**
   * Get the next week number
   * @returns {number} Next week number
   */
  async getNextWeekNumber() {
    try {
      const { count, error } = await this.supabase
        .from('weeks')
        .select('*', { count: 'exact', head: true });

      if (error) {
        throw error;
      }

      const nextWeekNumber = (count || 0) + 1;
      logger.debug('Next week number calculated', { count, nextWeekNumber });
      
      return nextWeekNumber;
    } catch (error) {
      logger.logError('Failed to get next week number', error);
      throw error;
    }
  }

  /**
   * Check if week already exists for given date range
   * @param {Date} startDate - Week start date
   * @param {Date} endDate - Week end date
   * @returns {Object|null} Existing week record or null
   */
  async findExistingWeek(startDate, endDate) {
    try {
      const startDateStr = startDate.toISOString().split('T')[0];
      const endDateStr = endDate.toISOString().split('T')[0];

      const { data, error } = await this.supabase
        .from('weeks')
        .select('*')
        .eq('week_starting', startDateStr)
        .eq('week_ending', endDateStr)
        .maybeSingle();

      if (error) {
        throw error;
      }

      if (data) {
        logger.debug('Found existing week record', { weekId: data.id, startDate: startDateStr, endDate: endDateStr });
      }

      return data;
    } catch (error) {
      logger.logError('Failed to check for existing week', error);
      throw error;
    }
  }

  /**
   * Update existing week record
   * @param {number} weekId - Week ID to update
   * @param {Object} updateData - Data to update
   * @returns {Object} Updated week record
   */
  async updateWeek(weekId, updateData) {
    try {
      logger.logStep('Updating week record', { weekId, updateData });

      const { data, error } = await this.supabase
        .from('weeks')
        .update(updateData)
        .eq('id', weekId)
        .select()
        .single();

      if (error) {
        throw error;
      }

      logger.logSuccess('Week record updated', { weekId: data.id });
      return data;
    } catch (error) {
      logger.logError('Failed to update week record', error, { weekId, updateData });
      throw error;
    }
  }

  /**
   * Delete existing priority breakdowns for a week
   * @param {number} weekId - Week ID
   * @returns {boolean} Success status
   */
  async deletePriorityBreakdowns(weekId) {
    try {
      logger.logStep('Deleting existing priority breakdowns', { weekId });

      const { error } = await this.supabase
        .from('priority_breakdowns')
        .delete()
        .eq('week_id', weekId);

      if (error) {
        throw error;
      }

      logger.logSuccess('Priority breakdowns deleted', { weekId });
      return true;
    } catch (error) {
      logger.logError('Failed to delete priority breakdowns', error, { weekId });
      throw error;
    }
  }

  /**
   * Execute database transaction for week and priority data
   * @param {Object} weekData - Week data
   * @param {Array} priorityBreakdowns - Priority breakdown data
   * @param {boolean} updateExisting - Whether to update existing records
   * @returns {Object} Transaction result
   */
  async executeWeekTransaction(weekData, priorityBreakdowns, updateExisting = false) {
    try {
      logger.logStep('Executing database transaction', {
        updateExisting,
        priorityCount: priorityBreakdowns.length,
      });

      let weekRecord;

      if (updateExisting) {
        // Update existing week
        weekRecord = await this.updateWeek(weekData.id, weekData);
        
        // Delete existing priority breakdowns
        await this.deletePriorityBreakdowns(weekRecord.id);
      } else {
        // Insert new week
        weekRecord = await this.insertWeek(weekData);
      }

      // Add week_id to priority breakdowns
      const priorityBreakdownsWithWeekId = priorityBreakdowns.map(breakdown => ({
        ...breakdown,
        week_id: weekRecord.id,
      }));

      // Insert priority breakdowns
      const priorityRecords = await this.insertPriorityBreakdowns(priorityBreakdownsWithWeekId);

      const result = {
        success: true,
        week: weekRecord,
        priorityBreakdowns: priorityRecords,
        operation: updateExisting ? 'update' : 'insert',
      };

      logger.logSuccess('Database transaction completed', {
        weekId: weekRecord.id,
        priorityCount: priorityRecords.length,
        operation: result.operation,
      });

      return result;
    } catch (error) {
      logger.logError('Database transaction failed', error);
      throw error;
    }
  }

  /**
   * Test database connection and schema
   * @returns {Object} Connection test result
   */
  async testConnection() {
    try {
      logger.logStep('Testing database connection and schema');

      const tests = [];

      // Test weeks table
      try {
        const { error: weeksError } = await this.supabase
          .from('weeks')
          .select('count', { count: 'exact', head: true });
        
        tests.push({
          table: 'weeks',
          status: weeksError ? 'error' : 'success',
          error: weeksError?.message,
        });
      } catch (error) {
        tests.push({
          table: 'weeks',
          status: 'error',
          error: error.message,
        });
      }

      // Test priority_breakdowns table
      try {
        const { error: priorityError } = await this.supabase
          .from('priority_breakdowns')
          .select('count', { count: 'exact', head: true });
        
        tests.push({
          table: 'priority_breakdowns',
          status: priorityError ? 'error' : 'success',
          error: priorityError?.message,
        });
      } catch (error) {
        tests.push({
          table: 'priority_breakdowns',
          status: 'error',
          error: error.message,
        });
      }

      const allSuccess = tests.every(test => test.status === 'success');
      
      const result = {
        connected: this.isConnected,
        tablesAccessible: allSuccess,
        tests,
      };

      if (allSuccess) {
        logger.logSuccess('Database connection test passed');
      } else {
        logger.warn('Database connection test had issues', result);
      }

      return result;
    } catch (error) {
      logger.logError('Database connection test failed', error);
      throw error;
    }
  }

  /**
   * Close database connection
   */
  async close() {
    try {
      if (this.supabase) {
        // Supabase client doesn't need explicit closing
        this.supabase = null;
        this.isConnected = false;
        logger.logSuccess('Database connection closed');
      }
    } catch (error) {
      logger.logError('Failed to close database connection', error);
    }
  }
}

export default DatabaseClient;
