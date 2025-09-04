import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { config } from './config.js';
import logger from './logger.js';
import type { WeekRecord, PriorityBreakdown, DatabaseResult, DatabaseTestResult } from './types.js';

/**
 * Database client for Supabase integration
 */
export class DatabaseClient {
  private supabase: SupabaseClient | null = null;
  private isConnected: boolean = false;

  /**
   * Initialize Supabase client
   */
  async initialize(): Promise<boolean> {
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
      logger.logError('Failed to initialize database connection', error as Error);
      throw error;
    }
  }

  /**
   * Insert a new week record
   */
  async insertWeek(weekData: Omit<WeekRecord, 'id' | 'created_at' | 'updated_at'>): Promise<WeekRecord> {
    try {
      if (!this.supabase) {
        throw new Error('Database not initialized');
      }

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
      return data as WeekRecord;
    } catch (error) {
      logger.logError('Failed to insert week record', error as Error, weekData);
      throw error;
    }
  }

  /**
   * Insert priority breakdown records
   */
  async insertPriorityBreakdowns(priorityBreakdowns: Omit<PriorityBreakdown, 'id' | 'created_at'>[]): Promise<PriorityBreakdown[]> {
    try {
      if (!this.supabase) {
        throw new Error('Database not initialized');
      }

      logger.logStep('Inserting priority breakdown records', { count: priorityBreakdowns.length });

      const { data, error } = await this.supabase
        .from('priority_breakdowns')
        .insert(priorityBreakdowns)
        .select();

      if (error) {
        throw error;
      }

      logger.logSuccess('Priority breakdown records inserted', { count: data.length });
      return data as PriorityBreakdown[];
    } catch (error) {
      logger.logError('Failed to insert priority breakdown records', error as Error, { priorityBreakdowns });
      throw error;
    }
  }

  /**
   * Get the next week number
   */
  async getNextWeekNumber(): Promise<number> {
    try {
      if (!this.supabase) {
        throw new Error('Database not initialized');
      }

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
      logger.logError('Failed to get next week number', error as Error);
      throw error;
    }
  }

  /**
   * Check if week already exists for given date range
   */
  async findExistingWeek(startDate: Date, endDate: Date): Promise<WeekRecord | null> {
    try {
      if (!this.supabase) {
        throw new Error('Database not initialized');
      }

      const startDateStr = startDate.toISOString().split('T')[0];
      const endDateStr = endDate.toISOString().split('T')[0];

      const { data, error } = await this.supabase
        .from('weeks')
        .select('*')
        .eq('start_date', startDateStr)
        .eq('end_date', endDateStr)
        .maybeSingle();

      if (error) {
        throw error;
      }

      if (data) {
        logger.debug('Found existing week record', { weekId: data.id, startDate: startDateStr, endDate: endDateStr });
      }

      return data as WeekRecord | null;
    } catch (error) {
      logger.logError('Failed to check for existing week', error as Error);
      throw error;
    }
  }

  /**
   * Update existing week record
   */
  async updateWeek(weekId: number, updateData: Partial<WeekRecord>): Promise<WeekRecord> {
    try {
      if (!this.supabase) {
        throw new Error('Database not initialized');
      }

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
      return data as WeekRecord;
    } catch (error) {
      logger.logError('Failed to update week record', error as Error, { weekId, updateData });
      throw error;
    }
  }

  /**
   * Delete existing priority breakdowns for a week
   */
  async deletePriorityBreakdowns(weekId: number): Promise<boolean> {
    try {
      if (!this.supabase) {
        throw new Error('Database not initialized');
      }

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
      logger.logError('Failed to delete priority breakdowns', error as Error, { weekId });
      throw error;
    }
  }

  /**
   * Execute database transaction for week and priority data
   */
  async executeWeekTransaction(
    weekData: Omit<WeekRecord, 'created_at' | 'updated_at'>,
    priorityBreakdowns: Omit<PriorityBreakdown, 'id' | 'created_at' | 'week_id'>[],
    updateExisting: boolean = false
  ): Promise<DatabaseResult> {
    try {
      logger.logStep('Executing database transaction', {
        updateExisting,
        priorityCount: priorityBreakdowns.length,
      });

      let weekRecord: WeekRecord;

      if (updateExisting && weekData.id) {
        // Update existing week
        weekRecord = await this.updateWeek(weekData.id, weekData);
        
        // Delete existing priority breakdowns
        await this.deletePriorityBreakdowns(weekRecord.id!);
      } else {
        // Insert new week
        const { id, created_at, updated_at, ...insertData } = weekData as WeekRecord;
        weekRecord = await this.insertWeek(insertData);
      }

      // Add week_id to priority breakdowns
      const priorityBreakdownsWithWeekId = priorityBreakdowns.map(breakdown => ({
        ...breakdown,
        week_id: weekRecord.id!,
      }));

      // Insert priority breakdowns
      const priorityRecords = await this.insertPriorityBreakdowns(priorityBreakdownsWithWeekId);

      const result: DatabaseResult = {
        operation: updateExisting ? 'update' : 'create',
        week: weekRecord,
        priorityBreakdowns: priorityRecords,
      };

      logger.logSuccess('Database transaction completed', {
        weekId: weekRecord.id,
        priorityCount: priorityRecords.length,
        operation: result.operation,
      });

      return result;
    } catch (error) {
      logger.logError('Database transaction failed', error as Error);
      throw error;
    }
  }

  /**
   * Test database connection and schema
   */
  async testConnection(): Promise<DatabaseTestResult> {
    try {
      if (!this.supabase) {
        throw new Error('Database not initialized');
      }

      logger.logStep('Testing database connection and schema');

      const tests: DatabaseTestResult['tests'] = [];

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
          error: (error as Error).message,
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
          error: (error as Error).message,
        });
      }

      const allSuccess = tests.every(test => test.status === 'success');
      
      const result: DatabaseTestResult = {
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
      logger.logError('Database connection test failed', error as Error);
      throw error;
    }
  }

  /**
   * Close database connection
   */
  async close(): Promise<void> {
    try {
      if (this.supabase) {
        // Supabase client doesn't need explicit closing
        this.supabase = null;
        this.isConnected = false;
        logger.logSuccess('Database connection closed');
      }
    } catch (error) {
      logger.logError('Failed to close database connection', error as Error);
    }
  }
}

export default DatabaseClient;
