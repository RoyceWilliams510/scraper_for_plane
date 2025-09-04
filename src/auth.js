import { Stagehand } from '@browserbasehq/stagehand';
import { config, getPlainUrls } from './config.js';
import logger from './logger.js';
import { RetryUtils } from './utils.js';

/**
 * Authentication handler for Plain.app
 */
export class PlainAuthenticator {
  constructor(options = {}) {
    this.config = { ...config, ...options };
    this.stagehand = null;
    this.page = null;
    this.isAuthenticated = false;
    this.sessionId = null;
  }

  /**
   * Get model configuration for page methods
   */
  getModelConfig() {
    if (this.config.ai?.anthropicApiKey) {
      return {
        modelName: 'anthropic/claude-3-5-sonnet-latest',
        modelClientOptions: {
          apiKey: this.config.ai.anthropicApiKey,
        },
      };
    } else if (this.config.ai?.openaiApiKey) {
      return {
        modelName: 'gpt-4o',
        modelClientOptions: {
          apiKey: this.config.ai.openaiApiKey,
        },
      };
    }
    return {};
  }

  /**
   * Initialize Stagehand with Browserbase
   */
  async initialize() {
    try {
      logger.logStep('Initializing Stagehand with Browserbase');
      
      const stagehandConfig = {
        env: 'BROWSERBASE',
        apiKey: this.config.browserbase.apiKey,
        projectId: this.config.browserbase.projectId,
        headless: this.config.browser.headless,
        logger: (message) => logger.debug('Stagehand:', message),
      };

      // Add LLM configuration if available
      if (this.config.ai?.anthropicApiKey) {
        stagehandConfig.modelName = 'anthropic/claude-3-5-sonnet-latest';
        stagehandConfig.modelClientOptions = {
          apiKey: this.config.ai.anthropicApiKey,
        };
        logger.info('Using Anthropic Claude for Stagehand');
      } else if (this.config.ai?.openaiApiKey) {
        stagehandConfig.modelName = 'gpt-4o';
        stagehandConfig.modelClientOptions = {
          apiKey: this.config.ai.openaiApiKey,
        };
        logger.info('Using OpenAI GPT-4o for Stagehand');
      } else {
        logger.warn('No LLM API key configured. Stagehand may not work properly.');
      }

      logger.debug('Final Stagehand config', { 
        env: stagehandConfig.env,
        hasApiKey: !!stagehandConfig.apiKey,
        hasProjectId: !!stagehandConfig.projectId,
        modelName: stagehandConfig.modelName,
        hasModelClientOptions: !!stagehandConfig.modelClientOptions,
        modelClientOptionsKeys: stagehandConfig.modelClientOptions ? Object.keys(stagehandConfig.modelClientOptions) : []
      });

      this.stagehand = new Stagehand(stagehandConfig);

      await this.stagehand.init();
      this.page = this.stagehand.page;
      this.sessionId = this.stagehand.browserbaseSessionId;

      // Configure viewport
      await this.page.setViewportSize({
        width: this.config.browser.viewport.width,
        height: this.config.browser.viewport.height,
      });

      logger.logSuccess('Stagehand initialized', { 
        sessionId: this.sessionId,
        viewport: this.config.browser.viewport,
      });

      return this.sessionId;
    } catch (error) {
      logger.logError('Failed to initialize Stagehand', error);
      throw error;
    }
  }

  /**
   * Navigate to Plain.app login page (may auto-redirect to Google OAuth)
   */
  async navigateToLogin() {
    try {
      const loginUrl = `${this.config.plain.baseUrl}/login`;
      logger.logStep('Navigating to Plain.app login', { url: loginUrl });

      await this.page.goto(loginUrl, { 
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });

      // Wait for the page to be fully loaded or potential redirect
      await this.page.waitForLoadState('networkidle', { timeout: 15000 });
      
      const currentUrl = this.page.url();
      logger.debug('URL after navigation', { url: currentUrl });

      // Check if we were automatically redirected to Google OAuth
      if (currentUrl.includes('accounts.google.com')) {
        logger.logSuccess('Automatically redirected to Google OAuth');
        return true;
      }

      // Check if we're on Plain.app login page
      if (currentUrl.includes('plain.com')) {
        logger.logSuccess('Navigated to Plain.app login page');
        return true;
      }

      // Unexpected redirect
      logger.warn('Unexpected redirect after login navigation', { url: currentUrl });
      return true;
      
    } catch (error) {
      logger.logError('Failed to navigate to login page', error);
      throw error;
    }
  }

