#!/usr/bin/env node

import { Command } from 'commander';
import chalk from 'chalk';
import boxen from 'boxen';
import ora from 'ora';
import { config } from './config.js';
import logger from './logger.js';
import PlainAuthenticator from './auth.js';
import PlainAnalyticsExtractor from './plain-extractor.js';
import DataProcessor from './processor.js';
import DatabaseClient from './database.js';
import { DateUtils, FileUtils, PerformanceUtils } from './utils.js';

/**
 * Main application class
 */
class PlainAnalyticsScraper {
  constructor() {
    this.authenticator = null;
    this.extractor = null;
    this.processor = null;
    this.database = null;
    this.spinner = null;
  }

  /**
   * Initialize the scraper
   */
  async initialize() {
    this.spinner = ora('Initializing Plain.app Analytics Scraper...').start();
    
    try {
      // Ensure output directories exist
      await FileUtils.ensureDir(config.app.outputDir);
      await FileUtils.ensureDir('./logs');
      
      // Initialize authenticator
      this.authenticator = new PlainAuthenticator();
      
      // Initialize extractor
      this.extractor = new PlainAnalyticsExtractor(this.authenticator);
      
      // Initialize data processor
      this.processor = new DataProcessor();
      
      // Initialize database client if enabled
      if (config.database.enableUpload && config.database.supabaseUrl) {
        this.database = new DatabaseClient();
        await this.database.initialize();
        logger.logSuccess('Database client initialized');
      } else {
        logger.info('Database upload disabled or not configured');
      }
      
      this.spinner.succeed('Scraper initialized successfully');
      logger.info('Plain.app Analytics Scraper initialized');
      
    } catch (error) {
      this.spinner.fail('Failed to initialize scraper');
      logger.logError('Initialization failed', error);
      throw error;
    }
  }

  /**
   * Display welcome banner
   */
  displayBanner() {
    const banner = boxen(
      chalk.bold.blue('Plain.app Analytics Scraper') + '\n\n' +
      chalk.gray('Automated data extraction from Plain.app analytics') + '\n' +
      chalk.gray(`Session: ${this.authenticator?.getSessionId() || 'Not started'}`) + '\n' +
      chalk.gray(`Output: ${config.app.outputDir}`),
      {
        padding: 1,
        margin: 1,
        borderStyle: 'round',
        borderColor: 'blue',
      }
    );
    
    console.log(banner);
  }

  /**
   * Authenticate with Plain.app
   */
  async authenticate(useManualLogin = false) {
    this.spinner = ora('Authenticating with Plain.app via Google OAuth...').start();
    
    try {
      let authResult;
      
      if (useManualLogin) {
        this.spinner.text = 'Starting manual login process...';
        authResult = await this.authenticator.useManualLogin();
      } else {
        authResult = await this.authenticator.authenticate();
      }
      
      this.spinner.succeed(`Google OAuth authentication successful (Session: ${authResult.sessionId || this.authenticator.getSessionId()})`);
      logger.logSuccess('Authentication completed', authResult);
      
      return authResult;
      
    } catch (error) {
      this.spinner.fail('Google OAuth authentication failed');
      logger.logError('Authentication failed', error);
      
      // Suggest manual login if automated login fails
      if (!useManualLogin && error.message.includes('2FA')) {
        console.log(chalk.yellow('\n💡 Tip: Try using --manual-login flag for 2FA accounts'));
        console.log(chalk.gray('   or use a Google App-Specific Password'));
      }
      
      throw error;
    }
  }

