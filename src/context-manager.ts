import { Browserbase } from '@browserbasehq/sdk';
import * as fs from 'fs-extra';
import * as path from 'path';
import logger from './logger.js';
import type { Config } from './types.js';

/**
 * Context Manager for Browserbase persistent authentication
 * Handles creation, storage, and reuse of browser contexts
 */
export class ContextManager {
  private browserbase: Browserbase;
  private config: Config;
  private contextFilePath: string;

  constructor(config: Config) {
    this.config = config;
    this.browserbase = new Browserbase({ 
      apiKey: config.browserbase.apiKey 
    });
    
    // Store context ID in project directory
    this.contextFilePath = path.join(process.cwd(), '.browserbase-context');
  }

  /**
   * Get or create a persistent context for Plain.app authentication
   */
  async getOrCreateContext(): Promise<string> {
    try {
      // Try to load existing context
      const existingContextId = await this.loadExistingContext();
      if (existingContextId) {
        logger.info('📂 Using existing Browserbase context', { contextId: existingContextId });
        return existingContextId;
      }

      // Create new context
      logger.logStep('Creating new Browserbase context for persistent authentication');
      const context = await this.browserbase.contexts.create({
        projectId: this.config.browserbase.projectId,
      });

      logger.info('✅ New Browserbase context created', { 
        contextId: context.id,
        encrypted: true 
      });

      // Save context ID for future use
      await this.saveContext(context.id);
      
      return context.id;
    } catch (error) {
      logger.error('❌ Failed to get or create context', { 
        error: (error as Error).message 
      });
      throw new Error(`Context management failed: ${(error as Error).message}`);
    }
  }

  /**
   * Create a session with the persistent context
   */
  async createSessionWithContext(contextId: string): Promise<any> {
    try {
      logger.logStep('Creating Browserbase session with persistent context');
      
      const session = await this.browserbase.sessions.create({
        projectId: this.config.browserbase.projectId,
        browserSettings: {
          context: {
            id: contextId,
            persist: true
          }
        },
        // Optional: Add stealth mode and other settings
        ...(this.config.browser.stealthMode && {
          proxies: [{
            type: 'browserbase' as const,
          }]
        })
      });

      logger.info('✅ Session created with persistent context', { 
        sessionId: session.id,
        contextId: contextId,
        sessionUrl: `https://www.browserbase.com/sessions/${session.id}`
      });

      return session;
    } catch (error) {
      logger.error('❌ Failed to create session with context', { 
        contextId,
        error: (error as Error).message 
      });
      throw new Error(`Session creation failed: ${(error as Error).message}`);
    }
  }

  /**
   * Check if we have a saved context and if it's still valid
   */
  private async loadExistingContext(): Promise<string | null> {
    try {
      if (!await fs.pathExists(this.contextFilePath)) {
        logger.debug('No existing context file found');
        return null;
      }

      const contextDataRaw = await fs.readFile(this.contextFilePath, 'utf8');
      const contextData = JSON.parse(contextDataRaw);
      const contextId = contextData.contextId;
      
      if (!contextId) {
        logger.debug('Invalid context file format');
        return null;
      }

      // Validate context still exists (optional - you could skip this for performance)
      // For now, we'll trust the saved context ID
      logger.debug('Found existing context', { contextId });
      return contextId;
      
    } catch (error) {
      logger.warn('Failed to load existing context', { 
        error: (error as Error).message 
      });
      return null;
    }
  }

  /**
   * Save context ID to file for future use
   */
  private async saveContext(contextId: string): Promise<void> {
    try {
      const contextData = {
        contextId,
        createdAt: new Date().toISOString(),
        projectId: this.config.browserbase.projectId
      };

      await fs.writeFile(this.contextFilePath, JSON.stringify(contextData, null, 2), 'utf8');
      logger.debug('Context saved to file', { 
        contextId,
        filePath: this.contextFilePath 
      });
    } catch (error) {
      logger.error('Failed to save context', { 
        contextId,
        error: (error as Error).message 
      });
      // Don't throw here - context creation succeeded, saving is just optimization
    }
  }

  /**
   * Clear saved context (useful for debugging or forcing re-authentication)
   */
  async clearContext(): Promise<void> {
    try {
      if (await fs.pathExists(this.contextFilePath)) {
        await fs.remove(this.contextFilePath);
        logger.info('🗑️ Cleared saved context');
      }
    } catch (error) {
      logger.error('Failed to clear context', { 
        error: (error as Error).message 
      });
    }
  }

  /**
   * Delete the context from Browserbase (cleanup)
   */
  async deleteContext(contextId: string): Promise<void> {
    try {
      // Note: The Browserbase SDK might not have delete method exposed
      // We can use direct API call if needed
      logger.info('🗑️ Context cleanup requested', { contextId });
      
      // For now, just clear the local file
      await this.clearContext();
      
      // TODO: Implement actual context deletion via API if needed
      // await this.browserbase.contexts.delete(contextId);
      
    } catch (error) {
      logger.error('Failed to delete context', { 
        contextId,
        error: (error as Error).message 
      });
    }
  }

  /**
   * Get context info for debugging
   */
  async getContextInfo(): Promise<any> {
    try {
      if (!await fs.pathExists(this.contextFilePath)) {
        return { exists: false };
      }

      const contextDataRaw = await fs.readFile(this.contextFilePath, 'utf8');
      const contextData = JSON.parse(contextDataRaw);
      return {
        exists: true,
        ...contextData
      };
    } catch (error) {
      return { 
        exists: false, 
        error: (error as Error).message 
      };
    }
  }
}