  /**
   * Perform Google OAuth login for Plain.app
   */
  async performLogin() {
    try {
      logger.logStep('Starting Google OAuth login process');

      // Take a screenshot for debugging
      await this.page.screenshot({ path: 'debug-login-page.png' });
      logger.debug('Login page screenshot saved');

      // Check if we're already on Google OAuth page or need to click sign in
      const currentUrl = this.page.url();
      logger.debug('Current URL at login start', { url: currentUrl });

      // If we're already on Google OAuth page (auto-redirected), skip to OAuth flow
      if (currentUrl.includes('accounts.google.com')) {
        logger.logStep('Already on Google OAuth page, proceeding directly to authentication');
      }
      // If we're on Plain login page, look for Google sign-in button
      else if (currentUrl.includes('plain.com')) {
        logger.logStep('Looking for Google sign-in button on Plain.app');
        
        // Look for various Google sign-in button variations
        const googleSignInActions = [
          'Click the "Sign in with Google" button',
          'Click the Google sign-in button',
          'Click "Continue with Google"',
          'Click the button with Google logo',
          'Click "Sign in with Google"',
          'Click the OAuth button',
        ];

        let googleButtonFound = false;
        for (const action of googleSignInActions) {
          try {
            const actConfig = { action, ...this.getModelConfig() };
            await this.page.act(actConfig);
            logger.logSuccess(`Google sign-in button clicked: ${action}`);
            googleButtonFound = true;
            break;
          } catch (actionError) {
            logger.debug(`Google sign-in action failed: ${action}`, actionError);
            continue;
          }
        }

        if (!googleButtonFound) {
          // Try to observe what's on the page
          const observeConfig = {
            instruction: 'Look for any sign-in buttons, login options, or authentication elements',
            ...this.getModelConfig()
          };
          
          const pageElements = await this.page.observe(observeConfig);
          logger.debug('Available page elements', { elements: pageElements });
          throw new Error('Could not find Google sign-in button on Plain.app login page');
        }

        // Wait for redirect to Google OAuth
        await this.page.waitForLoadState('networkidle', { timeout: 15000 });
      }

      // Now we should be on Google OAuth page
      const googleUrl = this.page.url();
      logger.debug('URL after Google sign-in click', { url: googleUrl });

      if (googleUrl.includes('accounts.google.com')) {
        logger.logStep('Now on Google OAuth page, proceeding with Google authentication');
        
        // Fill Google email
        logger.logStep('Filling Google email field');
        await this.page.act({
          action: `Type "${this.config.plain.email}" in the email input field`,
          ...this.getModelConfig()
        });

        await RetryUtils.sleep(1000);

        // Click Next or Continue
        logger.logStep('Clicking Next/Continue after email');
        const nextActions = [
          'Click the "Next" button',
          'Click "Continue"',
          'Click the next button',
          'Press Enter to continue',
        ];

        for (const action of nextActions) {
          try {
            await this.page.act({ action, ...this.getModelConfig() });
            logger.logSuccess(`Next action completed: ${action}`);
            break;
          } catch (actionError) {
            logger.debug(`Next action failed: ${action}`, actionError);
            continue;
          }
        }

        // Wait for password page
        await this.page.waitForLoadState('networkidle', { timeout: 10000 });
        await RetryUtils.sleep(2000);

        // Fill Google password
        logger.logStep('Filling Google password field');
        await this.page.act({
          action: `Type "${this.config.plain.password}" in the password input field`,
          ...this.getModelConfig()
        });

        await RetryUtils.sleep(1000);

        // Click Sign In
        logger.logStep('Clicking Google Sign In button');
        const signInActions = [
          'Click the "Sign in" button',
          'Click "Next"',
          'Click the sign in button',
          'Press Enter to sign in',
        ];

        for (const action of signInActions) {
          try {
            await this.page.act({ action, ...this.getModelConfig() });
            logger.logSuccess(`Sign in action completed: ${action}`);
            break;
          } catch (actionError) {
            logger.debug(`Sign in action failed: ${action}`, actionError);
            continue;
          }
        }

        // Wait for OAuth completion and redirect back to Plain
        logger.logStep('Waiting for OAuth completion and redirect to Plain.app');
        await this.page.waitForLoadState('networkidle', { timeout: 30000 });

        // Check for 2FA challenges
        await this.handle2FA();

        // Give extra time for the OAuth flow to complete
        await RetryUtils.sleep(3000);

      } else {
        logger.logStep('Not redirected to Google OAuth, checking current state');
      }

      // Verify login success by checking final URL
      const finalUrl = this.page.url();
      logger.debug('Final URL after OAuth flow', { url: finalUrl });

      // Check if we're successfully logged into Plain.app
      if (finalUrl.includes('/workspace/') || finalUrl.includes('/dashboard') || 
          (finalUrl.includes('plain.com') && !finalUrl.includes('/login'))) {
        this.isAuthenticated = true;
        logger.logSuccess('Google OAuth login successful', { url: finalUrl });
        return true;
      }

      // Check for any error messages
      const errorElements = await this.page.observe({
        instruction: 'Look for any error messages, authentication failures, or login issues',
        ...this.getModelConfig()
      });

      if (errorElements && errorElements.length > 0) {
        throw new Error(`OAuth login failed: ${errorElements.join(', ')}`);
      }

      // If we're still on a login-related page, authentication failed
      if (finalUrl.includes('/login') || finalUrl.includes('accounts.google.com')) {
        throw new Error('OAuth login failed: Still on authentication page');
      }

      this.isAuthenticated = true;
      logger.logSuccess('Login process completed');
      return true;

    } catch (error) {
      logger.logError('Google OAuth login failed', error);
      
      // Take screenshot for debugging
      try {
        await this.page.screenshot({ path: 'debug-oauth-failed.png' });
        logger.debug('OAuth failure screenshot saved');
      } catch (screenshotError) {
        logger.debug('Failed to take failure screenshot', screenshotError);
      }

      throw error;
    }
  }