  /**
   * Extract and process data from all Plain.app analytics sources
   * @param {Object} dateRange - Date range for extraction
   * @param {boolean} uploadToDatabase - Whether to upload to database
   */
  async extractAndProcessData(dateRange, uploadToDatabase = true) {
    const timer = PerformanceUtils.createTimer('total-extraction-processing');
    
    try {
      // Initialize extractor
      await this.extractor.initialize();
      
      // Step 1: Extract data from all sources
      this.spinner = ora('Extracting data from all Plain.app analytics sources...').start();
      const extractedData = await this.extractor.extractAllData(dateRange);
      
      if (extractedData.success) {
        this.spinner.succeed('Data extraction completed successfully');
      } else {
        this.spinner.warn('Data extraction completed with some errors');
      }
      
      // Step 2: Save raw extracted data to files
      this.spinner = ora('Saving extracted data to files...').start();
      const saveResults = await this.extractor.saveExtractedData(extractedData, dateRange);
      this.spinner.succeed('Raw data saved to files');
      
      // Step 3: Process data for database insertion
      this.spinner = ora('Processing data for database insertion...').start();
      const processedData = await this.processor.processAllData(extractedData, dateRange);
      
      // Validate processed data
      const validation = this.processor.validateProcessedData(processedData);
      if (!validation.isValid) {
        this.spinner.fail('Data validation failed');
        throw new Error(`Data validation failed: ${validation.errors.join(', ')}`);
      }
      
      this.spinner.succeed('Data processing completed');
      
      // Step 4: Upload to database if enabled
      let databaseResult = null;
      if (uploadToDatabase && this.database) {
        this.spinner = ora('Uploading data to database...').start();
        
        // Check for existing week
        const existingWeek = await this.database.findExistingWeek(dateRange.startDate, dateRange.endDate);
        
        if (existingWeek) {
          logger.info('Found existing week record, updating...', { weekId: existingWeek.id });
          processedData.weekRecord.id = existingWeek.id;
          databaseResult = await this.database.executeWeekTransaction(
            processedData.weekRecord,
            processedData.priorityBreakdowns,
            true // updateExisting
          );
          this.spinner.succeed('Database updated successfully');
        } else {
          // Get next week number
          const weekNumber = await this.database.getNextWeekNumber();
          processedData.weekRecord.week_number = weekNumber;
          
          databaseResult = await this.database.executeWeekTransaction(
            processedData.weekRecord,
            processedData.priorityBreakdowns,
            false // updateExisting
          );
          this.spinner.succeed('Data uploaded to database successfully');
        }
      } else if (uploadToDatabase && !this.database) {
        logger.warn('Database upload requested but database not configured');
      }
      
      const totalDuration = timer.stop();
      
      // Generate summary report
      const summaryReport = this.processor.generateSummaryReport(processedData);
      
      const results = {
        success: extractedData.success && validation.isValid,
        extractedData,
        processedData,
        databaseResult,
        saveResults,
        summaryReport,
        validation,
        duration: totalDuration,
        errors: extractedData.errors,
      };
      
      // Display results summary
      this.displayComprehensiveResults(results);
      
      return results;
      
    } catch (error) {
      timer.stop();
      this.spinner.fail('Data extraction and processing failed');
      logger.logError('Data extraction and processing failed', error);
      throw error;
    }
  }