  /**
   * Navigate to specific workspace
   */
  async navigateToWorkspace() {
    try {
      const workspaceUrl = `${this.config.plain.baseUrl}/workspace/${this.config.plain.workspaceId}`;
      logger.logStep('Navigating to workspace', { workspaceId: this.config.plain.workspaceId });

      await this.page.goto(workspaceUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });

      await this.page.waitForLoadState('networkidle', { timeout: 15000 });
      
      logger.logSuccess('Navigated to workspace');
      return true;
    } catch (error) {
      logger.logError('Failed to navigate to workspace', error);
      throw error;
    }
  }

  /**
   * Complete authentication flow with retry logic
   */
  async authenticate() {
    return await RetryUtils.withRetry(async () => {
      logger.logStep('Starting authentication flow');

      if (!this.stagehand) {
        await this.initialize();
      }

      // Step 1: Navigate to login page
      await this.navigateToLogin();

      // Step 2: Perform login
      await this.performLogin();

      // Step 3: Navigate to workspace
      await this.navigateToWorkspace();

      logger.logSuccess('Authentication flow completed', {
        sessionId: this.sessionId,
        workspaceId: this.config.plain.workspaceId,
      });

      return {
        success: true,
        sessionId: this.sessionId,
        isAuthenticated: this.isAuthenticated,
      };

    }, {
      maxAttempts: this.config.app.maxRetries,
      delay: this.config.app.retryDelay,
      onRetry: (attempt, maxAttempts, error) => {
        logger.logRetry(attempt, maxAttempts, 'authentication', error);
      },
    });
  }

  /**
   * Check if currently authenticated
   */
  async checkAuthentication() {
    try {
      if (!this.page) {
        return false;
      }

      const currentUrl = this.page.url();
      
      // Check if we're in the workspace
      if (currentUrl.includes(`/workspace/${this.config.plain.workspaceId}`)) {
        this.isAuthenticated = true;
        return true;
      }

      // Try to navigate to workspace to test authentication
      await this.navigateToWorkspace();
      return this.isAuthenticated;

    } catch (error) {
      logger.debug('Authentication check failed', error);
      this.isAuthenticated = false;
      return false;
    }
  }

  /**
   * Re-authenticate if session expired
   */
  async ensureAuthenticated() {
    if (!this.isAuthenticated || !(await this.checkAuthentication())) {
      logger.logStep('Re-authentication required');
      await this.authenticate();
    }
    return this.isAuthenticated;
  }

  /**
   * Get current page instance
   */
  getPage() {
    if (!this.page) {
      throw new Error('Page not initialized. Call authenticate() first.');
    }
    return this.page;
  }

  /**
   * Get session ID
   */
  getSessionId() {
    return this.sessionId;
  }

  /**
   * Close the browser session
   */
  async close() {
    try {
      if (this.stagehand) {
        await this.stagehand.close();
        logger.logSuccess('Browser session closed', { sessionId: this.sessionId });
      }
    } catch (error) {
      logger.logError('Failed to close browser session', error);
    } finally {
      this.stagehand = null;
      this.page = null;
      this.isAuthenticated = false;
      this.sessionId = null;
    }
  }

  /**
   * Handle potential 2FA or additional verification steps
   */
  async handle2FA() {
    try {
      const currentUrl = this.page.url();
      
      // Check if we're on a 2FA page
      if (currentUrl.includes('accounts.google.com') && 
          (currentUrl.includes('challenge') || currentUrl.includes('verify'))) {
        
        logger.logStep('2FA challenge detected');
        
        // Take screenshot for manual intervention
        await this.page.screenshot({ path: 'debug-2fa-challenge.png' });
        
        // Look for 2FA elements
        const twoFAElements = await this.page.observe({
          instruction: 'Look for 2FA verification elements, SMS codes, authenticator app prompts, or verification challenges',
          ...this.getModelConfig()
        });
        
        logger.warn('2FA verification required - manual intervention may be needed', {
          url: currentUrl,
          elements: twoFAElements,
        });
        
        // For now, we'll wait and see if the user can complete 2FA manually
        // In a production setup, you might want to integrate with SMS APIs or authenticator apps
        logger.info('Waiting 60 seconds for manual 2FA completion...');
        await RetryUtils.sleep(60000);
        
        // Check if 2FA was completed
        const newUrl = this.page.url();
        if (newUrl !== currentUrl && !newUrl.includes('challenge')) {
          logger.logSuccess('2FA appears to have been completed');
          return true;
        }
        
        throw new Error('2FA verification timeout - please complete 2FA manually or use app-specific password');
      }
      
      return true;
    } catch (error) {
      logger.logError('2FA handling failed', error);
      throw error;
    }
  }

  /**
   * Use Browserbase session persistence for manual login
   * This allows you to login once manually and reuse the session
   */
  async useManualLogin() {
    try {
      logger.logStep('Starting manual login process');
      logger.info('Please complete the login manually in the browser session');
      
      // Navigate to login page
      await this.navigateToLogin();
      
      // Take screenshot
      await this.page.screenshot({ path: 'manual-login-required.png' });
      
      // Get session live view URL for manual intervention
      const sessionUrl = `https://www.browserbase.com/sessions/${this.sessionId}`;
      logger.info(`Manual login required. Please visit: ${sessionUrl}`);
      logger.info('Complete the Google OAuth flow manually, then the scraper will continue...');
      
      // Wait for manual completion (check every 10 seconds for up to 10 minutes)
      const maxWaitTime = 10 * 60 * 1000; // 10 minutes
      const checkInterval = 10 * 1000; // 10 seconds
      const startTime = Date.now();
      
      while (Date.now() - startTime < maxWaitTime) {
        await RetryUtils.sleep(checkInterval);
        
        const currentUrl = this.page.url();
        logger.debug('Checking login status', { url: currentUrl });
        
        // Check if we're successfully logged in
        if (currentUrl.includes('/workspace/') || 
            (currentUrl.includes('plain.com') && !currentUrl.includes('/login'))) {
          this.isAuthenticated = true;
          logger.logSuccess('Manual login completed successfully');
          return true;
        }
      }
      
      throw new Error('Manual login timeout - please complete login within 10 minutes');
      
    } catch (error) {
      logger.logError('Manual login process failed', error);
      throw error;
    }
  }

  /**
   * Take screenshot for debugging
   */
  async takeScreenshot(filename = 'debug-screenshot.png') {
    try {
      if (this.page) {
        await this.page.screenshot({ path: filename });
        logger.debug('Screenshot saved', { filename });
        return filename;
      }
    } catch (error) {
      logger.debug('Failed to take screenshot', error);
    }
    return null;
  }
}

export default PlainAuthenticator;