  /**
   * Display comprehensive extraction and processing results
   * @param {Object} results - Complete results object
   */
  displayComprehensiveResults(results) {
    console.log('\n' + chalk.bold.green('📊 Plain.app Analytics Processing Results'));
    console.log(chalk.gray('═'.repeat(60)));
    
    // Overall status
    const statusColor = results.success ? 'green' : 'yellow';
    const statusIcon = results.success ? '✅' : '⚠️';
    console.log(`${statusIcon} Overall Status: ${chalk[statusColor](results.success ? 'Success' : 'Partial Success')}`);
    console.log(`⏱️  Total Duration: ${chalk.blue(results.duration + 'ms')}`);
    
    // Date Range
    if (results.summaryReport?.dateRange) {
      console.log(`📅 Date Range: ${chalk.cyan(results.summaryReport.dateRange.start)} to ${chalk.cyan(results.summaryReport.dateRange.end)}`);
    }
    
    // Data Extraction Summary
    console.log(`\n${chalk.bold.blue('📥 Data Extraction')}`);
    console.log(chalk.gray('─'.repeat(30)));
    
    const { extractedData } = results;
    if (extractedData.labelsData) {
      console.log(`🏷️  Labels (Lexi): ${chalk.cyan(extractedData.labelsData.length)} records`);
    }
    if (extractedData.prioritiesData) {
      console.log(`📋 Priorities: ${chalk.cyan(extractedData.prioritiesData.length)} records`);
    }
    if (extractedData.feedbackData) {
      console.log(`💬 Feedback: ${chalk.cyan(extractedData.feedbackData.length)} records`);
    }
    
    // Processing Summary
    if (results.summaryReport) {
      const summary = results.summaryReport;
      
      console.log(`\n${chalk.bold.blue('⚙️  Processing Summary')}`);
      console.log(chalk.gray('─'.repeat(30)));
      
      console.log(`🎫 Total New Tickets: ${chalk.cyan(summary.totals.newTickets)}`);
      console.log(`🚨 P0 Incidents: ${chalk.cyan(summary.totals.p0Incidents)}`);
      console.log(`📈 Avg Tickets/Day: ${chalk.cyan(summary.totals.avgTicketsPerDay)}`);
      
      console.log(`\n${chalk.bold.blue('🤖 Automation Metrics')}`);
      console.log(chalk.gray('─'.repeat(30)));
      console.log(`👤 Human Touch: ${chalk.cyan(summary.automation.humanTouchPercent + '%')}`);
      console.log(`🤖 AI Resolved: ${chalk.cyan(summary.automation.aiResolvedPercent + '%')}`);
      
      if (summary.lexiMetrics) {
        console.log(`\n${chalk.bold.blue('🤖 Lexi Metrics')}`);
        console.log(chalk.gray('─'.repeat(30)));
        console.log(`✅ Replied: ${chalk.cyan(summary.lexiMetrics.replied)}`);
        console.log(`❌ Ignored: ${chalk.cyan(summary.lexiMetrics.ignored)}`);
        console.log(`🔄 Handed Off: ${chalk.cyan(summary.lexiMetrics.handedOff)}`);
      }
      
      console.log(`\n${chalk.bold.blue('📊 Priority Breakdown')}`);
      console.log(chalk.gray('─'.repeat(30)));
      summary.priorities.forEach(p => {
        console.log(`${p.priority}: ${chalk.cyan(p.ticketCount)} tickets, ${chalk.green(p.csatPercent + '%')} CSAT`);
      });
    }
    
    // Database Upload
    if (results.databaseResult) {
      console.log(`\n${chalk.bold.blue('💾 Database Upload')}`);
      console.log(chalk.gray('─'.repeat(30)));
      console.log(`📝 Week Record: ${chalk.green(results.databaseResult.operation === 'update' ? 'Updated' : 'Created')} (ID: ${results.databaseResult.week.id})`);
      console.log(`📊 Priority Records: ${chalk.green(results.databaseResult.priorityBreakdowns.length)} inserted`);
    }
    
    // File Outputs
    console.log(`\n${chalk.bold.blue('📁 File Outputs')}`);
    console.log(chalk.gray('─'.repeat(30)));
    console.log(`📂 Output Directory: ${chalk.blue(config.app.outputDir)}`);
    
    if (results.saveResults) {
      Object.keys(results.saveResults).forEach(source => {
        const result = results.saveResults[source];
        console.log(`   ${source}: ${chalk.gray(result.filePath)} (${result.recordCount} records)`);
      });
    }
    
    // Errors and Warnings
    if (results.errors && results.errors.length > 0) {
      console.log(`\n❌ ${chalk.red('Errors')}:`);
      results.errors.forEach(error => {
        console.log(`   ${chalk.red('•')} ${error}`);
      });
    }
    
    if (results.validation?.warnings && results.validation.warnings.length > 0) {
      console.log(`\n⚠️  ${chalk.yellow('Warnings')}:`);
      results.validation.warnings.forEach(warning => {
        console.log(`   ${chalk.yellow('•')} ${warning}`);
      });
    }
    
    console.log(chalk.gray('═'.repeat(60)));
  }

  /**
   * Cleanup resources
   */
  async cleanup() {
    try {
      if (this.authenticator) {
        await this.authenticator.close();
      }
      if (this.database) {
        await this.database.close();
      }
      logger.info('Cleanup completed');
    } catch (error) {
      logger.logError('Cleanup failed', error);
    }
  }

  /**
   * Run the scraper with error handling
   * @param {Object} options - Command options
   */
  async run(options) {
    try {
      // Display banner
      this.displayBanner();
      
      // Initialize
      await this.initialize();
      
      // Authenticate
      await this.authenticate(options.manualLogin);
      
      // Prepare date range
      let dateRange;
      if (options.startDate && options.endDate) {
        const startDate = DateUtils.parseDate(options.startDate);
        const endDate = DateUtils.parseDate(options.endDate);
        
        if (!startDate || !endDate) {
          throw new Error('Invalid date format. Use YYYY-MM-DD format.');
        }
        
        dateRange = { startDate, endDate };
      } else {
        dateRange = DateUtils.getLastNDays(options.days || config.dateRange.defaultDays);
      }
      
      console.log(`\n📅 Date Range: ${chalk.cyan(DateUtils.formatDate(dateRange.startDate))} to ${chalk.cyan(DateUtils.formatDate(dateRange.endDate))}`);
      
      // Extract and process data
      const uploadToDb = config.database.enableUpload && !options.skipDatabase;
      const results = await this.extractAndProcessData(dateRange, uploadToDb);
      
      // Success message
      if (results.success) {
        console.log(`\n${chalk.green('🎉 Scraping completed successfully!')}`);
        console.log(`📁 Files saved to: ${chalk.blue(config.app.outputDir)}`);
      } else {
        console.log(`\n${chalk.yellow('⚠️  Scraping completed with warnings.')}`);
        console.log(`📁 Available files saved to: ${chalk.blue(config.app.outputDir)}`);
      }
      
    } catch (error) {
      console.error(`\n${chalk.red('❌ Scraping failed:')}`);
      console.error(chalk.red(error.message));
      
      if (options.debug) {
        console.error('\n' + chalk.gray('Stack trace:'));
        console.error(chalk.gray(error.stack));
      }
      
      process.exit(1);
      
    } finally {
      await this.cleanup();
    }
  }
}

/**
 * CLI Setup
 */
function setupCLI() {
  const program = new Command();
  
  program
    .name('plain-scraper')
    .description('Extract analytics data from Plain.app')
    .version('1.0.0');
  
  program
    .option('-s, --source <type>', 'Data source to extract', 'both')
    .option('-d, --days <number>', 'Number of days to go back', parseInt)
    .option('--start-date <date>', 'Start date (YYYY-MM-DD)')
    .option('--end-date <date>', 'End date (YYYY-MM-DD)')
    .option('--debug', 'Enable debug mode')
    .option('--manual-login', 'Use manual login for 2FA accounts')
    .option('--skip-database', 'Skip database upload (files only)')
    .option('--dry-run', 'Simulate extraction without saving data')
    .action(async (options) => {
      // Validate source option
      const validSources = ['priorities', 'surveys', 'both'];
      if (!validSources.includes(options.source)) {
        console.error(chalk.red(`Invalid source: ${options.source}`));
        console.error(chalk.gray(`Valid options: ${validSources.join(', ')}`));
        process.exit(1);
      }
      
      // Set debug logging if requested
      if (options.debug) {
        process.env.LOG_LEVEL = 'debug';
      }
      
      // Create and run scraper
      const scraper = new PlainAnalyticsScraper();
      await scraper.run(options);
    });
  
  // Add individual commands for convenience
  program
    .command('priorities')
    .description('Extract only priorities data')
    .option('-d, --days <number>', 'Number of days to go back', parseInt)
    .option('--start-date <date>', 'Start date (YYYY-MM-DD)')
    .option('--end-date <date>', 'End date (YYYY-MM-DD)')
    .option('--debug', 'Enable debug mode')
    .action(async (options) => {
      const scraper = new PlainAnalyticsScraper();
      await scraper.run({ ...options, source: 'priorities' });
    });
  
  program
    .command('surveys')
    .description('Extract only survey responses data')
    .option('-d, --days <number>', 'Number of days to go back', parseInt)
    .option('--start-date <date>', 'Start date (YYYY-MM-DD)')
    .option('--end-date <date>', 'End date (YYYY-MM-DD)')
    .option('--debug', 'Enable debug mode')
    .action(async (options) => {
      const scraper = new PlainAnalyticsScraper();
      await scraper.run({ ...options, source: 'surveys' });
    });
  
  // Add config command
  program
    .command('config')
    .description('Display current configuration')
    .action(() => {
      console.log(boxen(
        chalk.bold('Current Configuration') + '\n\n' +
        `Browserbase API Key: ${chalk.gray(config.browserbase.apiKey ? '***' + config.browserbase.apiKey.slice(-4) : 'Not set')}\n` +
        `Project ID: ${chalk.blue(config.browserbase.projectId || 'Not set')}\n` +
        `Plain.app Email: ${chalk.blue(config.plain.email || 'Not set')}\n` +
        `Workspace ID: ${chalk.blue(config.plain.workspaceId)}\n` +
        `Output Directory: ${chalk.green(config.app.outputDir)}\n` +
        `Default Date Range: ${chalk.cyan(config.dateRange.defaultDays + ' days')}\n` +
        `Log Level: ${chalk.yellow(config.app.logLevel)}\n` +
        `Database Upload: ${config.database.enableUpload ? chalk.green('Enabled') : chalk.red('Disabled')}\n` +
        `Supabase URL: ${chalk.gray(config.database.supabaseUrl ? '***' + config.database.supabaseUrl.slice(-10) : 'Not set')}`,
        {
          padding: 1,
          margin: 1,
          borderStyle: 'round',
          borderColor: 'blue',
        }
      ));
    });

  // Add database test command
  program
    .command('test-db')
    .description('Test database connection and schema')
    .action(async () => {
      try {
        console.log(chalk.blue('Testing database connection...'));
        
        if (!config.database.supabaseUrl) {
          console.error(chalk.red('❌ Database not configured. Please set SUPABASE_URL in .env file.'));
          process.exit(1);
        }

        const database = new DatabaseClient();
        await database.initialize();
        
        const testResult = await database.testConnection();
        
        console.log('\n' + chalk.bold.blue('Database Connection Test Results'));
        console.log(chalk.gray('─'.repeat(40)));
        
        console.log(`Connection: ${testResult.connected ? chalk.green('✅ Connected') : chalk.red('❌ Failed')}`);
        console.log(`Tables: ${testResult.tablesAccessible ? chalk.green('✅ Accessible') : chalk.red('❌ Issues')}`);
        
        testResult.tests.forEach(test => {
          const status = test.status === 'success' ? chalk.green('✅') : chalk.red('❌');
          console.log(`${status} ${test.table}: ${test.status === 'success' ? 'OK' : test.error}`);
        });
        
        await database.close();
        
        if (testResult.connected && testResult.tablesAccessible) {
          console.log(chalk.green('\n🎉 Database is ready for use!'));
        } else {
          console.log(chalk.red('\n❌ Database has issues. Please check your configuration.'));
          process.exit(1);
        }
        
      } catch (error) {
        console.error(chalk.red('❌ Database test failed:'), error.message);
        process.exit(1);
      }
    });
  
  return program;
}

/**
 * Main execution
 */
async function main() {
  try {
    const program = setupCLI();
    await program.parseAsync(process.argv);
  } catch (error) {
    console.error(chalk.red('Fatal error:'), error.message);
    process.exit(1);
  }
}

// Handle unhandled rejections
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
  process.exit(1);
});

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception:', error);
  process.exit(1);
});

// Run if this file is executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}

export default PlainAnalyticsScraper;
